import assert from "node:assert/strict";
import { test } from "node:test";
import { makeDoor, readRequest, toSign } from "../src/browser/actors/SkinkDoor.sys.mjs";

const origin = "https://site.example", host = "computer.example:8443";
const b64 = bytes => Buffer.from(bytes).toString("base64url");

function setUp(phones = []) {
  const it = { time: 1000, saved: [], said: [], closed: 0 };
  it.door = makeDoor({ crypto, origin, host, phones, now: () => it.time, save: async all => { it.saved.push(all); },
    enter: (phone, deliver, over) => {
      Object.assign(it, { phone, deliver, over });
      return { send: line => it.said.push(line), close: () => it.closed++ };
    } });
  it.ask = (path, body, more = {}) => it.door.handle({ method: "POST", path, body: JSON.stringify(body), ...more,
    headers: { origin, host, "content-type": "application/json", ...more.headers } });
  return it;
}
async function makePhone() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  return { pair, key: b64(await crypto.subtle.exportKey("raw", pair.publicKey)) };
}
const sign = async (phone, what) => b64(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, phone.pair.privateKey, toSign(what)));
async function join(it, name = "A phone") {
  const phone = await makePhone();
  const { status, body } = await it.ask("/pair", { code: it.door.newCode().code, key: phone.key, name });
  assert.equal(status, 200);
  return Object.assign(phone, { id: body.phone });
}
async function enter(it, phone, more = {}) {
  const { nonce } = (await it.ask("/nonce", {})).body;
  const what = { origin, host, phone: phone.id, nonce, ...more };
  return it.ask("/open", { phone: phone.id, nonce, signature: await sign(phone, what) });
}
const bearer = token => ({ headers: { authorization: "Bearer " + token } });
const no = answer => assert.deepEqual([answer.status, answer.body], [403, { error: "refused" }]);

test("a paired phone gets in, and what's said passes both ways", async () => {
  const it = setUp();
  const phone = await join(it, "Kitchen\n\u202ephone");
  assert.deepEqual(it.saved.at(-1), [{ id: phone.id, key: phone.key, since: 1000, name: "Kitchen phone" }]);
  const { status, body: { token } } = await enter(it, phone);
  assert.equal(status, 200);
  assert.equal(it.phone.id, phone.id);
  it.deliver("early");
  const got = [];
  const { stream } = await it.ask("/lines", undefined, { method: "GET", body: "", ...bearer(token) });
  let ended = 0;
  stream(line => got.push(line), () => ended++);
  it.deliver("late");
  assert.deepEqual(got, ["early", "late"]);
  assert.equal((await it.ask("/say", { a: "x\ny" }, bearer(token))).status, 202);
  assert.deepEqual(it.said, ['{"a":"x\\ny"}'], "always one line");
  no(await it.ask("/lines", undefined, { method: "GET", body: "", ...bearer(token) }));
  it.over();
  assert.equal(ended, 1);
  no(await it.ask("/say", {}, bearer(token)));
});

test("only the one site, by the computer's own name", async () => {
  const it = setUp();
  for (const headers of [{ origin: "https://other.example" }, { origin: "null" }, { origin: undefined }, { origin: origin + ".evil.example" },
    { host: "127.0.0.1:9" }, { host: undefined }]) {
    for (const method of ["POST", "OPTIONS"]) {
      const answer = await it.ask("/nonce", {}, { method, headers });
      no(answer);
      assert.equal(answer.headers["Access-Control-Allow-Origin"], undefined);
    }
  }
  assert.equal((await it.ask("/anything", {}, { method: "OPTIONS" })).status, 204);
});

