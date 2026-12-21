/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { AcpClient, type LineTransport } from "./connection.ts";
import { createTaskStore } from "./store.ts";
import { loadFixture } from "./fixtures.ts";

function createFakeTransport(): { transport: LineTransport; deliver(line: unknown): void } {
  const handlers = new Set<(line: string) => void>();
  return {
    transport: {
      send() {},
      onLine(handler) {
        handlers.add(handler);
        return () => {
          handlers.delete(handler);
        };
      },
      close() {},
    },
    deliver(line: unknown) {
      const text = JSON.stringify(line);
      for (const handler of handlers) handler(text);
    },
  };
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
  const store = createTaskStore("sess-1", client);
  const seen: number[] = [];
  const unsubscribe = store.subscribe(() => seen.push(1));
  for (const line of loadFixture("allow.jsonl")) fake.deliver(line);
  assert.equal(seen.length, 8, "one notification per session/update or _skink/task push");
  unsubscribe();
  fake.deliver({
    jsonrpc: "2.0",
    method: "_skink/task",
    params: { sessionId: "sess-1", task: { identifier: "task-1", status: "idle" } },
  });
  assert.equal(seen.length, 8, "an unsubscribed listener must not be called again");
});

test("a live run and a reconnect's session/load replay build equal views, after reset", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const live = createTaskStore("sess-1", client);
  for (const line of loadFixture("allow.jsonl")) fake.deliver(line);
  const liveView = live.getSnapshot();
  live.dispose();

  // A fresh connection (a new device, or a reload of this one) reconnects:
  // its store starts from nothing, and the replay (the same pushes,
  // because the agent is replaying the same log) rebuilds the same view.
  const reconnected = createFakeTransport();
  const reconnectedClient = new AcpClient(reconnected.transport);
  const reloaded = createTaskStore("sess-1", reconnectedClient);
  reloaded.reset();
  for (const line of loadFixture("allow.jsonl")) reconnected.deliver(line);
  assert.deepEqual(reloaded.getSnapshot(), liveView);
});

test("a permission answered mid-replay clears waiting, matching the full live view", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const store = createTaskStore("sess-1", client);
  const lines = loadFixture("allow.jsonl");

  // Replay up to (and including) the task push that opens the wait, plus
  // the agent's re-sent permission request on this (new) connection.
  for (const line of lines.slice(0, 5)) fake.deliver(line);
  const waiting = store.getSnapshot().waiting;
  assert.deepEqual(waiting, { requestId: "100", toolCallId: "call-1", title: "Check the weather" });

  client.answerPermission(waiting!.requestId, true);
  for (const line of lines.slice(5)) fake.deliver(line);
  assert.equal(store.getSnapshot().waiting, undefined);

  const fullyLive = createFakeTransport();
  const fullyLiveClient = new AcpClient(fullyLive.transport);
  const fullyLiveStore = createTaskStore("sess-1", fullyLiveClient);
  for (const line of lines) fullyLive.deliver(line);
  assert.deepEqual(store.getSnapshot(), fullyLiveStore.getSnapshot());
});

test("dispose stops following the connection, and reset discards the view", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const store = createTaskStore("sess-1", client);
  for (const line of loadFixture("deny.jsonl").slice(0, 2)) {
    const line2 = { ...(line as Record<string, unknown>) };
    // deny.jsonl uses sess-2; relabel so this store (sess-1) sees it.
    (line2.params as Record<string, unknown>).sessionId = "sess-1";
    fake.deliver(line2);
  }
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
