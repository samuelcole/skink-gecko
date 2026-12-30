/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { AcpClient, AcpError, readModelState, type LineTransport } from "./connection.ts";
import { loadFixture, splitTranscript } from "./fixtures.ts";

interface FakeTransport {
  transport: LineTransport;
  sent: unknown[];
  deliver(line: unknown): void;
  deliverRaw(text: string): void;
  closed: boolean;
  /** Simulate the *other* side going away on its own (not this side
   * calling `transport.close()`): fires the registered `onClose`
   * handlers directly, the way a socket's close event or a child
   * process's exit would. */
  closeFromOtherSide(): void;
}

function createFakeTransport(): FakeTransport {
  const sent: unknown[] = [];
  const handlers = new Set<(line: string) => void>();
  const closeHandlers = new Set<() => void>();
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
      onClose(handler) {
        closeHandlers.add(handler);
        return () => {
          closeHandlers.delete(handler);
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
    closeFromOtherSide() {
      for (const handler of [...closeHandlers]) handler();
    },
  };
  return fake;
}

test("an immediate layout refusal settles the request before a retry", { timeout: 1000 }, async () => {
  const fake = createFakeTransport();
  fake.transport.send = line => {
    const { id } = JSON.parse(line);
    fake.deliver({ jsonrpc: "2.0", id, error: { code: -32602, message: "stale layout" } });
  };
  const client = new AcpClient(fake.transport);
  const request = client.replacePreferences(1, {});
  fake.closeFromOtherSide(); // an unanswered request would get the disconnect error instead
  await assert.rejects(request, /stale layout/);
});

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

test("a message written instead of an answer is a Deny with a mark on it, so an agent that doesn't know the mark does nothing", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const ask = (id: string) =>
    fake.deliverRaw(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "session/request_permission",
        params: { sessionId: "s", toolCall: { toolCallId: "c" }, options: [{ optionId: "allow" }, { optionId: "deny" }] },
      }),
    );
  ask("req-8");
  assert.equal(client.answerPermission("req-8", "replied"), true);
  assert.deepEqual(fake.sent.at(-1), {
    jsonrpc: "2.0",
    id: "req-8",
    result: { outcome: { outcome: "selected", optionId: "deny" }, _meta: { skink: { replied: true } } },
  });
  // Allow was pressed first: that's the answer, and the message waits its turn.
  ask("req-9");
  client.answerPermission("req-9", true);
  assert.equal(client.answerPermission("req-9", "replied"), false);
  assert.equal(fake.sent.length, 2);
});

test("a call that ended with a message instead of an answer is shown, not dropped", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const seen: unknown[] = [];
  client.onSessionUpdate((_, update) => seen.push(update));
  const update = { sessionUpdate: "tool_call_update", toolCallId: "c", status: "failed", _meta: { skink: { permission: "replied" } } };
  fake.deliverRaw(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s", update } }));
  assert.deepEqual(seen, [update]);
});

test("answering an unknown or already-answered requestId is a silent no-op, reported through the return value", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  assert.equal(client.answerPermission("never-seen", true), false, "nothing was ever open under this requestId");
  assert.equal(fake.sent.length, 0);

  fake.deliverRaw(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 5,
      method: "session/request_permission",
      params: { sessionId: "s", toolCall: {}, options: [{ optionId: "allow" }, { optionId: "deny" }] },
    }),
  );
  assert.equal(client.answerPermission("5", true), true);
  assert.equal(fake.sent.length, 1);
  assert.equal(client.answerPermission("5", true), false, "answering the same requestId twice must not send a second response");
  assert.equal(fake.sent.length, 1);
});

