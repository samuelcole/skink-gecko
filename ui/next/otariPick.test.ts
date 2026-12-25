// Which Otari model Skink takes when nobody chose one: only from a provider
// that Otari's catalog marks as zero retention, and pinned to that provider.
import assert from "node:assert/strict";
import test from "node:test";

// The little of Firefox that the module needs here.
const API = "https://otari.example/api/v1", KEY = "made-up-key";
let secret = "saved";
Object.assign(globalThis, {
  Services: { appinfo: { OS: "Darwin" }, prefs: { getStringPref: () => JSON.stringify([[API, { secret }]]) } },
  Ci: {}, Cc: {
    "@mozilla.org/security/sdr;1": { getService: () => ({ decryptString: () => JSON.stringify({ api: API, key: KEY }) }) },
    "@mozilla.org/security/hash;1": { createInstance: () => ({ init() {}, update() {}, finish: () => "account" }) },
  },
  ChromeUtils: { importESModule: () => ({ otariRequestApi: (api: string) => api }) },
});
const module = "../../src/browser/actors/SkinkProviders.sys.mjs";
const { chooseZeroRetention, onlineRoute, pickZeroRetention, sameAccount } = await import(module);

const listed = (...ids: string[]) => ids.map(id => ({ id }));
const entry = (id: string, providers: string[], zero: string[]) => ({ id, type: "chat", providers, zero_data_retention_providers: zero });
const LARGE = "mistralai/mistral-large-4", GLM = "z-ai/glm-5.3";

test("Mistral Large 4 comes first, pinned to its zero-retention provider", () => {
  assert.equal(pickZeroRetention(listed("a/first", GLM, LARGE), [
    entry("a/first", ["a"], ["a"]), entry(GLM, ["nebius"], ["nebius"]), entry(LARGE, ["mistral"], ["mistral"]),
  ]), "mistral:" + LARGE);
});

test("one that keeps data is passed over for the next one Skink knows", () => {
  assert.equal(pickZeroRetention(listed(LARGE, GLM), [entry(LARGE, ["mistral"], []), entry(GLM, ["nebius"], ["nebius"])]), "nebius:" + GLM);
});

test("with several providers, it never names one that keeps data", () => {
  assert.equal(pickZeroRetention(listed(GLM), [entry(GLM, ["Tokenhub", "fireworks", "nebius"], ["fireworks", "nebius"])]), "fireworks:" + GLM);
});

test("the first on the list is never taken just because it's there", () => {
  assert.equal(pickZeroRetention(listed("a/first"), [entry("a/first", ["a"], ["a"])]), null);
  assert.equal(pickZeroRetention(listed("a/first"), []), null);
});

test("a model has to be on the account's own list and in the catalog", () => {
  assert.equal(pickZeroRetention(listed(GLM), [entry(LARGE, ["mistral"], ["mistral"])]), null);
  assert.equal(pickZeroRetention(listed(LARGE), [entry(GLM, ["nebius"], ["nebius"])]), null);
});

test("anything unclear in the catalog counts as keeping data", () => {
  const odd: unknown[] = [undefined, null, "mistral", [], [""], [7], ["mis tral"], ["mis:tral"], ["elsewhere"]];
  for (const zero of odd) {
    assert.equal(pickZeroRetention(listed(LARGE), [{ id: LARGE, providers: ["mistral"], zero_data_retention_providers: zero }]), null, JSON.stringify(zero));
  }
  assert.equal(pickZeroRetention(listed(LARGE), [null, 3, { id: LARGE }]), null);
});

type Asked = { url: string; init: RequestInit };
/** Answers catalog requests from `reply`, and keeps what was asked. */
function server(reply: (search: string) => Response) {
  const asked: Asked[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    asked.push({ url, init });
    return reply(new URL(url).searchParams.get("search") ?? "");
  }) as typeof fetch;
  return asked;
}
const catalog = (...models: unknown[]) => new Response(JSON.stringify({ models }));

test("the catalog is asked at the same server, with no redirect, about Skink's own models only", async () => {
  const asked = server(id => catalog(entry(id, ["Tokenhub", "nebius"], id === GLM ? ["nebius"] : [])));
  assert.equal(await chooseZeroRetention(globalThis, API, listed("private/model", GLM, LARGE)), "nebius:" + GLM);
  assert.deepEqual(asked.map(a => a.url), [LARGE, GLM].map(id => API + "/catalog/models?search=" + encodeURIComponent(id)));
  for (const { url, init } of asked) {
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    assert.deepEqual(init.headers, { Authorization: "Bearer " + KEY });
    assert.ok(!url.includes(KEY));
  }
});

test("none that will do is null, and no answer is an error, never a model", async () => {
  server(id => catalog(entry(id, ["Tokenhub"], [])));
  assert.equal(await chooseZeroRetention(globalThis, API, listed(LARGE)), null);
  for (const reply of [() => new Response("{}", { status: 404 }), () => new Response("{}"), () => new Response("<html>"),
    () => { throw new TypeError("offline"); }]) {
    server(reply);
    await assert.rejects(chooseZeroRetention(globalThis, API, listed(LARGE)), (error: Error) => !error.message.includes(KEY));
  }
});

test("a sign-in replaced meanwhile gets no model", async () => {
  server(id => { secret = "another"; return catalog(entry(id, ["mistral"], ["mistral"])); });
  await assert.rejects(chooseZeroRetention(globalThis, API, listed(LARGE)));
  secret = "saved";
});

test("pinned or not, it's the same AI with the same name", async () => {
  const [before, after] = await Promise.all([LARGE, "mistral:" + LARGE].map(model => onlineRoute({ provider: "Otari", destination: API, model })));
  assert.ok(sameAccount(before, after));
  assert.equal(after.model, "mistral:" + LARGE);
  assert.equal(after.name, before.name);
  assert.equal((await onlineRoute({ provider: "Otari", destination: API, model: "mine:some/model" })).name, "mine:some/model");
});
