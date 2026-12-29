// The local service between the agent and ChatGPT, with Firefox's own parts
// stood in for. The agent has more than one request open at a time: it asks
// about remembering one message while the next is being answered.

import assert from "node:assert/strict";
import { test } from "node:test";

let handler;
const beats = new Set();
const beat = () => { for (const one of [...beats]) one(); };
class HttpServer {
  identity = { primaryPort: 4100 };
  registerPathHandler(_path, handle) { handler = handle; }
  start() {}
  stop() {}
}
globalThis.ChromeUtils = {
  importESModule: () => ({ HttpServer,
    setTimeout: (...args) => setTimeout(...args), clearTimeout: id => clearTimeout(id),
    setInterval(one) { beats.add(one); return one; }, clearInterval(one) { beats.delete(one); } }),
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
    writeByteArray(bytes) {
      if (this.out.gone) throw new Error("The agent closed it");
      this.out.push(Buffer.from(bytes).toString());
    },
  }) },
};
const { serveResponses } = await import("./services/responses.js");

/** ChatGPT answers each request only when the test says so. */
function service() {
  const sent = [];
  const made = serveResponses({ id: "one", model: "usual" }, async (body, signal, turn) => {
    const one = { signal, turn, over: false };
    const upstream = new ReadableStream({
      start(controller) {
        one.say = event => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
        signal.addEventListener("abort", () => controller.error(signal.reason));
      },
      cancel() { one.over = true; },
    });
    sent.push(one);
    return new Response(upstream);
  });
  return { made, sent, ask: (body, key) => askAt(made, body, key) };
}
/** What the agent sends to the service made last. */
function askAt(made, body = { messages: [{ role: "user", content: "hi" }] }, key = made.gateway.key) {
  const headers = { Host: "127.0.0.1:4100", Authorization: "Bearer " + key };
  const out = [], answer = { status: 200, out };
  let finish;
  answer.finished = new Promise(resolve => { finish = resolve; });
  handler(
    { method: "POST", hasHeader: name => name in headers, getHeader: name => headers[name],
      bodyInputStream: new TextEncoder().encode(JSON.stringify(body)) },
    { setStatusLine: (_, status) => { answer.status = status; }, processAsync() {}, setHeader() {}, finish, bodyOutputStream: out });
  return answer;
}
const aborted = sent => sent.map(({ signal }) => signal.aborted);
const done = one => {
  one.say({ type: "response.output_text.delta", delta: "An orchid." });
  one.say({ type: "response.completed", response: { output: [] } });
};

test("each turn has a key of its own, with its model, which outlives it", async () => {
  const { made, sent, ask } = service();
  const [small, large, again] = ["small", "large", "small"].map(model => made.forTurn({ route: { model } }));
  assert.deepEqual([small.model, small.account, large.model], ["small", "one", "large"]);
  assert.equal(new Set([small.key, large.key, again.key, made.gateway.key]).size, 4);
  assert.equal(made.gateway.account, "one");
  const pending = [small, large, small].map(route => ask(undefined, route.key));
  assert.deepEqual(sent.map(one => one.turn.route.model), ["small", "large", "small"]);
  // Stop closes the agent's side of its own request, and no other's.
  pending[0].out.gone = true;
  beat();
  await pending[0].finished;
  assert.deepEqual(aborted(sent), [true, false, false]);
  made.close();
  await Promise.all(pending.map(one => one.finished));
  assert.deepEqual(aborted(sent), [true, true, true]);
  assert.equal(ask(undefined, small.key).status, 403, "the agent it was for has ended");
});

test("a turn's key keeps its route, and nothing else of the turn", async () => {
  const { made, sent, ask } = service();
  const turn = { route: { model: "small" }, request: "a long page" };
  const { key } = made.forTurn(turn);
  const pending = ask(undefined, key);
  assert.deepEqual(sent[0].turn, { key, route: { model: "small" } });
  done(sent[0]);
  await pending.finished;
});

test("signing out ends every request and each route's key, for good", async () => {
  const { made, sent, ask } = service();
  const old = made.forTurn({ route: { model: "small" } });
  const pending = [ask(undefined, old.key), ask()];
  made.revoke();
  await Promise.all(pending.map(one => one.finished));
  assert.deepEqual(aborted(sent), [true, true]);
  assert.equal(ask(undefined, old.key).status, 403);
  assert.equal(sent.length, 2);
  // The same account can sign in again while the agent runs.
  const next = made.forTurn({ route: { model: "small" } });
  assert.notEqual(next.key, old.key);
  assert.equal(ask(undefined, old.key).status, 403, "what was asked before it still can't");
  const after = ask(undefined, next.key);
  assert.equal(after.status, 200);
  done(sent[2]);
  await after.finished;
});