test("a reconnect's own AcpClient, fed the re-sent permission request, fires its handler with the same requestId the first connection saw", () => {
  // A genuine reconnect: two separate transports and two separate
  // AcpClient instances, not one client fed the same push twice — the
  // first stands in for the connection before a disconnect, the second
  // for session/load replaying the log on a new one afterwards, both
  // seeing the agent re-send the still-pending session/request_permission
  // with the same JSON-RPC id it used before.
  const permissionLine = {
    jsonrpc: "2.0",
    id: 100,
    method: "session/request_permission",
    params: { sessionId: "sess-1", toolCall: { toolCallId: "call-1" }, options: [{ optionId: "allow" }, { optionId: "deny" }] },
  };

  const first = createFakeTransport();
  const firstClient = new AcpClient(first.transport);
  const firstRequestIds: string[] = [];
  firstClient.onPermissionRequest(request => firstRequestIds.push(request.requestId));
  first.deliverRaw(JSON.stringify(permissionLine));
  assert.deepEqual(firstRequestIds, ["100"]);
  first.closeFromOtherSide();

  const second = createFakeTransport();
  const secondClient = new AcpClient(second.transport);
  const secondRequestIds: string[] = [];
  secondClient.onPermissionRequest(request => secondRequestIds.push(request.requestId));
  second.deliverRaw(JSON.stringify(permissionLine));
  assert.deepEqual(secondRequestIds, ["100"]);

  secondClient.answerPermission("100", true);
  assert.deepEqual(second.sent.at(-1), {
    jsonrpc: "2.0",
    id: 100,
    result: { outcome: { outcome: "selected", optionId: "allow" } },
  });
  // The first connection is already closed, so it has nothing left to
  // answer, by its own `requestId` or any other.
  assert.equal(firstClient.answerPermission("100", true), false);
});

test("readPreferences and replacePreferences send skink/preferences with the read or write shape", async () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);

  const read = client.readPreferences();
  assert.deepEqual(fake.sent[0], { jsonrpc: "2.0", id: 1, method: "skink/preferences", params: {} });
  fake.deliver({
    jsonrpc: "2.0",
    id: 1,
    result: { revision: 3, identifier: "default", updated_at: "2026-01-01T00:00:00Z", values: { theme: "dark" } },
  });
  assert.deepEqual(await read, {
    revision: 3,
    identifier: "default",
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
  fake.deliver({
    jsonrpc: "2.0",
    id: 2,
    result: { revision: 4, identifier: "default", updated_at: "2026-01-01T00:05:00Z", values: { theme: "light" } },
  });
  assert.deepEqual(await replace, {
    revision: 4,
    identifier: "default",
    updated_at: "2026-01-01T00:05:00Z",
    values: { theme: "light" },
  });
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

test("dispose is idempotent", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  client.dispose();
  assert.doesNotThrow(() => client.dispose());
});

// Every agent-to-client request must get a reply, even one this client
// can't satisfy, so the agent is never left waiting forever.

test("an agent request with an unknown method gets a -32601 reply", () => {
  const fake = createFakeTransport();
  new AcpClient(fake.transport); // constructing it attaches it to the transport
  fake.deliverRaw(
    JSON.stringify({ jsonrpc: "2.0", id: 9, method: "session/no_such_method", params: {} }),
  );
  assert.deepEqual(fake.sent, [{ jsonrpc: "2.0", id: 9, error: { code: -32601, message: "unsupported method: session/no_such_method" } }]);
});

for (const [label, params] of [
  ["missing params entirely", undefined],
  ["missing sessionId", { toolCall: {}, options: [{ optionId: "allow" }] }],
  ["missing options", { sessionId: "s", toolCall: {} }],
  ["options not an array", { sessionId: "s", toolCall: {}, options: "nope" }],
  ["an option with no optionId", { sessionId: "s", toolCall: {}, options: [{ notAnOptionId: true }] }],
] as const) {
  test(`a malformed session/request_permission request (${label}) gets a -32602 reply`, () => {
    const fake = createFakeTransport();
    const client = new AcpClient(fake.transport);
    const requests: unknown[] = [];
    client.onPermissionRequest(request => requests.push(request));
    fake.deliverRaw(JSON.stringify({ jsonrpc: "2.0", id: 9, method: "session/request_permission", params }));
    assert.equal(requests.length, 0, "a malformed request must not reach a permission handler");
    assert.equal(fake.sent.length, 1);
    const reply = fake.sent[0] as { id: number; error: { code: number } };
    assert.equal(reply.id, 9);
    assert.equal(reply.error.code, -32602);
  });
}

// A transport close — this side's own dispose(), or the other side going
// away on its own — must tear the connection down cleanly.

test("the transport closing on its own rejects every pending outgoing request", async () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const first = client.listSessions();
  const second = client.initialize();
  fake.closeFromOtherSide();
  await assert.rejects(first, AcpError);
  await assert.rejects(second, AcpError);
});

test("dispose rejects every pending outgoing request, the same as a transport close", async () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const pending = client.listSessions();
  client.dispose();
  await assert.rejects(pending, AcpError);
});

