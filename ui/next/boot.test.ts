/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// boot()'s own tests, over a fake InProcessHost exactly like
// ui/src/wire/inProcessTransport.test.ts's — the real SkinkWireClient and
// AcpClient, run against a fake that models SkinkUIHost's "open"/
// "send"/"close"/"nextLink" actions and its channel/link pushes, with
// nothing DOM- or chrome-dependent on either side.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createInProcessTransport, type InProcessHost } from "../src/wire/inProcessTransport.ts";
import { SkinkWireClient } from "../src/wire/client.ts";
import { boot, sendMessage, type ConnectionPhase } from "./boot.ts";

interface Pending {
  resolve(): void;
  reject(error: Error): void;
}

function createFakeHost() {
  const calls: Array<{ action: string; args: unknown[] }> = [];
  const sent: Array<{ id: number; text: string }> = [];
  const openPending: Array<{ id: number } & Pending> = [];
  let nextLinkCount = 0;
  let deliver: ((message: unknown) => void) | null = null;

  const host: InProcessHost = {
    request(action, args) {
      calls.push({ action, args });
      switch (action) {
        case "open": {
          const id = args[0] as number;
          return new Promise<void>((resolve, reject) => {
            openPending.push({ id, resolve, reject });
          });
        }
        case "send": {
          const [id, text] = args as [number, string];
          sent.push({ id, text });
          return Promise.resolve();
        }
        case "close":
          return Promise.resolve();
        case "nextLink":
          nextLinkCount++;
          return Promise.resolve();
        default:
          return Promise.reject(new Error(`fake host: unexpected action "${action}"`));
      }
    },
    subscribe(next) {
      deliver = next;
      return () => {
        if (deliver === next) deliver = null;
      };
    },
  };

  return {
    host,
    calls,
    sent,
    get nextLinkCount() {
      return nextLinkCount;
    },
    channelId(): number {
      return calls.find(c => c.action === "open")!.args[0] as number;
    },
    resolveOpen(id: number) {
      const i = openPending.findIndex(p => p.id === id);
      openPending.splice(i, 1)[0]!.resolve();
    },
    rejectOpen(id: number, error: Error) {
      const i = openPending.findIndex(p => p.id === id);
      openPending.splice(i, 1)[0]!.reject(error);
    },
    pushChannel(id: number, type: "open" | "message" | "close" | "error", text?: unknown) {
      deliver?.({ channel: id, type, text });
    },
    /** A line as the agent itself would send it, wrapped in this channel's own push. */
    pushLine(id: number, line: unknown) {
      deliver?.({ channel: id, type: "message", text: JSON.stringify(line) });
    },
    pushIncomingLink(url: string) {
      deliver?.({ pane: "incomingLink", args: url });
    },
  };
}

/** The request this client sent for `method`, by reading it back off the
 * fake's own `sent` log — never hardcoding AcpClient's own id counter. */
function findSent(fake: ReturnType<typeof createFakeHost>, method: string): { id: number } {
  const id = fake.channelId();
  const entry = fake.sent.find(s => s.id === id && (JSON.parse(s.text) as { method?: string }).method === method);
  if (!entry) throw new Error(`no sent request for ${method}`);
  return JSON.parse(entry.text) as { id: number };
}

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));

test("a link opens while the agent is still starting", async () => {
  const fake = createFakeHost();
  const links: string[] = [];
  const phases: ConnectionPhase[] = [];
  const handle = boot(new SkinkWireClient(createInProcessTransport(fake.host)), "/tmp/x", {
    onPhase: phase => phases.push(phase),
    onSession: () => {},
    onPermissionRequest: () => {},
    onIncomingLink: url => links.push(url),
  });
  await tick();
  assert.equal(fake.nextLinkCount, 1, "links must not wait for the agent");
  fake.pushIncomingLink("https://example.com/");
  await tick();
  assert.deepEqual(links, ["https://example.com/"]);
  assert.deepEqual(phases, ["connecting"]);
  handle.dispose();
});

test("success: connecting, then initialize/newSession over the channel, then ready with a session, and one initial link arm", async () => {
  const fake = createFakeHost();
  const wire = new SkinkWireClient(createInProcessTransport(fake.host));
  const phases: Array<[ConnectionPhase, string | undefined]> = [];
  const sessions: unknown[] = [];
  boot(wire, "/work", {
    onPhase: (phase, message) => phases.push([phase, message]),
    onSession: session => sessions.push(session),
    onPermissionRequest: () => {},
    onIncomingLink: () => {},
  });
  assert.deepEqual(phases, [["connecting", undefined]]);

  await tick();
  const id = fake.channelId();
  fake.resolveOpen(id);
  await tick();
  fake.pushChannel(id, "open", { slug: "gpt-5", name: "GPT 5" });
  await tick();

  const init = findSent(fake, "initialize");
  fake.pushLine(id, { jsonrpc: "2.0", id: init.id, result: { protocolVersion: 1 } });
  await tick();

  const newSession = findSent(fake, "session/new");
  assert.deepEqual(JSON.parse(fake.sent.find(s => s.id === id && JSON.parse(s.text).id === newSession.id)!.text).params, {
    cwd: "/work",
    mcpServers: [],
  });
  fake.pushLine(id, { jsonrpc: "2.0", id: newSession.id, result: { sessionId: "sess-1" } });
  await tick();

  assert.deepEqual(phases, [
    ["connecting", undefined],
    ["ready", undefined],
  ]);
  assert.equal(sessions.length, 1);
  assert.equal((sessions[0] as { sessionId: string }).sessionId, "sess-1");
  assert.equal(fake.nextLinkCount, 1, "the first link is requested exactly once");
});

