import assert from "node:assert/strict";
import { test } from "node:test";
import { computerSigns, makeChannel, makeDoor, makeWriters, phoneSigns, readRequest } from "../src/browser/actors/SkinkDoor.sys.mjs";

const origin = "https://site.example", host = "computer.example:8443";
const b64 = bytes => Buffer.from(bytes).toString("base64url");

const ECDSA = { name: "ECDSA", namedCurve: "P-256" }, ECDH = { name: "ECDH", namedCurve: "P-256" }, SHA = { name: "ECDSA", hash: "SHA-256" };
const raw = async key => b64(await crypto.subtle.exportKey("raw", key));
const own = await crypto.subtle.generateKey(ECDSA, false, ["sign", "verify"]);
const computer = { key: await raw(own.publicKey), sign: own.privateKey };

function setUp(phones = [], more = {}) {
  const it = { time: 1000, saved: [], said: [], closed: 0 };
  it.door = makeDoor({ crypto, origin, host, computer, phones, now: () => it.time, save: async all => { it.saved.push(all); },
    enter: (phone, deliver, over) => {
      Object.assign(it, { phone, deliver, over });
      return { send: line => it.said.push(line), close: () => it.closed++ };
    }, ...more });
  it.asked = [];
  it.ask = (path, body, more = {}) => it.asked.push(path) && it.door.handle({ method: "POST", path, body: JSON.stringify(body), ...more,
    headers: { origin, host, "content-type": "application/json", ...more.headers } });
  return it;
}
async function makePhone() {
  const pair = await crypto.subtle.generateKey(ECDSA, false, ["sign", "verify"]);
  return { pair, key: await raw(pair.publicKey) };
}
// What the phone's page does, up to where it knows who it talks to.
async function meet(it, more) {
  const pair = await crypto.subtle.generateKey(ECDH, false, ["deriveBits"]), theirs = await raw(pair.publicKey);
  const { status, body } = await it.ask("/hello", { key: theirs }, more);
  assert.equal(status, 200);
  const { nonce, key: mine } = body, met = { nonce, mine, theirs, hello: body };
  const theirKey = await crypto.subtle.importKey("raw", Buffer.from(body.computer, "base64url"), ECDSA, false, ["verify"]);
  assert.equal(await crypto.subtle.verify(SHA, theirKey, Buffer.from(body.signature, "base64url"), computerSigns({ origin, host, theirs, mine, nonce })), true);
  met.channel = await makeChannel({ crypto, key: pair.privateKey, other: Buffer.from(mine, "base64url"), nonce: Buffer.from(nonce, "base64url"), side: "phone" });
  return met;
}
// Asks in a box, and opens the one that comes back.
async function boxed(it, path, met, said) {
  const answer = await it.ask(path, { nonce: met.nonce, box: await met.channel.seal(JSON.stringify(said)) });
  if (answer.body.box === undefined) return answer;
  const body = JSON.parse(await met.channel.open(answer.body.box));
  if (answer.status === 200) return { ...met, status: 200, body };
  assert.deepEqual([body, Object.keys(answer.body).sort()], [{}, ["box", "error"]], "every sealed no is the same");
  return { status: answer.status, body: { error: answer.body.error } };
}
const pairing = async (it, said) => boxed(it, "/pair", await meet(it), said);
async function join(it, name = "A phone") {
  const phone = await makePhone();
  const { status, body } = await pairing(it, { code: it.door.newCode().code, key: phone.key, name });
  assert.equal(status, 200);
  return Object.assign(phone, { id: body.phone });
}
const sign = async (phone, what) => b64(await crypto.subtle.sign(SHA, phone.pair.privateKey, phoneSigns(what)));
const proof = async (phone, { nonce, mine, theirs }, more = {}) =>
  ({ phone: phone.id, signature: await sign(phone, { origin, host, phone: phone.id, nonce, mine, theirs, ...more }) });
async function enter(it, phone, more) {
  const met = await meet(it);
  return boxed(it, "/open", met, await proof(phone, met, more));
}
const say = async (it, visit, said) => it.ask("/say", { box: await visit.channel.seal(JSON.stringify(said)) }, bearer(visit.body.token));
// Listens as the page does. What was said is in `got`, in order.
async function listen(it, visit) {
  const { stream } = await it.ask("/lines", undefined, { method: "GET", body: "", ...bearer(visit.body.token) });
  const heard = { got: [], ended: 0, boxes: [] };
  let last = Promise.resolve();
  heard.gone = stream(box => { heard.boxes.push(box); last = last.then(async () => heard.got.push(await visit.channel.open(box))); }, () => heard.ended++);
  heard.settled = async () => { for (let i = 0; i < 20; i++) await new Promise(ok => setTimeout(ok, 1)); await last; };
  return heard;
}
const bearer = token => ({ headers: { authorization: "Bearer " + token } });
const no = answer => assert.deepEqual([answer.status, answer.body], [403, { error: "refused" }]);