test("a request made after the transport closes rejects immediately, without sending anything", async () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  fake.closeFromOtherSide();
  await assert.rejects(client.listSessions(), AcpError);
  assert.equal(fake.sent.length, 0, "nothing should be sent on an already-closed connection");
});

test("a close clears any open permission request, and answerPermission after close is a no-op", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  fake.deliverRaw(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "session/request_permission",
      params: { sessionId: "s", toolCall: {}, options: [{ optionId: "allow" }, { optionId: "deny" }] },
    }),
  );
  fake.closeFromOtherSide();
  assert.equal(client.answerPermission("1", true), false);
  assert.equal(fake.sent.length, 0);
});

test("cancel after close is a silent no-op, not a throw", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  fake.closeFromOtherSide();
  assert.doesNotThrow(() => client.cancel("sess-1"));
  assert.equal(fake.sent.length, 0);
});

// A push's own shape is checked before it's dispatched, and one throwing
// handler must never stop a push from reaching the rest.

test("a session/update push with a recognized tag but a missing required field (agent_message_chunk with no content) is dropped, not dispatched", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const updates: unknown[] = [];
  client.onSessionUpdate((sessionId, update) => updates.push([sessionId, update]));
  assert.equal(client.droppedMessageCount, 0);
  fake.deliverRaw(
    JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "sess-1", update: { sessionUpdate: "agent_message_chunk" } },
    }),
  );
  assert.equal(updates.length, 0, "a malformed push must not reach a session/update handler");
  assert.equal(client.droppedMessageCount, 1);
  // A later, well-formed push still goes through — one malformed line
  // doesn't poison the connection.
  fake.deliverRaw(
    JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" } } },
    }),
  );
  assert.equal(updates.length, 1);
});

test("a _skink/task push with a malformed waiting field is dropped, not dispatched", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const tasks: unknown[] = [];
  client.onTask((sessionId, task) => tasks.push([sessionId, task]));
  fake.deliverRaw(
    JSON.stringify({
      jsonrpc: "2.0",
      method: "_skink/task",
      params: { sessionId: "sess-1", task: { identifier: "t1", status: "waiting", waiting: { requestId: "r1" } } },
    }),
  );
  assert.equal(tasks.length, 0);
  assert.equal(client.droppedMessageCount, 1);
});

test("a _skink/task push with a status outside the known set is dropped, not dispatched", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const tasks: unknown[] = [];
  client.onTask((sessionId, task) => tasks.push([sessionId, task]));
  fake.deliverRaw(
    JSON.stringify({
      jsonrpc: "2.0",
      method: "_skink/task",
      params: { sessionId: "sess-1", task: { identifier: "t1", status: "not-a-real-status" } },
    }),
  );
  assert.equal(tasks.length, 0);
  assert.equal(client.droppedMessageCount, 1);
});

test("a tool_call_update whose _meta.skink.permission is outside the known set is dropped, not dispatched", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const updates: unknown[] = [];
  client.onSessionUpdate((sessionId, update) => updates.push([sessionId, update]));
  fake.deliverRaw(
    JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "sess-1",
        update: { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed", _meta: { skink: { permission: "not-a-real-outcome" } } },
      },
    }),
  );
  assert.equal(updates.length, 0);
  assert.equal(client.droppedMessageCount, 1);
});

test("a tool call whose _meta.skink.step isn't text is dropped, not dispatched", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const updates: unknown[] = [];
  client.onSessionUpdate((sessionId, update) => updates.push([sessionId, update]));
  const call = { toolCallId: "c1", title: "search", kind: "other", status: "pending" };
  for (const step of [{ words: 1 }, "Searching the web"]) {
    for (const sessionUpdate of ["tool_call", "tool_call_update"]) {
      const update = { sessionUpdate, ...call, _meta: { skink: { step } } };
      fake.deliverRaw(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-1", update } }));
    }
  }
  assert.equal(updates.length, 2);
  assert.equal(client.droppedMessageCount, 2);
});

test("what a call has done so far must be a list of worded steps", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const updates: unknown[] = [];
  client.onSessionUpdate((sessionId, update) => updates.push([sessionId, update]));
  const send = (steps: unknown) =>
    fake.deliverRaw(
      JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-1", update: { sessionUpdate: "tool_call_update", toolCallId: "c1", _meta: { skink: { steps } } } } }),
    );
  for (const steps of ["Clicked “Next”", [{ text: "Clicked “Next”" }], [{ text: 7, status: "completed" }], [null]]) send(steps);
  assert.equal(updates.length, 0);
  send([]);
  send([{ text: "Clicked “Next”", status: "completed" }]);
  assert.equal(updates.length, 2);
  assert.equal(client.droppedMessageCount, 4);
});

