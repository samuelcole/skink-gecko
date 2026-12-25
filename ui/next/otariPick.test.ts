// Which Otari model Skink takes when nobody chose one: only from a provider
// that Otari's catalog marks as zero retention, and pinned to that provider.
import assert from "node:assert/strict";
import test from "node:test";

// The little of Firefox that the module needs here.
const API = "https://otari.example/api/v1", KEY = "made-up-key";
let secret = "saved", saved = "";
Object.assign(globalThis, {
  Services: { appinfo: { OS: "Darwin" }, prefs: {
    getStringPref: (name: string) => name === "skink.agent.gateway" ? saved : JSON.stringify([[API, { secret }]]),
    setStringPref: (_: string, value: string) => { saved = value; },
  } },
  Ci: {}, Cc: {
    "@mozilla.org/security/sdr;1": { getService: () => ({ decryptString: () => JSON.stringify({ api: API, key: KEY }) }) },
    "@mozilla.org/security/hash;1": { createInstance: () => ({ init() {}, update() {}, finish: () => "account" }) },
  },
  ChromeUtils: { importESModule: () => ({ otariRequestApi: (api: string) => api }) },
});
const module = "../../src/browser/actors/SkinkProviders.sys.mjs";
const { chooseZeroRetention, onlineRoute, pickAgain, pickOffering, sameAccount } = await import(module);

const LARGE = "mistralai/mistral-large-4", GLM = "z-ai/glm-5.3", FIRST = "a/first";
const listed = (...ids: string[]) => ids.map(id => ({ id }));
const offering = (selector: string, zero: unknown, more = {}) => ({ selector, provider: selector.split(":")[0], zero_data_retention: zero, ...more });
type Offering = ReturnType<typeof offering>;

type Asked = { url: string; init: RequestInit };
/** An Otari server: the models it lists, and the catalog's offerings of each. */
function server(models: Record<string, Offering[]>, then = () => {}) {
  const asked: Asked[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    asked.push({ url, init });
    if (url === API + "/models") return Response.json({ data: listed(...Object.keys(models)) });
    const id = url.replace(API + "/catalog/models/", "");
    then();
    return models[id] ? Response.json({ id, offerings: models[id] }) : new Response("{}", { status: 404 });
  }) as typeof fetch;
  return asked;
}
const choose = (...ids: string[]) => chooseZeroRetention(globalThis, API, listed(...ids));
const large = [offering("mistral:mistral-large-4", true)];

test("Mistral Large 4 comes first, by its provider's exact name", async () => {
  server({ [FIRST]: [offering("a:first", true)], [GLM]: [offering("nebius:zai-org/GLM-5.3", true)], [LARGE]: large });
  const pick = await choose(FIRST, GLM, LARGE);
  assert.equal(pick.model, "mistral:mistral-large-4");
  assert.equal(pick.name, LARGE);
});

test("one that keeps data is passed over for the next one Skink knows", async () => {
  server({ [LARGE]: [offering("mistral:mistral-large-4", false)], [GLM]: [offering("nebius:zai-org/GLM-5.3", true)] });
  assert.equal((await choose(LARGE, GLM)).model, "nebius:zai-org/GLM-5.3");
});

test("of several offerings, only one that's marked and allowed will do", () => {
  assert.equal(pickOffering({ offerings: [offering("Tokenhub:glm-5.3", false), offering("mistral:zai-glm-5", true, { provider_filtered: true }),
    offering("nebius:zai-org/GLM-5.3", true)] }), "nebius:zai-org/GLM-5.3");
});

test("anything unclear counts as keeping data", () => {
  for (const zero of [undefined, null, "true", 1, []]) assert.equal(pickOffering({ offerings: [offering("mistral:x", zero)] }), null);
  const odd = [null, 3, { zero_data_retention: true }, { ...offering("mistral:x", true), selector: LARGE },
    { ...offering("mistral:x", true), provider: "other" }, offering("mistral:has space", true)];
  for (const one of odd) assert.equal(pickOffering({ offerings: [one] }), null, JSON.stringify(one));
});

test("the first on the list is never taken just because it's there", async () => {
  const asked = server({ [FIRST]: [offering("a:first", true)] });
  assert.equal(await choose(FIRST), null);
  assert.equal(asked.length, 0);
});

test("the catalog is asked at the same server, with no redirect, about Skink's own models only", async () => {
  const asked = server({ [LARGE]: [offering("mistral:mistral-large-4", false)], [GLM]: [offering("nebius:zai-org/GLM-5.3", true)] });
  await choose("private/model", GLM, LARGE);
  assert.deepEqual(asked.map(a => a.url), [LARGE, GLM].map(id => API + "/catalog/models/" + id));
  for (const { url, init } of asked) {
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    assert.deepEqual(init.headers, { Authorization: "Bearer " + KEY });
    assert.ok(!url.includes(KEY));
  }
});

test("no answer is an error, never a model", async () => {
  for (const reply of [() => new Response("{}", { status: 404 }), () => new Response("{}"), () => new Response("<html>"),
    () => Response.json({ id: GLM, offerings: large }), () => { throw new TypeError("offline"); }]) {
    globalThis.fetch = (async () => reply()) as typeof fetch;
    await assert.rejects(choose(LARGE), (error: Error) => !error.message.includes(KEY));
  }
});

test("a sign-in replaced meanwhile gets no model", async () => {
  server({ [LARGE]: large }, () => { secret = "another"; });
  await assert.rejects(choose(LARGE));
  secret = "saved";
});

test("a pick saved by release 5 is made again, once", async () => {
  for (const old of [LARGE, FIRST]) {
    saved = JSON.stringify({ api: API, model: old });
    const asked = server({ [FIRST]: [offering("a:first", false)], [LARGE]: large });
    assert.equal((await pickAgain(globalThis)).model, "mistral:mistral-large-4");
    assert.equal(JSON.parse(saved).model, "mistral:mistral-large-4");
    const before = asked.length;
    assert.equal(await pickAgain(globalThis), null);
    assert.equal(asked.length, before);
  }
});

test("what's saved stays when nothing will do, or the server doesn't say", async () => {
  const old = saved = JSON.stringify({ api: API, model: FIRST });
  server({ [LARGE]: [offering("mistral:mistral-large-4", false)] });
  assert.equal(await pickAgain(globalThis), null);
  assert.equal(saved, old);
  globalThis.fetch = (async () => { throw new TypeError("offline"); }) as typeof fetch;
  await assert.rejects(pickAgain(globalThis));
  assert.equal(saved, old);
});

test("a choice made while it looks isn't replaced", async () => {
  saved = JSON.stringify({ api: API, model: LARGE });
  const chosen = JSON.stringify({ api: API, model: "chosen/meanwhile" });
  server({ [LARGE]: large }, () => { saved = chosen; });
  assert.equal(await pickAgain(globalThis), null);
  assert.equal(saved, chosen);
});

test("with its provider or not, it's the same AI with the same name", async () => {
  const before = await onlineRoute({ provider: "Otari", destination: API, model: LARGE });
  const after = await onlineRoute({ provider: "Otari", destination: API, model: "mistral:mistral-large-4", name: LARGE });
  assert.ok(sameAccount(before, after));
  assert.equal(after.model, "mistral:mistral-large-4");
  assert.equal(after.name, before.name);
});