test("a code lets in one phone, for five minutes, after five tries at most", async () => {
  const it = setUp(), { key } = await makePhone();
  const ask = code => it.ask("/pair", { code, key, name: "x" });
  no(await ask(""));
  let { code } = it.door.newCode();
  assert.match(code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  const both = await Promise.all([ask(code), ask(code.toLowerCase().replace("-", " "))]);
  assert.deepEqual(both.map(one => one.status), [200, 403]);
  no(await ask(code));
  ({ code } = it.door.newCode());
  for (let i = 0; i < 4; i++) no(await ask("AAAA-AAA"));
  assert.equal((await ask(code)).status, 200);
  ({ code } = it.door.newCode());
  for (let i = 0; i < 5; i++) no(await ask("AAAA-AAA"));
  no(await ask(code));
  ({ code } = it.door.newCode());
  it.time += 5 * 60 * 1000;
  no(await ask(code));
  ({ code } = it.door.newCode());
  for (const odd of ["", "x", 7, null, b64(new Uint8Array(65))]) no(await it.ask("/pair", { code, key: odd, name: "x" }));
  assert.equal(it.door.phones().length, 1, "the same key twice, and none of the odd ones");
});

test("only the right key opens it, once for each number", async () => {
  const it = setUp(), phone = await join(it), other = await join(it), stranger = await makePhone();
  no(await enter(it, { ...stranger, id: phone.id }));
  no(await enter(it, { ...other, id: phone.id }));
  no(await enter(it, { ...phone, id: "nobody" }));
  for (const wrong of [{ origin: "https://other.example" }, { host: "else.example" }, { phone: other.id }, { nonce: "x" }])
    no(await enter(it, phone, wrong));
  const { nonce } = (await it.ask("/nonce", {})).body;
  const said = { phone: phone.id, nonce, signature: await sign(phone, { origin, host, phone: phone.id, nonce }) };
  assert.equal((await it.ask("/open", said)).status, 200);
  no(await it.ask("/open", said));
  const late = (await it.ask("/nonce", {})).body.nonce;
  it.time += 60 * 1000;
  no(await it.ask("/open", { ...said, nonce: late, signature: await sign(phone, { origin, host, phone: phone.id, nonce: late }) }));
  for (const odd of [{}, { phone: phone.id }, { phone: 1, nonce: [], signature: {} }]) no(await it.ask("/open", odd));
});

test("a removed phone is out at once, even before that's saved", async () => {
  const it = setUp(), phone = await join(it);
  const { token } = (await enter(it, phone)).body;
  assert.equal(it.door.phones()[0].here, true);
  const removed = it.door.remove(phone.id);
  no(await it.ask("/say", {}, bearer(token)));
  no(await enter(it, phone));
  await removed;
  assert.equal(it.closed, 1);
  assert.deepEqual(it.saved.at(-1), []);
});

test("a visit ends when nobody uses it, and a new one ends the last", async () => {
  const it = setUp(), phone = await join(it);
  const first = (await enter(it, phone)).body.token, second = (await enter(it, phone)).body.token;
  no(await it.ask("/say", {}, bearer(first)));
  it.time += 14 * 60 * 1000;
  assert.equal((await it.ask("/say", {}, bearer(second))).status, 202);
  it.time += 14 * 60 * 1000;
  assert.equal((await it.ask("/say", {}, bearer(second))).status, 202);
  it.time += 15 * 60 * 1000;
  no(await it.ask("/say", {}, bearer(second)));
});

test("nothing else gets an answer that says anything", async () => {
  const it = setUp(), phone = await join(it);
  const { token } = (await enter(it, phone)).body;
  for (const [path, more] of [["/", {}], ["/say", {}], ["/say", bearer("x")], ["/lines", { method: "GET" }], ["/say", { ...bearer(token), method: "PUT" }],
    ["/say", { ...bearer(token), body: "nonsense" }], ["/say", { ...bearer(token), body: "[]" }], ["/say", { ...bearer(token), body: "null" }],
    ["/say", { ...bearer(token), body: JSON.stringify("x".repeat(70000)) }],
    ["/say", { headers: { ...bearer(token).headers, "content-type": "text/plain" } }]]) no(await it.ask(path, {}, more));
  assert.deepEqual(it.said, []);
});

test("a visit is over when its connection breaks", async () => {
  const it = setUp(), phone = await join(it);
  const { token } = (await enter(it, phone)).body;
  const { stream } = await it.ask("/lines", undefined, { method: "GET", body: "", ...bearer(token) });
  const gone = stream(() => {}, () => {});
  assert.equal(it.door.phones()[0].here, true);
  gone();
  assert.deepEqual([it.closed, it.door.phones()[0].here], [1, false]);
  no(await it.ask("/say", {}, bearer(token)));
  assert.equal((await enter(it, phone)).status, 200);
});

test("someone could come in only by a code that counts, or as a paired phone", async () => {
  const it = setUp();
  assert.equal(it.door.needed(), false);
  it.door.newCode();
  assert.deepEqual([it.door.needed(), it.door.codeOn()], [true, true]);
  it.time += 5 * 60 * 1000;
  assert.deepEqual([it.door.needed(), it.door.codeOn()], [false, false]);
  const phone = await join(it);
  assert.deepEqual([it.door.needed(), it.door.codeOn()], [true, false]);
  await it.door.remove(phone.id);
  assert.equal(it.door.needed(), false);
});

test("nothing from the public internet, by Tailscale's own mark", async () => {
  const it = setUp(), phone = await join(it);
  const { token } = (await enter(it, phone)).body;
  const headers = { "tailscale-funnel-request": "?1", ...bearer(token).headers };
  for (const path of ["/nonce", "/pair", "/open", "/say"]) no(await it.ask(path, {}, { headers }));
  assert.deepEqual(it.said, []);
});

test("a request is read whole, or refused, and never slowly", () => {
  const head = "POST /say HTTP/1.1\r\nHost: a\r\nX:  two words \t \r\nContent-Length: 2\r\n\r\n";
  assert.equal(readRequest(head.slice(0, -1)), null);
  assert.equal(readRequest(head + "{"), null);
  assert.deepEqual({ ...readRequest(head + "{}"), headers: { ...readRequest(head + "{}").headers } },
    { method: "POST", path: "/say", headers: { host: "a", x: "two words", "content-length": "2" }, body: "{}" });
  const start = performance.now();
  for (let i = 0; i < 20; i++) assert.throws(() => readRequest("GET / HTTP/1.1\r\nX: a" + " ".repeat(15000) + "\x7f\r\n\r\n"));
  assert.ok(performance.now() - start < 200, "one line of spaces holds everything up");
});

test("a phone paired again with its key is one phone, and Remove takes it out", async () => {
  const it = setUp(), phone = await join(it);
  const again = await it.ask("/pair", { code: it.door.newCode().code, key: phone.key, name: "Again" });
  assert.deepEqual(it.door.phones().map(one => one.id), [again.body.phone]);
  no(await enter(it, phone));
  await it.door.remove(again.body.phone);
  no(await enter(it, { ...phone, id: again.body.phone }));
});

test("a phone removed while it comes in stays out", async () => {
  const it = setUp(), phone = await join(it);
  const { nonce } = (await it.ask("/nonce", {})).body;
  const signature = await sign(phone, { origin, host, phone: phone.id, nonce });
  const coming = it.ask("/open", { phone: phone.id, nonce, signature });
  await it.door.remove(phone.id);
  no(await coming);
});

test("what waits for a phone that doesn't listen has a limit in bytes", async () => {
  const it = setUp(), phone = await join(it);
  await enter(it, phone);
  for (let i = 0; i < 20 && !it.closed; i++) it.deliver("x".repeat(1024 * 1024));
  assert.equal(it.closed, 1);
});

test("a visit the agent can't take leaves nothing behind", async () => {
  const it = setUp(), phone = await join(it);
  const door = makeDoor({ crypto, origin, host, phones: it.saved.at(-1), save: async () => {}, enter: () => { throw new Error("gone"); } });
  no(await enter({ ...it, door, ask: (path, body) => door.handle({ method: "POST", path, body: JSON.stringify(body), headers: { origin, host, "content-type": "application/json" } }) }, phone));
  assert.equal(door.phones()[0].here, false);
});