test("an answer's _meta.skink.handBack must be the shape this reads, or the push is dropped", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const offers: unknown[] = [];
  client.onSessionUpdate((_, update) => offers.push(update.sessionUpdate === "agent_message_chunk" && update._meta?.skink?.handBack));
  for (const handBack of [{}, { page: "shop_example", doing: "Back to shop.example" }, { page: 1 }, { doing: 1 }, "yes"]) {
    const update = { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "." }, _meta: { skink: { handBack } } };
    fake.deliverRaw(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-1", update } }));
  }
  assert.deepEqual(offers, [{}, { page: "shop_example", doing: "Back to shop.example" }]);
  assert.equal(client.droppedMessageCount, 3);
});

test("a tool_call_update's own _meta.skink.passage reaches the handler when it's shaped like one", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const updates: unknown[] = [];
  client.onSessionUpdate((sessionId, update) => updates.push([sessionId, update]));
  const passage = { text: "eight on Tuesdays", site: "example.org", url: "https://example.org/hours" };
  fake.deliverRaw(
    JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "sess-1",
        update: { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed", _meta: { skink: { passage } } },
      },
    }),
  );
  assert.equal(updates.length, 1);
  assert.equal(client.droppedMessageCount, 0);
  assert.deepEqual((updates[0] as [string, { _meta?: { skink?: { passage?: unknown } } }])[1]._meta?.skink?.passage, passage);
});

test("a passage with no text, or a site/url that isn't text, is dropped, not dispatched", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const updates: unknown[] = [];
  client.onSessionUpdate((sessionId, update) => updates.push([sessionId, update]));
  for (const passage of [{ site: "example.org" }, { text: 1 }, { text: "ok", site: 1 }, { text: "ok", url: 1 }, "eight on Tuesdays"]) {
    fake.deliverRaw(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "sess-1",
          update: { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed", _meta: { skink: { passage } } },
        },
      }),
    );
  }
  assert.equal(updates.length, 0);
  assert.equal(client.droppedMessageCount, 5);
});

test("a passage with just text, or with text and only one of site/url, is still valid", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const updates: unknown[] = [];
  client.onSessionUpdate((sessionId, update) => updates.push([sessionId, update]));
  for (const passage of [{ text: "ok" }, { text: "ok", site: "example.org" }, { text: "ok", url: "https://example.org/" }]) {
    fake.deliverRaw(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "sess-1",
          update: { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed", _meta: { skink: { passage } } },
        },
      }),
    );
  }
  assert.equal(updates.length, 3);
  assert.equal(client.droppedMessageCount, 0);
});

test("an answer's _meta.skink.goOn must be true or false, or the push is dropped", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const offers: unknown[] = [];
  client.onSessionUpdate((_, update) => offers.push(update.sessionUpdate === "agent_message_chunk" && update._meta?.skink?.goOn));
  for (const goOn of [true, "yes", 1, null, false]) {
    const update = { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "." }, _meta: { skink: { goOn } } };
    fake.deliverRaw(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-1", update } }));
  }
  assert.deepEqual(offers, [true, false]);
  assert.equal(client.droppedMessageCount, 3);
});

test("a throwing session/update handler doesn't stop the push from reaching the others", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const seen: string[] = [];
  client.onSessionUpdate(() => {
    throw new Error("boom");
  });
  client.onSessionUpdate(() => seen.push("second"));
  assert.doesNotThrow(() =>
    fake.deliverRaw(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: "sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" } } },
      }),
    ),
  );
  assert.deepEqual(seen, ["second"]);
});

test("a throwing permission handler doesn't stop the push from reaching the others, or the reply from being sent", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const seen: string[] = [];
  client.onPermissionRequest(() => {
    throw new Error("boom");
  });
  client.onPermissionRequest(request => seen.push(request.requestId));
  assert.doesNotThrow(() =>
    fake.deliverRaw(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 42,
        method: "session/request_permission",
        params: { sessionId: "s", toolCall: {}, options: [{ optionId: "allow" }, { optionId: "deny" }] },
      }),
    ),
  );
  assert.deepEqual(seen, ["42"]);
});

