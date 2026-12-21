/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { createInProcessTransport, type InProcessHost } from "./inProcessTransport.ts";
import { SkinkWireClient, SkinkWireError } from "./client.ts";

function createFakeHost() {
  const calls: Array<{ action: string; args: unknown[] }> = [];
  const pending: Array<{ resolve: (value: unknown) => void; reject: (error: unknown) => void }> = [];
  let deliver: ((message: unknown) => void) | null = null;
  const host: InProcessHost = {
    request(action, args) {
      calls.push({ action, args });
      return new Promise((resolve, reject) => {
        pending.push({ resolve, reject });
      });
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
    resolveNext(value: unknown) {
      pending.shift()!.resolve(value);
    },
    rejectNext(error: unknown) {
      pending.shift()!.reject(error);
    },
    push(message: unknown) {
      deliver?.(message);
    },
    subscribed() {
      return deliver !== null;
    },
  };
}

test("dispatchRequest calls the host and a resolved result reaches onResponse as {id, result}", async () => {
  const fake = createFakeHost();
  const transport = createInProcessTransport(fake.host);
  const seen: string[] = [];
  transport.onResponse(detail => seen.push(detail));
  transport.dispatchRequest(JSON.stringify({ id: 1, action: "config", args: [] }));
  assert.deepEqual(fake.calls, [{ action: "config", args: [] }]);
  fake.resolveNext({ GOOSE_VERSION: "1" });
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(JSON.parse(seen[0]), { id: 1, result: { GOOSE_VERSION: "1" } });
});

test("a rejected host request reaches onResponse as {id, error} with the Error's message", async () => {
  const fake = createFakeHost();
  const transport = createInProcessTransport(fake.host);
  const seen: string[] = [];
  transport.onResponse(detail => seen.push(detail));
  transport.dispatchRequest(JSON.stringify({ id: 2, action: "x", args: [] }));
  fake.rejectNext(new Error('"x" is not available in the new UI yet'));
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(JSON.parse(seen[0]), { id: 2, error: '"x" is not available in the new UI yet' });
});

test("a rejection that isn't an Error is still stringified into {id, error}", async () => {
  const fake = createFakeHost();
  const transport = createInProcessTransport(fake.host);
  const seen: string[] = [];
  transport.onResponse(detail => seen.push(detail));
  transport.dispatchRequest(JSON.stringify({ id: 3, action: "x", args: [] }));
  fake.rejectNext("plain string failure");
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(JSON.parse(seen[0]), { id: 3, error: "plain string failure" });
});

test("a malformed detail is dropped without calling the host", () => {
  const fake = createFakeHost();
  const transport = createInProcessTransport(fake.host);
  transport.dispatchRequest("{not json");
  transport.dispatchRequest("null");
  transport.dispatchRequest(JSON.stringify({ action: "config", args: [] })); // no id
  transport.dispatchRequest(JSON.stringify({ id: 1, action: "config" })); // no args
  assert.deepEqual(fake.calls, []);
});

test("a message the host pushes on its own reaches onResponse verbatim, JSON round-tripped", () => {
  const fake = createFakeHost();
  const transport = createInProcessTransport(fake.host);
  assert.ok(fake.subscribed(), "createInProcessTransport must subscribe to the host's own pushes");
  const seen: string[] = [];
  transport.onResponse(detail => seen.push(detail));
  fake.push({ pane: "pane.event", args: [{ sessionId: "s1", type: "closed" }] });
  assert.deepEqual(JSON.parse(seen[0]), { pane: "pane.event", args: [{ sessionId: "s1", type: "closed" }] });
});

test("multiple onResponse subscribers each get delivered, and unsubscribing one leaves the other", () => {
  const fake = createFakeHost();
  const transport = createInProcessTransport(fake.host);
  const a: string[] = [];
  const b: string[] = [];
  const offA = transport.onResponse(detail => a.push(detail));
  transport.onResponse(detail => b.push(detail));
  fake.push({ pane: "incomingLink", args: "https://example.com/" });
  assert.equal(a.length, 1);
  assert.equal(b.length, 1);
  offA();
  fake.push({ pane: "incomingLink", args: "https://example.com/two" });
  assert.equal(a.length, 1, "unsubscribed handler must not be called again");
  assert.equal(b.length, 2);
});

test("wired into a real SkinkWireClient, a request resolves and a pushed event is still delivered", async () => {
  const fake = createFakeHost();
  const client = new SkinkWireClient(createInProcessTransport(fake.host));
  const call = client.settings.config();
  assert.deepEqual(fake.calls, [{ action: "config", args: [] }]);
  fake.resolveNext({ GOOSE_VERSION: "1", GOOSE_WORKING_DIR: "/wd", isNemotron: false, localMemory: false, liveTools: [] });
  assert.deepEqual(await call, {
    GOOSE_VERSION: "1", GOOSE_WORKING_DIR: "/wd", isNemotron: false, localMemory: false, liveTools: [],
  });

  const seen: unknown[] = [];
  client.panes.onEvent(event => seen.push(event));
  fake.push({ pane: "pane.event", args: [{ sessionId: "s1", type: "closed" }] });
  assert.deepEqual(seen, [{ sessionId: "s1", type: "closed" }]);

  const rejected = client.request("not.available");
  fake.rejectNext(new Error('"not.available" is not available in the new UI yet'));
  await assert.rejects(rejected, (error: unknown) => {
    assert.ok(error instanceof SkinkWireError);
    assert.equal((error as Error).message, '"not.available" is not available in the new UI yet');
    return true;
  });
});

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

test("a throwing response handler doesn't stop delivery to the others", async () => {
  const fake = createFakeHost();
  const transport = createInProcessTransport(fake.host);
  const reported: unknown[] = [];
  const saved = (globalThis as { reportError?: unknown }).reportError;
  (globalThis as { reportError?: unknown }).reportError = (error: unknown) => reported.push(error);
  try {
    const seen: string[] = [];
    transport.onResponse(() => {
      throw new Error("boom");
    });
    transport.onResponse(detail => seen.push(detail));
    transport.dispatchRequest(JSON.stringify({ id: 1, action: "config", args: [] }));
    fake.resolveNext("ok");
    await settle();
    assert.equal(seen.length, 1);
    assert.equal(reported.length, 1);
  } finally {
    (globalThis as { reportError?: unknown }).reportError = saved;
  }
});

test("a result that can't be serialized settles the request as an error", async () => {
  const fake = createFakeHost();
  const transport = createInProcessTransport(fake.host);
  const seen: string[] = [];
  transport.onResponse(detail => seen.push(detail));
  transport.dispatchRequest(JSON.stringify({ id: 4, action: "config", args: [] }));
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  fake.resolveNext(cyclic);
  await settle();
  assert.equal(seen.length, 1);
  const response = JSON.parse(seen[0]);
  assert.equal(response.id, 4);
  assert.equal(typeof response.error, "string");
});

test("an Error from another realm keeps its bare message", async () => {
  const fake = createFakeHost();
  const transport = createInProcessTransport(fake.host);
  const seen: string[] = [];
  transport.onResponse(detail => seen.push(detail));
  transport.dispatchRequest(JSON.stringify({ id: 5, action: "x", args: [] }));
  fake.rejectNext(runInNewContext('new Error("not here")'));
  await settle();
  assert.deepEqual(JSON.parse(seen[0]), { id: 5, error: "not here" });
});
