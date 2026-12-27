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
  const made = serveResponses({ id: "one", model: "usual" }, async (body, signal, route) => {
    const one = { signal, route, over: false };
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
  const ask = (body = { messages: [{ role: "user", content: "hi" }] }, key = made.gateway.key) => {
    const headers = { Host: "127.0.0.1:4100", Authorization: "Bearer " + key };
    const out = [], answer = { status: 200, out };
    let finish;
    answer.finished = new Promise(resolve => { finish = resolve; });
    handler(
      { method: "POST", hasHeader: name => name in headers, getHeader: name => headers[name],
        bodyInputStream: new TextEncoder().encode(JSON.stringify(body)) },
      { setStatusLine: (_, status) => { answer.status = status; }, processAsync() {}, setHeader() {}, finish, bodyOutputStream: out });
    return answer;
  };
  return { made, sent, ask };
}
const aborted = sent => sent.map(({ signal }) => signal.aborted);
const done = one => {
  one.say({ type: "response.output_text.delta", delta: "An orchid." });
  one.say({ type: "response.completed", response: { output: [] } });
};

test("each turn has its own route, concurrent requests and lifetime", async () => {
  const { made, sent, ask } = service();
  const [a, b] = ["small", "large"].map(model => made.forTurn({ model }));
  const pending = [a, b, a].map(turn => ask(undefined, turn.gateway.key));
  assert.deepEqual(sent.map(one => one.route.model), ["small", "large", "small"]);
  assert.deepEqual(aborted(sent), [false, false, false]);
  a.close();
  assert.deepEqual(aborted(sent), [true, false, true]);
  assert.notEqual(ask(undefined, a.gateway.key).status, 200);
  assert.equal(sent.length, 3);
  made.close();
  await Promise.all(pending.map(one => one.finished));
  assert.deepEqual(aborted(sent), [true, true, true]);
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
