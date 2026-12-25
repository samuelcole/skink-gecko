// The local service between the agent and ChatGPT, with Firefox's own parts
// stood in for: what one turn asks must not touch another's.

import assert from "node:assert/strict";
import { test } from "node:test";

let handler;
class HttpServer {
  identity = { primaryPort: 4100 };
  registerPathHandler(_path, handle) { handler = handle; }
  start() {}
  stop() {}
}
globalThis.ChromeUtils = {
  importESModule: () => ({ HttpServer, setTimeout, clearTimeout }),
  base64URLEncode: bytes => Buffer.from(bytes).toString("base64url"),
};
globalThis.Ci = {};
globalThis.Cc = {
  "@mozilla.org/binaryinputstream;1": { createInstance: () => ({
    setInputStream(stream) { this.bytes = stream; },
    available() { return this.bytes.length; },
    readByteArray() { return [...this.bytes]; },
  }) },
  "@mozilla.org/binaryoutputstream;1": { createInstance: () => ({
    setOutputStream(stream) { this.out = stream; },
    writeByteArray(bytes) { this.out.push(Buffer.from(bytes).toString()); },
  }) },
};
const { serveResponses } = await import("./services/responses.js");

function service() {
  const sent = [];
  const made = serveResponses({ id: "one", model: "usual" }, (body, signal, route) =>
    new Promise((_, reject) => {
      sent.push({ model: body.model, signal, route });
      signal.addEventListener("abort", () => reject(signal.reason));
    }));
  const ask = key => {
    const headers = { Host: "127.0.0.1:4100", Authorization: "Bearer " + key };
    const answer = { status: 200, out: [] };
    handler({ method: "POST", hasHeader: name => name in headers, getHeader: name => headers[name],
      bodyInputStream: new TextEncoder().encode(JSON.stringify({ messages: [{ role: "user", content: "hi" }] })) },
    { setStatusLine: (_, status) => { answer.status = status; }, processAsync() {}, setHeader() {}, finish() {}, bodyOutputStream: answer.out });
    return answer;
  };
  return { made, sent, ask };
}

test("two turns on one account ask at once, each for its own model", () => {
  const { made, sent, ask } = service();
  const [small, large] = ["small", "large"].map(model => made.forTurn({ model }));
  assert.notEqual(small.gateway.key, large.gateway.key);
  assert.equal(small.gateway.api, made.gateway.api, "the agent knows a conversation's provider by this");
  ask(small.gateway.key);
  ask(large.gateway.key);
  assert.deepEqual(sent.map(({ route }) => route.model), ["small", "large"]);
  assert.deepEqual(sent.map(({ signal }) => signal.aborted), [false, false]);
});

test("a turn's words can be judged while it answers", () => {
  const { made, sent, ask } = service();
  const turn = made.forTurn({ model: "a" });
  ask(turn.gateway.key);
  ask(turn.gateway.key);
  assert.deepEqual(sent.map(({ signal }) => signal.aborted), [false, false]);
  turn.close();
  assert.deepEqual(sent.map(({ signal }) => signal.aborted), [true, true]);
});

test("a turn that's over ends only its own, and its key with it", () => {
  const { made, sent, ask } = service();
  const [one, two] = [made.forTurn({ model: "a" }), made.forTurn({ model: "b" })];
  ask(one.gateway.key);
  ask(two.gateway.key);
  one.close();
  assert.deepEqual(sent.map(({ signal }) => signal.aborted), [true, false]);
  assert.equal(ask(one.gateway.key).status, 403);
  assert.equal(ask("made-up").status, 403);
  assert.equal(sent.length, 2);
  made.close();
  assert.equal(sent[1].signal.aborted, true);
  assert.equal(ask(two.gateway.key).status, 403);
});

test("with the agent's own key a new request ends the one before", () => {
  const { made, sent, ask } = service();
  ask(made.gateway.key);
  ask(made.gateway.key);
  assert.deepEqual(sent.map(({ signal, route }) => [signal.aborted, route]), [[true, null], [false, null]]);
});