// The pending-permission map is keyed by the id's type as well as its
// value, not just String(id), so a number id and a same-looking string id
// open at once don't clobber each other.

test("a number id and a string id that stringify the same stay independently answerable, each replied to with its own id type", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  fake.deliverRaw(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 100,
      method: "session/request_permission",
      params: { sessionId: "s", toolCall: {}, options: [{ optionId: "allow" }, { optionId: "deny" }] },
    }),
  );
  fake.deliverRaw(
    JSON.stringify({
      jsonrpc: "2.0",
      id: "100",
      method: "session/request_permission",
      params: { sessionId: "s", toolCall: {}, options: [{ optionId: "allow" }, { optionId: "deny" }] },
    }),
  );
  // Both must still be open: the second delivery must not have silently
  // overwritten the first's entry in the pending-permission map just
  // because String(100) === String("100").
  assert.equal(client.answerPermission("100", true), true);
  assert.equal(client.answerPermission("100", true), true);
  assert.equal(client.answerPermission("100", true), false, "both must have been answered by now");

  // Each reply must carry its own id back, with its own type — a reply
  // meant for the number id must not turn into a string, or vice versa.
  assert.deepEqual(fake.sent, [
    { jsonrpc: "2.0", id: 100, result: { outcome: { outcome: "selected", optionId: "allow" } } },
    { jsonrpc: "2.0", id: "100", result: { outcome: { outcome: "selected", optionId: "allow" } } },
  ]);
  assert.equal(typeof (fake.sent[0] as { id: unknown }).id, "number");
  assert.equal(typeof (fake.sent[1] as { id: unknown }).id, "string");
});

test("readModelState reads a valid state from initialize's own _meta.skink.model", () => {
  assert.deepEqual(
    readModelState({ protocolVersion: 1, _meta: { skink: { model: { state: "loading" } } } }),
    { state: "loading" },
  );
  assert.deepEqual(
    readModelState({ _meta: { skink: { model: { state: "failed", reason: "memory", required: 8e9, available: 2e9 } } } }),
    { state: "failed", reason: "memory", required: 8e9, available: 2e9 },
  );
});

test("readModelState reads as ready when _meta is absent, or the model is malformed", () => {
  assert.deepEqual(readModelState({ protocolVersion: 1 }), { state: "ready" }, "no _meta at all");
  assert.deepEqual(readModelState(undefined), { state: "ready" }, "not even an object");
  assert.deepEqual(
    readModelState({ _meta: { skink: { model: { state: "not-a-real-state" } } } }),
    { state: "ready" },
    "a state outside the known set",
  );
  assert.deepEqual(
    readModelState({ _meta: { skink: { model: { state: "failed", reason: "not-a-real-reason" } } } }),
    { state: "ready" },
    "a reason outside the known set",
  );
  assert.deepEqual(
    readModelState({ _meta: { skink: { model: { state: "failed", reason: "memory", required: "a lot" } } } }),
    { state: "ready" },
    "required must be a safe integer, not just present",
  );
});

test("a valid _skink/model push reaches onModelState, with no sessionId wrapper", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const models: unknown[] = [];
  client.onModelState(state => models.push(state));
  fake.deliverRaw(JSON.stringify({ jsonrpc: "2.0", method: "_skink/model", params: { state: "ready" } }));
  assert.deepEqual(models, [{ state: "ready" }]);
  assert.equal(client.droppedMessageCount, 0);
});

test("a _skink/model push with a state outside the known set is dropped, not dispatched", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const models: unknown[] = [];
  client.onModelState(state => models.push(state));
  fake.deliverRaw(JSON.stringify({ jsonrpc: "2.0", method: "_skink/model", params: { state: "booting" } }));
  assert.equal(models.length, 0);
  assert.equal(client.droppedMessageCount, 1);
});

test("a _skink/model push with a non-integer available is dropped, not dispatched", () => {
  const fake = createFakeTransport();
  const client = new AcpClient(fake.transport);
  const models: unknown[] = [];
  client.onModelState(state => models.push(state));
  fake.deliverRaw(
    JSON.stringify({
      jsonrpc: "2.0",
      method: "_skink/model",
      params: { state: "failed", reason: "memory", required: 8e9, available: 1.5 },
    }),
  );
  assert.equal(models.length, 0);
  assert.equal(client.droppedMessageCount, 1);
});
