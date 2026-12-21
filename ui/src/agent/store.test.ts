/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { AcpClient, type LineTransport } from "./connection.ts";
import { createTaskStore } from "./store.ts";
import { loadFixture, splitTranscript } from "./fixtures.ts";

interface FakeTransport {
  transport: LineTransport;
  sent: unknown[];
  deliver(line: unknown): void;
}

function createFakeTransport(): FakeTransport {
  const handlers = new Set<(line: string) => void>();
  const closeHandlers = new Set<() => void>();
  const sent: unknown[] = [];
  const fake: FakeTransport = {
    sent,
    transport: {
      send(line: string) {
        sent.push(JSON.parse(line));
      },
      onLine(handler) {
        handlers.add(handler);
        return () => {
          handlers.delete(handler);
        };
      },
      onClose(handler) {
        closeHandlers.add(handler);
        return () => {
          closeHandlers.delete(handler);
        };
      },
      close() {},
    },
    deliver(line: unknown) {
      const text = JSON.stringify(line);
      for (const handler of handlers) handler(text);
    },
  };
  return fake;
}

test("getSnapshot returns the same reference until the next change", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const store = createTaskStore("sess-1", client);
  store.subscribe(() => {});
  const first = store.getSnapshot();
  assert.equal(store.getSnapshot(), first, "unchanged snapshot must be the same reference, for useSyncExternalStore");
  fake.deliver({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" } } },
  });
  const second = store.getSnapshot();
  assert.notEqual(second, first);
  assert.equal(store.getSnapshot(), second);
});

test("a push for another session is ignored", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const store = createTaskStore("sess-1", client);
  let notified = 0;
  store.subscribe(() => notified++);
  fake.deliver({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "sess-other", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" } } },
  });
  assert.equal(notified, 0);
  assert.deepEqual(store.getSnapshot(), { identifier: "", status: "idle", turns: [] });
});

test("subscribers are notified on every change and not after unsubscribing", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const store = createTaskStore("native-1", client);
  const seen: number[] = [];
  const unsubscribe = store.subscribe(() => seen.push(1));
  // allow.jsonl, scoped to its one session ("native-1"): a live turn, a
  // mid-turn reload's replay, the turn's own end, and a later reconnect's
  // full replay — 19 session/update or _skink/task pushes in total (see
  // connection.test.ts).
  for (const line of loadFixture("allow.jsonl")) fake.deliver(line);
  assert.equal(seen.length, 19, "one notification per session/update or _skink/task push");
  unsubscribe();
  fake.deliver({
    jsonrpc: "2.0",
    method: "_skink/task",
    params: { sessionId: "native-1", task: { identifier: "task-x", status: "idle" } },
  });
  assert.equal(seen.length, 19, "an unsubscribed listener must not be called again");
});

test("a reconnect's own store, fed only the mid-turn reload's replay, matches the live connection at that point", () => {
  const phases = splitTranscript("allow.jsonl");

  const live = createFakeTransport();
  const liveClient = new AcpClient(live.transport);
  const liveStore = createTaskStore("native-1", liveClient);
  liveStore.subscribe(() => {});
  for (const line of phases.liveBeforeReload) live.deliver(line);
  const liveView = liveStore.getSnapshot();
  assert.equal(liveView.status, "waiting");

  // A second connection (a different device, or this one after a reload)
  // starts its own store from nothing and is fed only the agent's replay
  // of the turn so far — no reset needed, since this store never held
  // anything else.
  const reconnected = createFakeTransport();
  const reconnectedClient = new AcpClient(reconnected.transport);
  const reloaded = createTaskStore("native-1", reconnectedClient);
  reloaded.subscribe(() => {});
  for (const line of phases.reloadReplay) reconnected.deliver(line);
  assert.deepEqual(reloaded.getSnapshot(), liveView);
});

test("reset before re-feeding the same store with a mid-turn reload's replay avoids doubling the turn", () => {
  const phases = splitTranscript("deny.jsonl");
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const store = createTaskStore("native-1", client);
  store.subscribe(() => {});

  for (const line of phases.liveBeforeReload) fake.deliver(line);
  const beforeReset = store.getSnapshot();
  assert.equal(beforeReset.turns.length, 1);

  // Without this reset, the reload's replay delivers a second
  // user_message_chunk onto a turn that already has agent text and a
  // tool call, which task.ts (correctly, given no other signal) reads as
  // a new question starting a second turn — reset is what tells the store
  // this is a fresh rebuild, not a continuation.
  store.reset();
  for (const line of phases.reloadReplay) fake.deliver(line);
  assert.deepEqual(store.getSnapshot(), beforeReset, "a reset-then-replay must rebuild the same view, not double it");
});