test("open refused: a readable message, phase settles on unavailable, and links still arm", async () => {
  const fake = createFakeHost();
  const wire = new SkinkWireClient(createInProcessTransport(fake.host));
  const phases: Array<[ConnectionPhase, string | undefined]> = [];
  boot(wire, "/work", {
    onPhase: (phase, message) => phases.push([phase, message]),
    onSession: () => assert.fail("must not reach a session"),
    onPermissionRequest: () => {},
    onIncomingLink: () => {},
  });
  await tick();
  fake.rejectOpen(fake.channelId(), new Error("no local model is set"));
  await tick();
  await tick();

  assert.deepEqual(phases, [
    ["connecting", undefined],
    ["unavailable", "no local model is set"],
  ]);
  assert.equal(fake.nextLinkCount, 1, "an unavailable agent must still arm the first link request");
});

test("close while connecting (before the open push) settles on unavailable, not closed", async () => {
  const fake = createFakeHost();
  const wire = new SkinkWireClient(createInProcessTransport(fake.host));
  const phases: Array<[ConnectionPhase, string | undefined]> = [];
  boot(wire, "/work", {
    onPhase: (phase, message) => phases.push([phase, message]),
    onSession: () => assert.fail("must not reach a session"),
    onPermissionRequest: () => {},
    onIncomingLink: () => {},
  });
  await tick();
  // open() itself is left pending; a close push arrives on its own, exactly
  // as channelTransport.test.ts's own "opened rejects when a close or an
  // error push arrives before the open push" models it.
  fake.pushChannel(fake.channelId(), "close");
  await tick();
  await tick();

  assert.equal(phases.length, 2);
  assert.equal(phases[0]![0], "connecting");
  assert.equal(phases[1]![0], "unavailable", "nothing may leave the phase at connecting forever");
  assert.ok(phases[1]![1], "a close before ready must still carry a readable message");
});

async function bootToReady(fake: ReturnType<typeof createFakeHost>, wire: SkinkWireClient) {
  const phases: Array<[ConnectionPhase, string | undefined]> = [];
  const sessions: Array<{ client: import("../src/agent/connection.ts").AcpClient; sessionId: string }> = [];
  const handle = boot(wire, "/work", {
    onPhase: (phase, message) => phases.push([phase, message]),
    onSession: session => sessions.push(session),
    onPermissionRequest: () => {},
    onIncomingLink: () => {},
  });
  await tick();
  const id = fake.channelId();
  fake.resolveOpen(id);
  fake.pushChannel(id, "open", { slug: "gpt-5" });
  await tick();
  fake.pushLine(id, { jsonrpc: "2.0", id: findSent(fake, "initialize").id, result: {} });
  await tick();
  const newSession = findSent(fake, "session/new");
  fake.pushLine(id, { jsonrpc: "2.0", id: newSession.id, result: { sessionId: "sess-1" } });
  await tick();
  return { handle, phases, sessions, id };
}

test("close after ready settles on closed, with no message", async () => {
  const fake = createFakeHost();
  const wire = new SkinkWireClient(createInProcessTransport(fake.host));
  const { phases, id } = await bootToReady(fake, wire);
  assert.deepEqual(phases.at(-1), ["ready", undefined]);

  fake.pushChannel(id, "close");
  await tick();
  assert.deepEqual(phases.at(-1), ["closed", undefined]);
});

test("a failure after the channel opens (initialize rejects) closes the transport too, and still settles on unavailable with the original message", async () => {
  const fake = createFakeHost();
  const wire = new SkinkWireClient(createInProcessTransport(fake.host));
  const phases: Array<[ConnectionPhase, string | undefined]> = [];
  boot(wire, "/work", {
    onPhase: (phase, message) => phases.push([phase, message]),
    onSession: () => assert.fail("must not reach a session"),
    onPermissionRequest: () => {},
    onIncomingLink: () => {},
  });
  await tick();
  const id = fake.channelId();
  fake.resolveOpen(id);
  fake.pushChannel(id, "open", { slug: "gpt-5" });
  await tick();
  const init = findSent(fake, "initialize");
  fake.pushLine(id, { jsonrpc: "2.0", id: init.id, error: { code: -32000, message: "the agent crashed on initialize" } });
  await tick();
  await tick();

  assert.deepEqual(phases.at(-1), ["unavailable", "the agent crashed on initialize"]);
  assert.ok(fake.calls.some(c => c.action === "close" && c.args[0] === id), "a failure after open must still close the channel");
});