test("a refusal passes on how long ChatGPT asks to wait, and nothing else of its headers", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-27T12:00:00Z") });
  for (const [header, wait] of [["7", 7], ["Sun, 27 Dec 2026 12:01:30 GMT", 90], ["999999", 86400], [null, undefined], ["0", undefined],
    ["soon", undefined], ["-5", undefined], ["Sun, 27 Dec 2026 11:00:00 GMT", undefined]]) {
    const made = serveResponses({ id: "one", model: "usual" }, async () =>
      new Response("private words", { status: 429, headers: { "x-other": "private", ...(header && { "retry-after": header }) } }));
    const answer = askAt(made);
    await answer.finished;
    const frame = JSON.parse(answer.out.join("").match(/^data: (.*)$/m)[1]);
    assert.deepEqual(frame, { error: "ChatGPT unavailable", status: 429, ...(wait && { retryAfter: wait }) }, String(header));
  }
});

test("only upstream data resets the wait, even past three minutes", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  // Native AbortSignal.timeout runs outside Node's mock clock.
  t.mock.method(AbortSignal, "timeout", ms => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  });
  const { sent, ask } = service();
  const active = ask(), quiet = ask();
  for (let minute = 1; minute <= 4; minute++) {
    t.mock.timers.tick(60000);
    beat();
    assert.equal(sent[0].signal.aborted, false, `active at minute ${minute}`);
    if (minute === 1) sent[1].say({ type: "response.output_text.delta", delta: "once" });
    assert.equal(sent[1].signal.aborted, minute >= 3, `silent at minute ${minute}`);
    sent[0].say({ type: "response.output_text.delta", delta: "more" });
    await new Promise(resolve => setImmediate(resolve));
  }
  done(sent[0]);
  await active.finished;
  assert.match(active.out.join(""), /\[DONE\]/);
  assert.equal(sent[1].signal.aborted, true, "local heartbeats cannot extend silence");
  await quiet.finished;
  assert.match(quiet.out.join(""), /unavailable/);
  t.mock.timers.tick(240000);
  assert.equal(sent[0].signal.aborted, false, "finished timer cleared");
});

test("silence expires exactly two minutes from start or the last data", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { sent, ask } = service();
  const quiet = ask(), stalled = ask();
  t.mock.timers.tick(30000);
  sent[1].say({ type: "response.output_text.delta", delta: "once" });
  await new Promise(resolve => setImmediate(resolve));
  for (const [index, answer] of [quiet, stalled].entries()) {
    t.mock.timers.tick(index === 0 ? 89999 : 29999);
    beat();
    assert.equal(sent[index].signal.aborted, false);
    t.mock.timers.tick(1);
    assert.equal(sent[index].signal.aborted, true);
    await answer.finished;
    assert.match(answer.out.join(""), /unavailable/);
  }
  assert.equal(beats.size, 0);
});

test("a second request leaves the answer before it alone", async () => {
  const { sent, ask } = service();
  const answer = ask(), judging = ask();
  assert.deepEqual(aborted(sent), [false, false]);
  for (const [one, reply] of [[sent[1], judging], [sent[0], answer]]) {
    done(one);
    await reply.finished;
    assert.match(reply.out.join(""), /An orchid\..*\[DONE\]/s);
    assert.doesNotMatch(reply.out.join(""), /unavailable/);
  }
});

test("Stop, which closes the agent's side of one, ends only that one", async () => {
  const { sent, ask } = service();
  const answer = ask(), judging = ask();
  answer.out.gone = true;
  sent[0].say({ type: "response.output_text.delta", delta: "An" });
  await answer.finished;
  assert.deepEqual([sent[0].over, sent[1].over, ...aborted(sent)], [true, false, false, false]);
  done(sent[1]);
  await judging.finished;
  assert.match(judging.out.join(""), /\[DONE\]/);
});

test("Stop ends it too while ChatGPT hasn't said anything", async () => {
  const { sent, ask } = service();
  const answer = ask(), judging = ask();
  beat();
  assert.deepEqual(aborted(sent), [false, false]);
  answer.out.gone = true;
  beat();
  assert.deepEqual(aborted(sent), [true, false]);
  await answer.finished;
  done(sent[1]);
  await judging.finished;
  // What was written meanwhile is nothing to the agent, which reads "data:".
  assert.match(judging.out.join(""), /^(:\n\n)+data: .*\[DONE\]/s);
  assert.equal(beats.size, 0, "an ended request is still watched");
});

test("a request that can't be read isn't kept", () => {
  const { sent, ask } = service();
  assert.throws(() => ask({}));
  assert.deepEqual([sent.length, beats.size], [0, 0]);
});

for (const how of ["cancel", "close"])
  test(`${how}() ends every request, and no finished one`, async () => {
    const { made, sent, ask } = service();
    const before = ask();
    done(sent[0]);
    await before.finished;
    const open = [ask(), ask(), ask()];
    made[how]();
    assert.deepEqual(aborted(sent), [false, true, true, true]);
    await Promise.all(open.map(({ finished }) => finished));
    // close() is for good: signed out, another account, or the agent stopped.
    const after = ask();
    assert.equal(after.status, how === "close" ? 403 : 200);
    assert.equal(sent.length, how === "close" ? 4 : 5);
    if (how === "cancel") {
      made.close();
      await after.finished;
    }
  });