test("load() resets and then calls client.loadSession, as one step", async () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const store = createTaskStore("native-1", client);
  store.subscribe(() => {});
  fake.deliver({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "native-1", update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "hi" } } },
  });
  assert.equal(store.getSnapshot().turns.length, 1);

  const loadCall = store.load({ cwd: "/tmp/store", mcpServers: [] });
  // The reset already happened, synchronously, before client.loadSession
  // even sent its request — there's no window where a caller could read
  // the old view back out between the two.
  assert.deepEqual(store.getSnapshot(), { identifier: "", status: "idle", turns: [] });
  assert.deepEqual(fake.sent.at(-1), {
    jsonrpc: "2.0",
    id: 1,
    method: "session/load",
    params: { sessionId: "native-1", cwd: "/tmp/store", mcpServers: [] },
  });
  const id = (fake.sent.at(-1) as { id: number }).id;
  fake.deliver({ jsonrpc: "2.0", id, result: {} });
  await loadCall;
});

test("answering the real re-sent permission request clears waiting and completes the turn", () => {
  const phases = splitTranscript("deny.jsonl");
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const store = createTaskStore("native-1", client);
  store.subscribe(() => {});

  for (const line of phases.liveBeforeReload) fake.deliver(line);
  store.reset();
  for (const line of phases.reloadReplay) fake.deliver(line);
  const waiting = store.getSnapshot().waiting;
  assert.deepEqual(waiting, { requestId: "approval-3", toolCallId: "tool-2", title: "pages__test_page__search" });

  client.answerPermission(waiting!.requestId, false);
  assert.deepEqual(fake.sent.at(-1), {
    jsonrpc: "2.0",
    id: "approval-3",
    result: { outcome: { outcome: "selected", optionId: "deny" } },
  });

  for (const line of phases.liveAfterAnswer) fake.deliver(line);
  const final = store.getSnapshot();
  assert.equal(final.waiting, undefined);
  assert.equal(final.status, "idle");
  assert.equal(final.turns[0]!.stopReason, "end_turn");
  assert.equal(final.turns[0]!.toolCalls[0]!.status, "failed");
});

test("dispose stops following the connection, and reset discards the view", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const store = createTaskStore("sess-1", client);
  store.subscribe(() => {});
  fake.deliver({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "sess-1", update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "hi" } } },
  });
  fake.deliver({
    jsonrpc: "2.0",
    method: "_skink/task",
    params: { sessionId: "sess-1", task: { identifier: "task-x", status: "running" } },
  });
  assert.notDeepEqual(store.getSnapshot(), { identifier: "", status: "idle", turns: [] });
  store.reset();
  assert.deepEqual(store.getSnapshot(), { identifier: "", status: "idle", turns: [] });

  store.dispose();
  let notified = false;
  store.subscribe(() => {
    notified = true;
  });
  fake.deliver({
    jsonrpc: "2.0",
    method: "_skink/task",
    params: { sessionId: "sess-1", task: { identifier: "task-x", status: "running" } },
  });
  assert.equal(notified, false, "a disposed store must not react to further pushes");
});

// --- A3: attach to the client lazily, on the first subscriber -----------

test("a store with no subscriber at all never reacts to the connection's pushes", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const store = createTaskStore("sess-1", client);
  fake.deliver({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "sess-1", update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "hi" } } },
  });
  assert.deepEqual(store.getSnapshot(), { identifier: "", status: "idle", turns: [] }, "nothing is watching, so nothing should have been folded in");
});

test("unsubscribing the last listener detaches, and a later push is missed until a new subscriber attaches again", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const store = createTaskStore("sess-1", client);
  const unsubscribe = store.subscribe(() => {});
  fake.deliver({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "sess-1", update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "one" } } },
  });
  assert.equal(store.getSnapshot().turns.length, 1);

  unsubscribe();
  fake.deliver({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "sess-1", update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "missed" } } },
  });
  assert.equal(store.getSnapshot().turns.length, 1, "a push while no one is subscribed must not be folded in");

  store.subscribe(() => {});
  fake.deliver({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "back" } } },
  });
  assert.equal(store.getSnapshot().turns[0]!.text, "back", "re-subscribing must re-attach to the connection's pushes");
});

// --- R3: isolate each listener, so one throwing one can't stop the rest -

test("a throwing subscriber doesn't stop the others from being notified", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const store = createTaskStore("sess-1", client);
  let seenByOther = 0;
  store.subscribe(() => {
    throw new Error("boom");
  });
  store.subscribe(() => {
    seenByOther++;
  });
  assert.doesNotThrow(() =>
    fake.deliver({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "sess-1", update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "hi" } } },
    }),
  );
  assert.equal(seenByOther, 1);
});