test("a paired phone gets in, and what's said passes both ways", async () => {
  const it = setUp();
  const phone = await join(it, "Kitchen\n\u202ephone");
  assert.deepEqual(it.saved.at(-1), [{ id: phone.id, key: phone.key, since: 1000, name: "Kitchen phone" }]);
  const visit = await enter(it, phone);
  assert.equal(visit.status, 200);
  assert.equal(it.phone.id, phone.id);
  it.deliver("early");
  const heard = await listen(it, visit);
  it.deliver("late");
  it.deliver("later");
  await heard.settled();
  assert.deepEqual(heard.got, ["{}", "early", "late", "later"], "first that it's still this computer");
  assert.equal((await say(it, visit, { a: "x\ny" })).status, 202);
  assert.deepEqual(it.said, ['{"a":"x\\ny"}'], "always one line");
  no(await it.ask("/lines", undefined, { method: "GET", body: "", ...bearer(visit.body.token) }));
  it.over();
  assert.equal(heard.ended, 1);
  no(await say(it, visit, {}));
});

test("nothing that passes can be read, changed or said again by anyone in between", async () => {
  const it = setUp(), phone = await join(it), visit = await enter(it, phone), heard = await listen(it, visit);
  const seen = [];
  const listenIn = async (path, body, more) => { seen.push(JSON.stringify(body)); return it.ask(path, body, more); };
  const box = await visit.channel.seal(JSON.stringify({ method: "session/prompt", params: "Water the fern" }));
  assert.equal((await listenIn("/say", { box }, bearer(visit.body.token))).status, 202);
  no(await it.ask("/say", { box }, bearer(visit.body.token))); // again
  it.deliver("The fern is dry");
  await heard.settled();
  assert.ok(![...seen, ...heard.boxes].some(one => /fern|prompt/.test(one) || /fern|prompt/.test(Buffer.from(one, "base64url").toString("latin1"))));
  // One who has the token, but not the keys.
  const stranger = await meet(it);
  no(await it.ask("/say", { box: await stranger.channel.seal("{}") }, bearer(visit.body.token)));
  const bent = Buffer.from(await visit.channel.seal("{}"), "base64url");
  bent[0] ^= 1;
  no(await it.ask("/say", { box: b64(bent) }, bearer(visit.body.token)));
  assert.equal(it.said.length, 1);
  for (const body of [{}, { box: 7 }, { box: "" }, { box: "a" }, { method: "session/list" }]) no(await it.ask("/say", body, bearer(visit.body.token)));
});

test("a phone can tell that it's this computer, and for this one time", async () => {
  const it = setUp(), met = await meet(it), again = await meet(it);
  assert.equal(met.hello.computer, computer.key);
  assert.deepEqual(Object.keys(met.hello).sort(), ["computer", "key", "nonce", "signature"], "it says nothing else");
  assert.notEqual(met.mine, again.mine);
  const { signature, computer: key } = met.hello, known = await crypto.subtle.importKey("raw", Buffer.from(key, "base64url"), ECDSA, false, ["verify"]);
  const right = what => crypto.subtle.verify(SHA, known, Buffer.from(signature, "base64url"), computerSigns({ origin, host, theirs: met.theirs, mine: met.mine, nonce: met.nonce, ...what }));
  assert.equal(await right({}), true);
  for (const other of [{ theirs: again.theirs }, { mine: again.mine }, { nonce: again.nonce }, { host: "else.example" }, { origin: "https://other.example" }])
    assert.equal(await right(other), false);
  for (const odd of [undefined, 7, "x", b64(new Uint8Array(65))]) no(await it.ask("/hello", { key: odd }));
});

test("only the one site, by the computer's own name", async () => {
  const it = setUp();
  for (const headers of [{ origin: "https://other.example" }, { origin: "null" }, { origin: undefined }, { origin: origin + ".evil.example" },
    { host: "127.0.0.1:9" }, { host: undefined }]) {
    for (const method of ["POST", "OPTIONS"]) {
      const answer = await it.ask("/hello", {}, { method, headers });
      no(answer);
      assert.equal(answer.headers["Access-Control-Allow-Origin"], undefined);
    }
  }
  assert.equal((await it.ask("/anything", {}, { method: "OPTIONS" })).status, 204);
});