test("prompt rejection: sendMessage turns a rejected prompt into a readable outcome, not a thrown error", async () => {
  const fake = createFakeHost();
  const wire = new SkinkWireClient(createInProcessTransport(fake.host));
  const { sessions, id } = await bootToReady(fake, wire);
  const { client, sessionId } = sessions[0]!;

  const sending = sendMessage(client, sessionId, "hello");
  await tick();
  const prompt = findSent(fake, "session/prompt");
  fake.pushLine(id, { jsonrpc: "2.0", id: prompt.id, error: { code: -32000, message: "the agent is busy" } });
  const outcome = await sending;
  assert.deepEqual(outcome, { ok: false, message: "the agent is busy" });
});

test("prompt success: sendMessage resolves with the agent's own result", async () => {
  const fake = createFakeHost();
  const wire = new SkinkWireClient(createInProcessTransport(fake.host));
  const { sessions, id } = await bootToReady(fake, wire);
  const { client, sessionId } = sessions[0]!;

  const sending = sendMessage(client, sessionId, "hello");
  await tick();
  const prompt = findSent(fake, "session/prompt");
  assert.deepEqual(JSON.parse(fake.sent.find(s => s.id === id && JSON.parse(s.text).id === prompt.id)!.text).params, {
    sessionId,
    prompt: [{ type: "text", text: "hello" }],
  });
  fake.pushLine(id, { jsonrpc: "2.0", id: prompt.id, result: { stopReason: "end_turn" } });
  const outcome = await sending;
  assert.deepEqual(outcome, { ok: true, result: { stopReason: "end_turn" } });
});

test("link re-arming: ready, then each incoming link is reported and re-arms the next request", async () => {
  const fake = createFakeHost();
  const wire = new SkinkWireClient(createInProcessTransport(fake.host));
  const links: string[] = [];
  const handle = boot(wire, "/work", {
    onPhase: () => {},
    onSession: () => {},
    onPermissionRequest: () => {},
    onIncomingLink: url => links.push(url),
  });
  await tick();
  const id = fake.channelId();
  fake.resolveOpen(id);
  fake.pushChannel(id, "open", { slug: "gpt-5" });
  await tick();
  fake.pushLine(id, { jsonrpc: "2.0", id: findSent(fake, "initialize").id, result: {} });
  await tick();
  fake.pushLine(id, { jsonrpc: "2.0", id: findSent(fake, "session/new").id, result: { sessionId: "sess-1" } });
  await tick();
  assert.equal(fake.nextLinkCount, 1);

  fake.pushIncomingLink("https://example.com/one");
  await tick();
  assert.deepEqual(links, ["https://example.com/one"]);
  assert.equal(fake.nextLinkCount, 2, "an incoming link must re-arm the next request");

  fake.pushIncomingLink("https://example.com/two");
  await tick();
  assert.deepEqual(links, ["https://example.com/one", "https://example.com/two"]);
  assert.equal(fake.nextLinkCount, 3);
  handle.dispose();
});

test("link re-arming also works while the agent is unavailable: an incoming link still surfaces and re-arms", async () => {
  const fake = createFakeHost();
  const wire = new SkinkWireClient(createInProcessTransport(fake.host));
  const links: string[] = [];
  boot(wire, "/work", {
    onPhase: () => {},
    onSession: () => assert.fail("must not reach a session"),
    onPermissionRequest: () => {},
    onIncomingLink: url => links.push(url),
  });
  await tick();
  fake.rejectOpen(fake.channelId(), new Error("no local model is set"));
  await tick();
  await tick();
  assert.equal(fake.nextLinkCount, 1, "unavailable must still arm the first request");

  fake.pushIncomingLink("https://example.com/opened-while-unavailable");
  await tick();
  assert.deepEqual(links, ["https://example.com/opened-while-unavailable"]);
  assert.equal(fake.nextLinkCount, 2, "a link opened while unavailable must still be shown, not lost");
});

test("dispose before the sequence settles stops it from reaching ready, and is idempotent", async () => {
  const fake = createFakeHost();
  const wire = new SkinkWireClient(createInProcessTransport(fake.host));
  const phases: ConnectionPhase[] = [];
  const handle = boot(wire, "/work", {
    onPhase: phase => phases.push(phase),
    onSession: () => assert.fail("a disposed boot must never reach a session"),
    onPermissionRequest: () => {},
    onIncomingLink: () => {},
  });
  await tick();
  const id = fake.channelId();
  handle.dispose();
  handle.dispose();
  fake.resolveOpen(id);
  fake.pushChannel(id, "open", { slug: "gpt-5" });
  await tick();
  await tick();
  assert.deepEqual(phases, ["connecting"], "a disposed boot must not report any later phase");
});
