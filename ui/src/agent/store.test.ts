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
  for (const line of phases.reloadReplay) reconnected.deliver(line);
  assert.deepEqual(reloaded.getSnapshot(), liveView);
});

test("reset before re-feeding the same store with a mid-turn reload's replay avoids doubling the turn", () => {
  const phases = splitTranscript("deny.jsonl");
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const store = createTaskStore("native-1", client);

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

test("a store with no subscriber at all still follows load()'s replay, matching the live view", async () => {
  // The scenario that made lazy attach the wrong design: load() can run,
  // and its replay arrive, before anything has subscribed yet (React's
  // own subscribe effect hasn't run) — the store still has to be
  // following the connection by then, or this replay is lost for good.
  const live = createFakeTransport();
  const liveClient = new AcpClient(live.transport);
  const liveStore = createTaskStore("native-1", liveClient);
  live.deliver({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "native-1", update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "search-please" } } },
  });
  live.deliver({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "native-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Found it." } } },
  });
  live.deliver({
    jsonrpc: "2.0",
    method: "_skink/task",
    params: { sessionId: "native-1", task: { identifier: "task-x", status: "idle", stopReason: "end_turn" } },
  });
  const liveView = liveStore.getSnapshot();
  assert.equal(liveView.turns[0]!.question, "search-please");
  assert.equal(liveView.turns[0]!.text, "Found it.");

  const reconnected = createFakeTransport();
  const reconnectedClient = new AcpClient(reconnected.transport);
  const reloaded = createTaskStore("native-1", reconnectedClient);
  // No subscribe() call at all before load() runs and the replay below
  // arrives as its reply.
  const loadCall = reloaded.load({ cwd: "/tmp/store", mcpServers: [] });
  const id = (reconnected.sent.at(-1) as { id: number }).id;
  reconnected.deliver({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "native-1", update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "search-please" } } },
  });
  reconnected.deliver({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "native-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Found it." } } },
  });
  reconnected.deliver({
    jsonrpc: "2.0",
    method: "_skink/task",
    params: { sessionId: "native-1", task: { identifier: "task-x", status: "idle", stopReason: "end_turn" } },
  });
  reconnected.deliver({ jsonrpc: "2.0", id, result: {} });
  await loadCall;
  assert.deepEqual(reloaded.getSnapshot(), liveView, "a replay with no subscriber yet must still be folded in");
});

test("a message says that the person typed it only when the agent does", () => {
  const { transport, deliver } = createFakeTransport();
  const store = createTaskStore("s1", new AcpClient(transport));
  store.subscribe(() => {});
  const say = (sessionUpdate: string, text: string, _meta?: unknown) =>
    deliver({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update: { sessionUpdate, content: { type: "text", text }, ...(_meta ? { _meta } : {}) } } });
  const typed = { skink: { typed: true } };
  for (const meta of [typed, undefined, { skink: {} }]) {
    say("user_message_chunk", "words", meta);
    say("agent_message_chunk", "an answer", typed); // means nothing on an answer
  }
  // Two parts of one message: both have to be typed.
  say("user_message_chunk", "mine", typed);
  say("user_message_chunk", " and not mine");
  assert.deepEqual(store.getSnapshot().turns.map(turn => turn.typed), [true, undefined, undefined, undefined]);
  say("user_message_chunk", "dropped", { skink: { typed: "yes" } });
  assert.equal(store.getSnapshot().turns.at(-1)!.question, "mine and not mine");
});

test("answering the real re-sent permission request clears waiting and completes the turn", () => {
  const phases = splitTranscript("deny.jsonl");
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const store = createTaskStore("native-1", client);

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

// The store follows the connection for its whole life, not only while
// subscribed: subscribe/unsubscribe control notification alone.

test("a store with no subscriber at all still folds in the connection's pushes", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const store = createTaskStore("sess-1", client);
  fake.deliver({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "sess-1", update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "hi" } } },
  });
  fake.deliver({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "there" } } },
  });
  assert.equal(store.getSnapshot().turns.length, 1, "nobody watching must not mean nothing was folded in");
  assert.equal(store.getSnapshot().turns[0]!.question, "hi");
  assert.equal(store.getSnapshot().turns[0]!.text, "there");
});

test("unsubscribing the last listener stops notifications, but the store keeps folding in pushes underneath", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const store = createTaskStore("sess-1", client);
  let seen = 0;
  const unsubscribe = store.subscribe(() => seen++);
  fake.deliver({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "sess-1", update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "one" } } },
  });
  assert.equal(seen, 1);
  assert.equal(store.getSnapshot().turns[0]!.question, "one");

  unsubscribe();
  fake.deliver({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "still here" } } },
  });
  assert.equal(seen, 1, "an unsubscribed listener must not be called again");
  assert.equal(store.getSnapshot().turns[0]!.text, "still here", "the view must still have moved on, even with nobody subscribed");

  store.subscribe(() => seen++);
  fake.deliver({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: " and more" } } },
  });
  assert.equal(seen, 2);
  assert.equal(store.getSnapshot().turns[0]!.text, "still here and more");
});

test("a store disposed mid-dispatch ignores the push already in flight for it", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const storeA = createTaskStore("sess-1", client);
  const storeB = createTaskStore("sess-1", client);
  // The connection's dispatch loop snapshots both stores' handlers before
  // calling either; storeA's own subscriber disposes storeB from inside
  // that same dispatch, before the loop ever reaches storeB's handler.
  storeA.subscribe(() => storeB.dispose());
  fake.deliver({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "sess-1", update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "hi" } } },
  });
  assert.deepEqual(
    storeB.getSnapshot(),
    { identifier: "", status: "idle", turns: [] },
    "a store disposed mid-dispatch must not fold in the push already queued for it",
  );
});

// One throwing listener must not stop the others from being notified.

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