test("a code lets in one phone, for five minutes, after five tries at most", async () => {
  const it = setUp(), { key } = await makePhone();
  const ask = code => pairing(it, { code, key, name: "x" });
  no(await ask(""));
  let { code } = it.door.newCode();
  assert.match(code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  const both = await Promise.all([ask(code), ask(code.toLowerCase().replace("-", " "))]);
  assert.deepEqual(both.map(one => one.status).sort(), [200, 403]);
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
  for (const odd of ["", "x", 7, null, b64(new Uint8Array(65))]) no(await pairing(it, { code, key: odd, name: "x" }));
  assert.equal(it.door.phones().length, 1, "the same key twice, and none of the odd ones");
});

test("only the right key opens it, once for each number", async () => {
  const it = setUp(), phone = await join(it), other = await join(it), stranger = await makePhone();
  no(await enter(it, { ...stranger, id: phone.id }));
  no(await enter(it, { ...other, id: phone.id }));
  no(await enter(it, { ...phone, id: "nobody" }));
  for (const wrong of [{ origin: "https://other.example" }, { host: "else.example" }, { phone: other.id }, { nonce: "x" }, { mine: phone.key }, { theirs: phone.key }])
    no(await enter(it, phone, wrong));
  const met = await meet(it), said = { nonce: met.nonce, box: await met.channel.seal(JSON.stringify(await proof(phone, met))) };
  assert.equal((await it.ask("/open", said)).status, 200);
  no(await it.ask("/open", said));
  const late = await meet(it);
  it.time += 60 * 1000;
  no(await boxed(it, "/open", late, await proof(phone, late)));
  for (const odd of [{}, { phone: phone.id }, { phone: 1, signature: {} }, [], null, 7]) no(await boxed(it, "/open", await meet(it), odd));
  for (const odd of [{}, { nonce: [] }, { nonce: (await meet(it)).nonce, box: "x" }, await proof(phone, await meet(it))]) no(await it.ask("/open", odd));
});

test("a removed phone is out at once, even before that's saved", async () => {
  const it = setUp(), phone = await join(it), visit = await enter(it, phone), heard = await listen(it, visit);
  assert.equal(it.door.phones()[0].here, true);
  const yes = say(it, visit, { result: "allow" }), removed = it.door.remove(phone.id); // sent just before
  no(await yes);
  no(await say(it, visit, {}));
  no(await enter(it, phone));
  await removed;
  it.deliver("more");
  await heard.settled();
  assert.deepEqual([it.closed, heard.ended, it.said, heard.got], [1, 1, [], []]);
  assert.deepEqual(it.saved.at(-1), []);
});

test("a visit ends when the person does nothing, whatever the page asks by itself", async () => {
  const it = setUp(), phone = await join(it);
  const first = await enter(it, phone), visit = await enter(it, phone), heard = await listen(it, visit);
  no(await say(it, first, {})); // a new one ends the last
  it.time += 14 * 60 * 1000;
  assert.equal((await say(it, visit, { method: "session/prompt" })).status, 202);
  for (let i = 0; i < 14; i++) {
    it.time += 60 * 1000;
    assert.equal((await say(it, visit, { method: "skink/items" })).status, 202);
  }
  assert.equal(heard.ended, 0);
  it.time += 60 * 1000;
  no(await say(it, visit, { method: "skink/items" }));
  await heard.settled();
  assert.deepEqual([heard.got.at(-1), heard.ended], ['{"over":"quiet"}', 1], "it's told why");
});

test("only the devices of the one person, where that's asked for", async () => {
  const it = setUp([], { login: "me@example.com" }), key = b64((await crypto.getRandomValues(new Uint8Array(65))));
  for (const headers of [{}, { "tailscale-user-login": "you@example.com" }]) no(await it.ask("/hello", { key }, { headers }));
  await meet(it, { headers: { "tailscale-user-login": "me@example.com" } });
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
  for (const path of ["/hello", "/pair", "/open", "/say"]) no(await it.ask(path, {}, { headers }));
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
  const it = setUp(), phone = await join(it), visit = await enter(it, phone);
  const again = await pairing(it, { code: it.door.newCode().code, key: phone.key, name: "Again" });
  assert.deepEqual(it.door.phones().map(one => one.id), [again.body.phone]);
  no(await say(it, visit, { method: "skink/items" })); // its visit from before is over
  await it.door.remove(again.body.phone);
  no(await enter(it, { ...phone, id: again.body.phone }));
});

test("a phone paired again with its key keeps its number, so Remove finds what it wrote", async () => {
  const it = setUp(), phone = await makePhone();
  const pairs = async () => (await pairing(it, { code: it.door.newCode().code, key: phone.key, name: "x" })).body.phone;
  assert.equal(await pairs(), await pairs());
});

test("Remove finds a phone's work after another phone wrote there too", () => {
  const writers = makeWriters();
  writers.wrote("one", "A");
  writers.wrote("one", "B"); // refused by the window: Skink is busy with A's
  writers.wrote("two", "B");
  assert.deepEqual(writers.leave("A"), ["one"]);
  // Nobody can tell whose words are still on their way there, so none count.
  assert.deepEqual([writers.has("one"), writers.has("two")], [false, true]);
  assert.deepEqual(writers.leave("A"), []);
  writers.wrote("one", "B");
  assert.deepEqual(writers.leave("B").sort(), ["one", "two"]);
});

test("a phone removed while it comes in stays out", async () => {
  const it = setUp(), phone = await join(it);
  const coming = enter(it, phone);
  while (!it.asked.includes("/open")) await new Promise(setImmediate);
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
  const later = setUp(it.saved.at(-1), { enter: () => { throw new Error("gone"); } });
  no(await enter(later, phone));
  assert.equal(later.door.phones()[0].here, false);
});
