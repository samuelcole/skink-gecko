/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { AcpClient, AcpError, type LineTransport } from "./connection.ts";
import { loadFixture, splitTranscript } from "./fixtures.ts";

interface FakeTransport {
  transport: LineTransport;
  sent: unknown[];
  deliver(line: unknown): void;
  deliverRaw(text: string): void;
  closed: boolean;
}

function createFakeTransport(): FakeTransport {
  const sent: unknown[] = [];
  const handlers = new Set<(line: string) => void>();
  const fake: FakeTransport = {
    sent,
    closed: false,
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
      close() {
        fake.closed = true;
      },
    },
    deliver(line: unknown) {
      const text = JSON.stringify(line);
      for (const handler of handlers) handler(text);
    },
    deliverRaw(text: string) {
      for (const handler of handlers) handler(text);
    },
  };
  return fake;
}

test("a request resolves with the matching id's result", async () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const call = client.newSession({ cwd: "/tmp", mcpServers: [] });
  assert.deepEqual(fake.sent[0], { jsonrpc: "2.0", id: 1, method: "session/new", params: { cwd: "/tmp", mcpServers: [] } });
  fake.deliver({ jsonrpc: "2.0", id: 1, result: { sessionId: "sess-1" } });
  assert.deepEqual(await call, { sessionId: "sess-1" });
});

test("a request rejects with an AcpError built from the error's message", async () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const call = client.prompt({ sessionId: "sess-1", prompt: [{ type: "text", text: "hi" }] });
  const id = (fake.sent[0] as { id: number }).id;
  fake.deliver({ jsonrpc: "2.0", id, error: { code: -32000, message: "no such session" } });
  await assert.rejects(call, (error: unknown) => {
    assert.ok(error instanceof AcpError);
    assert.equal((error as Error).message, "no such session");
    return true;
  });
});

test("cancel sends a notification, with no id and nothing to await", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  client.cancel("sess-1");
  assert.deepEqual(fake.sent, [{ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: "sess-1" } }]);
});

test("concurrent requests are kept apart by id, answered in any order", async () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const first = client.listSessions();
  const second = client.deleteSession("sess-2");
  const ids = fake.sent.map(m => (m as { id: number }).id);
  assert.equal(new Set(ids).size, 2);
  fake.deliver({ jsonrpc: "2.0", id: ids[1], result: { ok: true } });
  fake.deliver({ jsonrpc: "2.0", id: ids[0], result: ["sess-a", "sess-b"] });
  assert.deepEqual(await first, ["sess-a", "sess-b"]);
  assert.deepEqual(await second, { ok: true });
});

test("session/update and _skink/task pushes reach every subscriber, scoped by sessionId", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const updates: unknown[] = [];
  const tasks: unknown[] = [];
  client.onSessionUpdate((sessionId, update) => updates.push([sessionId, update]));
  client.onTask((sessionId, task) => tasks.push([sessionId, task]));

  // allow.jsonl: a live turn, a mid-turn reload's replay, the turn's own
  // end, and a later reconnect's full replay — every push this client
  // ever sees across both connections should still reach both handlers.
  for (const line of loadFixture("allow.jsonl")) fake.deliverRaw(JSON.stringify(line));

  assert.equal(updates.length, 13);
  assert.equal(tasks.length, 6);
  assert.deepEqual(updates[0], [
    "native-1",
    { sessionUpdate: "user_message_chunk", content: { type: "text", text: "search-please" } },
  ]);
  // The last _skink/task push is the later reconnect's own, post-replay
  // notification — idle, with the same stopReason the live run's own
  // final push carried (see task.test.ts's full-equality tests).
  const [lastSessionId, lastTask] = tasks.at(-1) as [string, { identifier: string; status: string; stopReason?: string }];
  assert.equal(lastSessionId, "native-1");
  assert.equal(lastTask.status, "idle");
  assert.equal(lastTask.stopReason, "end_turn");
  assert.equal(lastTask.identifier, (tasks[0] as [string, { identifier: string }])[1].identifier);
});

test("a session/request_permission request is delivered and answered by its own id, allow or deny", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const requests: unknown[] = [];
  client.onPermissionRequest(request => requests.push(request));

  const [permissionLine] = splitTranscript("allow.jsonl").liveBeforeReload.filter(
    line => (line as { method?: string }).method === "session/request_permission",
  );
  fake.deliverRaw(JSON.stringify(permissionLine));

  assert.equal(requests.length, 1);
  const request = requests[0] as { requestId: string; sessionId: string; options: unknown[] };
  assert.equal(request.requestId, "approval-3");
  assert.equal(request.sessionId, "native-1");
  assert.deepEqual(request.options, [
    { kind: "allow_once", name: "Allow once", optionId: "allow" },
    { kind: "reject_once", name: "Deny", optionId: "deny" },
  ]);

  client.answerPermission("approval-3", true);
  assert.deepEqual(fake.sent.at(-1), {
    jsonrpc: "2.0",
    id: "approval-3",
    result: { outcome: { outcome: "selected", optionId: "allow" } },
  });
});

