/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// An end-to-end check against a real, staged skink-agent process: not a
// fixture, no fake transport. Skipped (never counted as a pass) unless
// SKINK_AGENT (the staged `skink-agent` binary's path) and SKINK_TEST_MODEL
// (a tool-capable GGUF) are both set; not part of plain `npm test`, run
// with `npm run test:live`. The stdio transport below is Node-only code,
// kept out of ./connection.ts on purpose (that file has no Node or DOM
// dependency); it exists only here, for this test, over a process this
// test starts and stops itself — never Skink's real agent or its data.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { AcpClient, type LineTransport } from "./connection.ts";
import { createTaskStore, type TaskStore } from "./store.ts";

const AGENT = process.env.SKINK_AGENT;
const MODEL = process.env.SKINK_TEST_MODEL;
const skipReason = !AGENT || !MODEL ? "set SKINK_AGENT and SKINK_TEST_MODEL to run this live test" : false;

/** The agent's stdio, exactly as spawnAgent below sets it up: a writable
 * stdin, a readable stdout, and stderr left to inherit (`null` here). */
type AgentProcess = ChildProcessByStdio<Writable, Readable, null>;

function createStdioTransport(child: AgentProcess): LineTransport {
  const handlers = new Set<(line: string) => void>();
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (line.length > 0) for (const handler of [...handlers]) handler(line);
      newline = buffer.indexOf("\n");
    }
  });
  return {
    send(line) {
      child.stdin.write(line + "\n");
    },
    onLine(handler) {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
    close() {
      child.stdin.end();
    },
  };
}

function spawnAgent(store: string): AgentProcess {
  // "acp" is the standalone transport (see the project's own README); no
  // SKINK_BROWSER_APPROVALS, so every tool call still asks.
  return spawn(AGENT!, ["acp", MODEL!, store], { stdio: ["pipe", "pipe", "inherit"] }) as AgentProcess;
}

async function waitForExit(child: AgentProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>(resolve => child.once("exit", () => resolve()));
}

interface Connected {
  child: AgentProcess;
  client: AcpClient;
  store: TaskStore;
  stop(): Promise<void>;
}

async function connect(storeDir: string, sessionId: string): Promise<Connected> {
  const child = spawnAgent(storeDir);
  const client = new AcpClient(createStdioTransport(child));
  await client.initialize();
  const taskStore = createTaskStore(sessionId, client);
  return {
    child,
    client,
    store: taskStore,
    async stop() {
      taskStore.dispose();
      client.dispose();
      child.stdin.end();
      child.kill();
      await waitForExit(child);
    },
  };
}

test(
  "a live task's turn, reconnect replay and preferences round-trip through a real agent",
  { skip: skipReason },
  async () => {
    const storeDir = mkdtempSync(path.join(tmpdir(), "skink-agent-live-"));
    let first: Connected | undefined;
    let second: Connected | undefined;
    try {
      // --- a live turn --------------------------------------------------
      const bootstrap = spawnAgent(storeDir);
      const bootstrapClient = new AcpClient(createStdioTransport(bootstrap));
      await bootstrapClient.initialize();
      const { sessionId } = await bootstrapClient.newSession({ cwd: storeDir, mcpServers: [] });
      const taskStore = createTaskStore(sessionId, bootstrapClient);
      first = {
        child: bootstrap,
        client: bootstrapClient,
        store: taskStore,
        async stop() {
          taskStore.dispose();
          bootstrapClient.dispose();
          bootstrap.stdin.end();
          bootstrap.kill();
          await waitForExit(bootstrap);
        },
      };

      const promptResult = await bootstrapClient.prompt({
        sessionId,
        prompt: [{ type: "text", text: "Reply with exactly the word: pong" }],
      });
      assert.ok(promptResult.stopReason, "session/prompt must report a stopReason");

      const liveView = taskStore.getSnapshot();
      assert.equal(liveView.turns.length, 1);
      assert.match(liveView.turns[0]!.question, /pong/i);
      assert.ok(liveView.turns[0]!.text.length > 0, "the agent's streamed text must have reached the view");

      await first.stop();

      // --- reconnect: session/load must replay to an equal view ----------
      second = await connect(storeDir, sessionId);
      await second.client.loadSession({ sessionId, cwd: storeDir, mcpServers: [] });
      const replayView = second.store.getSnapshot();
      assert.equal(replayView.identifier, liveView.identifier);
      assert.equal(replayView.status, liveView.status);
      assert.equal(replayView.turns.length, liveView.turns.length);
      assert.equal(replayView.turns[0]!.question, liveView.turns[0]!.question);
      assert.equal(replayView.turns[0]!.text, liveView.turns[0]!.text);
      // A known, reported agent gap (see task.test.ts's real-transcript
      // tests, and the u2-red-live.log/u2-green-live.log reports): a
      // reconnect's post-replay _skink/task never carries the stopReason
      // only the live run's own closing push had. Not a client bug — the
      // client reflects each push faithfully, and can't invent a value
      // neither push carried. This assertion is a trip-wire: it should
      // start failing, and get folded into one plain deepEqual above, the
      // day the agent closes that gap.
      assert.equal(liveView.turns[0]!.stopReason, "end_turn");
      assert.equal(replayView.turns[0]!.stopReason, undefined);

      // --- preferences round-trip -----------------------------------------
      const before = await second.client.readPreferences();
      const marker = `live-test-${Date.now()}`;
      await second.client.replacePreferences(before.revision, { ...(before.values as object), liveTestMarker: marker });
      await second.stop();

      const third = await connect(storeDir, sessionId);
      try {
        const after = await third.client.readPreferences();
        assert.equal((after.values as Record<string, unknown>).liveTestMarker, marker);
      } finally {
        await third.stop();
      }
    } finally {
      if (first) await first.stop().catch(() => {});
      if (second) await second.stop().catch(() => {});
      rmSync(storeDir, { recursive: true, force: true });
    }
  },
);