test("the real transcript's own mid-turn reload re-sends the permission request with the same id", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const requestIds: string[] = [];
  client.onPermissionRequest(request => requestIds.push(request.requestId));

  const phases = splitTranscript("deny.jsonl");
  for (const line of [...phases.liveBeforeReload, ...phases.reloadReplay]) {
    const msg = line as { method?: string };
    if (msg.method === "session/request_permission") fake.deliverRaw(JSON.stringify(line));
  }

  assert.deepEqual(requestIds, ["approval-3", "approval-3"]);
});

test("answering a permission request with allow=false sends the deny option", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  fake.deliverRaw(
    JSON.stringify({
      jsonrpc: "2.0",
      id: "req-7",
      method: "session/request_permission",
      params: { sessionId: "sess-9", toolCall: { toolCallId: "c" }, options: [{ optionId: "allow" }, { optionId: "deny" }] },
    }),
  );
  client.answerPermission("req-7", false);
  assert.deepEqual(fake.sent.at(-1), {
    jsonrpc: "2.0",
    id: "req-7",
    result: { outcome: { outcome: "selected", optionId: "deny" } },
  });
});

test("answering an unknown or already-answered requestId is a silent no-op", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  client.answerPermission("never-seen", true);
  assert.equal(fake.sent.length, 0);

  fake.deliverRaw(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 5,
      method: "session/request_permission",
      params: { sessionId: "s", toolCall: {}, options: [{ optionId: "allow" }, { optionId: "deny" }] },
    }),
  );
  client.answerPermission("5", true);
  assert.equal(fake.sent.length, 1);
  client.answerPermission("5", true);
  assert.equal(fake.sent.length, 1, "answering the same requestId twice must not send a second response");
});

test("a re-sent permission request after a reconnect's replay fires the handler again with the same requestId", () => {
  // Simulates: reconnect, session/load replays the log, then the agent
  // re-sends the still-pending session/request_permission with the same
  // JSON-RPC id it used before the disconnect.
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const requestIds: string[] = [];
  client.onPermissionRequest(request => requestIds.push(request.requestId));

  const permissionLine = {
    jsonrpc: "2.0",
    id: 100,
    method: "session/request_permission",
    params: { sessionId: "sess-1", toolCall: { toolCallId: "call-1" }, options: [{ optionId: "allow" }, { optionId: "deny" }] },
  };
  fake.deliverRaw(JSON.stringify(permissionLine)); // first connection, before the disconnect
  fake.deliverRaw(JSON.stringify(permissionLine)); // re-sent after session/load replay on the new connection

  assert.deepEqual(requestIds, ["100", "100"]);
  client.answerPermission("100", true);
  assert.deepEqual(fake.sent.at(-1), {
    jsonrpc: "2.0",
    id: 100,
    result: { outcome: { outcome: "selected", optionId: "allow" } },
  });
});

test("readPreferences and replacePreferences send skink/preferences with the read or write shape", async () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);

  const read = client.readPreferences();
  assert.deepEqual(fake.sent[0], { jsonrpc: "2.0", id: 1, method: "skink/preferences", params: {} });
  fake.deliver({
    jsonrpc: "2.0",
    id: 1,
    result: { version: 1, revision: 3, identifier: "default", rev: 3, updated_at: "2026-01-01T00:00:00Z", values: { theme: "dark" } },
  });
  assert.deepEqual(await read, {
    version: 1,
    revision: 3,
    identifier: "default",
    rev: 3,
    updated_at: "2026-01-01T00:00:00Z",
    values: { theme: "dark" },
  });

  const replace = client.replacePreferences(3, { theme: "light" });
  assert.deepEqual(fake.sent[1], {
    jsonrpc: "2.0",
    id: 2,
    method: "skink/preferences",
    params: { revision: 3, values: { theme: "light" } },
  });
  fake.deliver({ jsonrpc: "2.0", id: 2, result: { revision: 4 } });
  assert.deepEqual(await replace, { revision: 4 });
});

test("a stale revision rejects, like any other error", async () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const replace = client.replacePreferences(1, { theme: "light" });
  const id = (fake.sent[0] as { id: number }).id;
  fake.deliver({ jsonrpc: "2.0", id, error: { message: "stale revision" } });
  await assert.rejects(replace, (error: unknown) => {
    assert.ok(error instanceof AcpError);
    assert.equal((error as Error).message, "stale revision");
    return true;
  });
});

test("an unparsable or unmatched line is ignored, and a later valid one still resolves", async () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const call = client.listSessions();
  fake.deliverRaw("{not json");
  fake.deliverRaw("null");
  fake.deliverRaw('"a string, not an object"');
  fake.deliverRaw("42");
  fake.deliver({ jsonrpc: "2.0", id: 999, result: "for a different request" });
  let settled = false;
  call.then(() => {
    settled = true;
  });
  await Promise.resolve();
  assert.equal(settled, false);
  const id = (fake.sent[0] as { id: number }).id;
  fake.deliver({ jsonrpc: "2.0", id, result: [] });
  assert.deepEqual(await call, []);
});

test("dispose stops delivering further lines", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const updates: unknown[] = [];
  client.onSessionUpdate((sessionId, update) => updates.push([sessionId, update]));
  client.dispose();
  fake.deliverRaw(
    JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "late" } } },
    }),
  );
  assert.equal(updates.length, 0);
});
