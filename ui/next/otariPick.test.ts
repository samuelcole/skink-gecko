// Which Otari model Skink takes when nobody chose one: only from a provider
// that Otari's catalog marks as zero retention, and pinned to that provider.
import assert from "node:assert/strict";
import test from "node:test";

// The little of Firefox that the module needs here.
const API = "https://eu.api.otari.ai/api/v1", OWN = "https://otari.example", KEY = "made-up-key";
let api = API, secret = "saved", saved = "", anyway = "[]";
Object.assign(globalThis, {
  Services: { appinfo: { OS: "Darwin" }, prefs: {
    getStringPref: (name: string) => name === "skink.agent.gateway" ? saved : name === "skink.otari.useAnyway" ? anyway
      : name === "skink.goose.dataRoot" ? "" : JSON.stringify([[API, { secret }], [OWN + "/api/v1", { secret }]]),
    setStringPref: (name: string, value: string) => { if (name === "skink.otari.useAnyway") anyway = value; else saved = value; },
  } },
  Ci: {}, Cc: {
    "@mozilla.org/security/sdr;1": { getService: () => ({ decryptString: () => JSON.stringify({ api, key: KEY }) }) },
    "@mozilla.org/security/hash;1": { createInstance: () => ({ init() {}, update() {}, finish: () => "account" }) },
  },
  ChromeUtils: { importESModule: () => ({ otariRequestApi: (api: string) => api }) },
});
const module = "../../src/browser/actors/SkinkProviders.sys.mjs";
const { otariStops, chooseZeroRetention, mayKeep, newestPick, onlineRoute, pickAgain, pickModel, pickOffering, sameAccount, saveGateway, unsureServer, useModelAnyway, useServerAnyway } = await import(module);

const LARGE = "mistralai/mistral-large-4", GLM = "z-ai/glm-5.3", FIRST = "a/first";
const listed = (...ids: string[]) => ids.map(id => ({ id }));
const offering = (selector: string, zero: unknown, more = {}) => ({ selector, provider: selector.split(":")[0], zero_data_retention: zero, provider_filtered: false, ...more });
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

const DEEP = "moonshotai/kimi-k3.1-pro", QUICK = "deepseek/deepseek-v4.1-flash-1214";

test("a new Otari sign-in and Skink's previous pick both start on the checked Quick offering", async () => {
  const models = { [LARGE]: large, [QUICK]: [offering("a:flash", true)], [DEEP]: [offering("b:kimi", false), offering("c:kimi", true)] };
  server(models);
  const first = await pickModel(globalThis, API);
  assert.equal(first.model, "a:flash");
  saved = JSON.stringify({ api: API, model: "mistral:mistral-large-4", name: LARGE, version: 1, checked: true });
  try {
    await pickAgain(globalThis);
    assert.equal(JSON.parse(saved).model, first.model);
    assert.equal(await pickAgain(globalThis), null, "a restart keeps the new choice");
  } finally {
    saved = "";
  }
});

test("if Quick has no marked offering, prefer checked Deep to the old default", async () => {
  server({ [LARGE]: large, [QUICK]: [offering("a:flash", false)], [DEEP]: [offering("b:kimi", true)] });
  assert.equal((await pickModel(globalThis, API)).model, "b:kimi");
});

test("a waiting Quick keeps its offering after choosing Deep for the next message", async () => {
  const before = saved;
  try {
    const quick = await onlineRoute({ provider: "Otari", destination: API, model: "a:flash", name: QUICK });
    saveGateway({ api: API, model: "b:kimi", name: DEEP, checked: true, version: 3, stop: "Deep" });
    assert.deepEqual(await newestPick(quick, true), quick);
    assert.equal((await newestPick(quick)).model, "b:kimi");
    saveGateway({ api: API, model: quick.model, name: QUICK, stop: "Quick", unmarked: true });
    saveGateway({ api: API, model: "b:kimi", name: DEEP, checked: true, stop: "Deep" });
    assert.equal(mayKeep(await newestPick(quick, true)), true, "the old offering still needs its own warning");
  } finally { saved = before; }
});

test("only an automatic Deep pick moves to Quick on upgrade", async () => {
  const before = saved;
  try {
    server({ [QUICK]: [offering("a:flash", true)], [DEEP]: [offering("b:kimi", true)] });
    for (const stop of [undefined, "Deep"]) {
      saveGateway({ api: API, name: DEEP, model: "b:kimi", version: 2, checked: true, stop });
      await pickAgain(globalThis);
      assert.equal(JSON.parse(saved).model, stop ? "b:kimi" : "a:flash");
    }
  } finally { saved = before; }
});

test("only named, marked options appear; a removed Quick stays blocked rather than becoming Deep", async () => {
  const before = saved;
  try {
    server({ [QUICK]: [offering("a:flash", true)], [DEEP]: [offering("b:kimi", false)] });
    const options = await otariStops(globalThis, API);
    assert.deepEqual(options.map((o: { stop: string }) => o.stop), ["Quick"]);
    saveGateway(options[0]);
    assert.equal(JSON.parse(saved).stop, "Quick");
    server({ [DEEP]: [offering("b:kimi", true)] });
    assert.equal(await pickAgain(globalThis), null);
    assert.equal(JSON.parse(saved).unmarked, true);
    const route = await onlineRoute({ provider: "Otari", destination: API, model: "a:flash" });
    await assert.rejects(newestPick(route));
  } finally { saved = before; }
});

test("opening the picker stops use of an exact offering that lost its mark, even with another Deep offering", async () => {
  const before = saved;
  try {
    const route = await onlineRoute({ provider: "Otari", destination: API, model: "b:kimi", name: DEEP });
    for (const alternative of [false, true]) {
      saved = "";
      saveGateway({ api: API, model: route.model, name: DEEP, checked: true, version: 2, stop: "Deep" });
      server({ [QUICK]: [offering("a:flash", true)], [DEEP]: [offering("b:kimi", false), offering("c:kimi", alternative)] });
      await otariStops(globalThis, API);
      if (alternative) assert.equal((await newestPick(route)).model, "c:kimi");
      else await assert.rejects(newestPick(route), { name: "SkinkChoiceGone" });
      assert.equal(mayKeep(route), true, "an explicit task using the old offering still needs a warning");
    }
  } finally { saved = before; }
});

test("choosing the same Otari sign-in again keeps Quick and a failed catalog lookup leaves the other choice", async () => {
  const before = saved;
  try {
    saveGateway({ api: API, model: "a:flash", name: QUICK, checked: true, version: 2, stop: "Quick" });
    server({ [QUICK]: [offering("a:flash", true)], [DEEP]: [offering("b:kimi", true)] });
    assert.equal((await pickModel(globalThis, API)).stop, "Quick");
    const fetch = globalThis.fetch;
    globalThis.fetch = (url, init) => String(url).endsWith(DEEP) ? Promise.reject(new Error()) : fetch(url, init);
    assert.deepEqual((await otariStops(globalThis, API)).map((p: { stop: string }) => p.stop), ["Quick"]);
  } finally { saved = before; }
});

test("returning to Otari can take checked Quick if the last Deep is gone, but not on an inconclusive check", async () => {
  const before = saved;
  try {
    saveGateway({ api: API, model: "b:kimi", name: DEEP, checked: true, version: 2, stop: "Deep" });
    const quick = { [QUICK]: [offering("a:flash", true)] };
    for (const models of [quick, { ...quick, [DEEP]: [offering("b:kimi", false)] }]) {
      server(models);
      const pick = await pickModel(globalThis, API);
      assert.deepEqual([pick.name, pick.model, pick.checked], [QUICK, "a:flash", true]);
    }
    server({ ...quick, [DEEP]: [] });
    const fetch = globalThis.fetch;
    globalThis.fetch = (url, init) => String(url).endsWith(DEEP) ? Promise.reject(new Error()) : fetch(url, init);
    await assert.rejects(pickModel(globalThis, API), /couldn’t check/);
  } finally { saved = before; }
});

test("when neither new model is listed, the old order still uses the provider's exact name", async () => {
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

test("Ergo is only taken where it stays in the US, and only if that's marked", () => {
  const ergo = (us: boolean) => ({ id: "amazon/ergo-1.0", offerings: [offering("bedrock:global.amazon.ergo-1.0", true), offering("bedrock:us.amazon.ergo-1.0", us)] });
  assert.equal(pickOffering(ergo(true)), "bedrock:us.amazon.ergo-1.0");
  assert.equal(pickOffering(ergo(false)), null);
});

test("anything unclear counts as keeping data", () => {
  for (const zero of [undefined, null, "true", 1, []]) assert.equal(pickOffering({ offerings: [offering("mistral:x", zero)] }), null);
  const odd = [null, 3, { zero_data_retention: true }, { ...offering("mistral:x", true), selector: LARGE },
    { ...offering("mistral:x", true), provider: "other" }, offering("mistral:has space", true),
    ...[undefined, null, "true", 1].map(provider_filtered => offering("mistral:x", true, { provider_filtered }))];
  for (const one of odd) assert.equal(pickOffering({ offerings: [one] }), null, JSON.stringify(one));
});

test("one name that's marked both ways counts as keeping data", () => {
  const twice = [offering("a:x", true), offering("a:x", false)];
  assert.equal(pickOffering({ offerings: twice }), null);
  assert.equal(pickOffering({ offerings: [...twice, offering("b:x", true)] }), "b:x");
});

test("a model that gives no answer doesn't hide the next, and is looked at again later", async () => {
  server({ [GLM]: [offering("nebius:zai-org/GLM-5.3", true)] }); // nothing for the first
  const pick = await choose(LARGE, GLM);
  assert.deepEqual([pick.model, pick.version], ["nebius:zai-org/GLM-5.3", undefined]);
  server({ [GLM]: [offering("nebius:zai-org/GLM-5.3", false)] });
  await assert.rejects(choose(LARGE, GLM), /./, "not known to be none");
});

test("a task sent before a new pick goes to the new one, at the same server only", async () => {
  const before = await onlineRoute({ provider: "Otari", destination: API, model: LARGE });
  saved = JSON.stringify({ api: API, model: "mistral:mistral-large-4", name: LARGE, version: 1 });
  assert.equal((await newestPick(before)).model, "mistral:mistral-large-4");
  saved = JSON.stringify({ api: "https://otari.example/api/v1", model: "other" });
  assert.equal((await newestPick(before)).model, LARGE);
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

test("a pick saved by release 5 is made again, and then kept", async () => {
  for (const old of [LARGE, FIRST]) {
    saved = JSON.stringify({ api: API, model: old });
    server({ [FIRST]: [offering("a:first", false)], [LARGE]: large });
    assert.equal((await pickAgain(globalThis)).model, "mistral:mistral-large-4");
    assert.equal(JSON.parse(saved).model, "mistral:mistral-large-4");
    const picked = saved;
    assert.equal(await pickAgain(globalThis), null);
    assert.equal(saved, picked);
  }
});

test("a saved model that's marked itself is kept, by its exact name", async () => {
  saved = JSON.stringify({ api: API, model: FIRST });
  server({ [FIRST]: [offering("a:first", true)] });
  assert.equal((await pickAgain(globalThis)).model, "a:first");
});

test("one that may keep data is asked about until there's a yes, and then not again", async () => {
  saved = JSON.stringify({ api: API, model: FIRST });
  const route = await onlineRoute({ provider: "Otari", destination: API, model: FIRST });
  assert.equal(mayKeep(route), false, "not known yet");
  const asked = server({ [FIRST]: [offering("a:first", false)] });
  assert.equal(await pickAgain(globalThis), null);
  assert.equal(mayKeep(route), true);
  assert.equal(mayKeep({ ...route, model: "by/hand" }), false);
  assert.equal(mayKeep({ provider: "ChatGPT" }), false);
  useModelAnyway(route);
  assert.equal(mayKeep(route), false);
  asked.length = 0;
  assert.equal(await pickAgain(globalThis), null);
  assert.equal(asked.length, 0);
  assert.deepEqual([JSON.parse(saved).model, mayKeep(route)], [FIRST, false]);
});

test("what's saved stays when nothing will do, or the server doesn't say", async () => {
  const old = saved = JSON.stringify({ api: API, model: FIRST });
  server({ [FIRST]: [offering("a:first", false)], [LARGE]: [offering("mistral:mistral-large-4", false)] });
  assert.equal(await pickAgain(globalThis), null);
  assert.equal(JSON.parse(saved).model, FIRST);
  saved = old;
  globalThis.fetch = (async () => { throw new TypeError("offline"); }) as typeof fetch;
  await assert.rejects(pickAgain(globalThis));
  assert.equal(saved, old);
});

const PINNED = JSON.stringify({ api: API, model: "mistral:mistral-large-4", name: LARGE, version: 3, checked: true });

test("a pick whose mark still holds is looked at on its own, and kept", async () => {
  saved = PINNED;
  const asked = server({ [LARGE]: large, [GLM]: [offering("nebius:zai-org/GLM-5.3", true)] });
  assert.equal(await pickAgain(globalThis), null);
  assert.equal(saved, PINNED);
  assert.deepEqual(asked.map(a => a.url), [API + "/models", API + "/catalog/models/" + LARGE]);
});

test("answering for a previous model doesn't cancel a check of this one", async () => {
  saved = JSON.stringify({ ...JSON.parse(PINNED), warnings: [[API, FIRST]] });
  const earlier = { provider: "Otari", destination: API, model: FIRST };
  server({ [LARGE]: [offering("mistral:mistral-large-4", false)] }, () => useModelAnyway(earlier));
  await pickAgain(globalThis);
  assert.equal(mayKeep(earlier), false);
  assert.equal(mayKeep({ ...earlier, model: "mistral:mistral-large-4" }), true);
});

test("saving an unchecked choice isn't an answer to a previous warning", () => {
  saved = JSON.stringify({ api: API, model: FIRST, unmarked: true });
  saveGateway({ api: API, model: FIRST });
  assert.equal(mayKeep({ provider: "Otari", destination: API, model: FIRST }), true);
});

test("a new choice can replace an unreadable one", () => {
  saved = "{";
  saveGateway(JSON.parse(PINNED));
  assert.deepEqual(JSON.parse(saved), JSON.parse(PINNED));
});

test("a lost mark holds an explicit conversation during and after a replacement search", async () => {
  saved = PINNED;
  const route = await onlineRoute({ provider: "Otari", destination: API, model: "mistral:mistral-large-4", name: LARGE });
  const seen: boolean[] = [];
  server({ [LARGE]: [offering(route.model, false)], [GLM]: [offering("nebius:glm", true)] }, () => seen.push(mayKeep(route)));
  const next = await pickAgain(globalThis);
  assert.equal(next.model, "nebius:glm");
  assert.deepEqual([seen.at(-1), mayKeep(route)], [true, true]);
  useModelAnyway(route);
  assert.equal(mayKeep(route), false);
  assert.equal(JSON.parse(saved).model, next.model, "consenting to the earlier model doesn't restore it");
});

test("an explicit conversation needn't have a default Otari model", () => {
  saved = "";
  assert.equal(mayKeep({ provider: "Otari", destination: API, model: FIRST }), false);
});

test("a mark that's gone, or a model that is, moves Skink to another that's marked", async () => {
  const glm = { [GLM]: [offering("nebius:zai-org/GLM-5.3", true)] };
  for (const models of [{ [LARGE]: [offering("mistral:mistral-large-4", false)], ...glm }, { [LARGE]: [], ...glm }, glm]) {
    saved = PINNED;
    server(models);
    assert.equal((await pickAgain(globalThis)).model, "nebius:zai-org/GLM-5.3");
  }
  // The same model from another provider that's marked will do too.
  saved = PINNED;
  server({ [LARGE]: [offering("mistral:mistral-large-4", false), offering("other:mistral-large-4", true)] });
  assert.equal((await pickAgain(globalThis)).model, "other:mistral-large-4");
});

test("with no other, it's asked about, also when the others gave no answer", async () => {
  const route = await onlineRoute({ provider: "Otari", destination: API, model: "mistral:mistral-large-4", name: LARGE });
  for (const models of [{ [LARGE]: [offering("mistral:mistral-large-4", false)] }, { [FIRST]: [offering("a:first", true)] }] as Record<string, Offering[]>[]) {
    saved = PINNED;
    server(models);
    assert.equal(await pickAgain(globalThis), null);
    assert.equal(mayKeep(route), true);
  }
  saved = PINNED;
  server({ [LARGE]: [offering("mistral:mistral-large-4", false)], [GLM]: [] });
  globalThis.fetch = (original => async (url: string, init: RequestInit) =>
    url.endsWith(GLM) ? new Response("", { status: 503 }) : original(url, init))(globalThis.fetch) as typeof fetch;
  await assert.rejects(pickAgain(globalThis), /./, "tried again for a better one");
  assert.equal(mayKeep(route), true);
  // A yes doesn't end the search for one that's marked.
  useModelAnyway(route);
  assert.equal(mayKeep(route), false);
  server({ [LARGE]: [offering("mistral:mistral-large-4", false)], [GLM]: [offering("nebius:zai-org/GLM-5.3", true)] });
  assert.equal((await pickAgain(globalThis)).model, "nebius:zai-org/GLM-5.3");
});

test("once all have answered, a yes is kept and nothing is asked again", async () => {
  const route = await onlineRoute({ provider: "Otari", destination: API, model: "mistral:mistral-large-4", name: LARGE });
  saved = PINNED;
  const asked = server({ [LARGE]: [offering("mistral:mistral-large-4", false)] });
  await pickAgain(globalThis);
  useModelAnyway(route);
  const before = asked.length;
  assert.equal(await pickAgain(globalThis), null);
  assert.equal(asked.length, before);
  assert.equal(mayKeep(route), false);
});

test("a mark that comes back ends the warning", async () => {
  const route = await onlineRoute({ provider: "Otari", destination: API, model: "mistral:mistral-large-4", name: LARGE });
  saved = PINNED;
  server({ [LARGE]: [offering("mistral:mistral-large-4", false)] });
  await pickAgain(globalThis);
  assert.equal(mayKeep(route), true);
  server({ [LARGE]: large });
  await pickAgain(globalThis);
  assert.equal(mayKeep(route), false);
});

test("it's only noted as checked if the server said something of that model", async () => {
  saved = JSON.stringify({ api: API, model: LARGE });
  server({ [FIRST]: [offering("a:first", true)] }); // not in the list any more
  await pickAgain(globalThis);
  assert.deepEqual([JSON.parse(saved).unmarked, JSON.parse(saved).checked], [true, undefined]);
  assert.equal((await pickModel(globalThis, API, true)).checked, undefined);
  server({ [LARGE]: [offering("mistral:mistral-large-4", false)] });
  assert.equal((await pickModel(globalThis, API, true)).checked, true);
});

test("a waiting message that moves to an unmarked pick is asked about, and other routes stay", async () => {
  const before = await onlineRoute({ provider: "Otari", destination: API, model: "older/model" });
  saved = JSON.stringify({ api: API, model: LARGE, unmarked: true });
  assert.equal(mayKeep(before), false);
  assert.equal(mayKeep(await newestPick(before)), true);
});

test("no answer changes nothing, and is never taken for a check", async () => {
  for (const old of [PINNED, JSON.stringify({ api: API, model: LARGE })]) {
    saved = old;
    server({ [LARGE]: large });
    globalThis.fetch = (original => async (url: string, init: RequestInit) =>
      url.includes("/catalog/") ? new Response("", { status: 503 }) : original(url, init))(globalThis.fetch) as typeof fetch;
    await assert.rejects(pickAgain(globalThis));
    assert.equal(saved, old);
  }
  server({ [LARGE]: large }); // it was never checked until now
  await pickAgain(globalThis);
  assert.equal(JSON.parse(saved).checked, true);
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

test("on Otari's own servers, Skink says so when it can't pick", async () => {
  server({ [FIRST]: [offering("a:first", true)], [LARGE]: [offering("mistral:mistral-large-4", false)] });
  await assert.rejects(pickModel(globalThis, API), { message: "This AI may store your questions, the pages it reads and what Skink remembers about you.", unmarked: true });
  const anyway = await pickModel(globalThis, API, true);
  assert.deepEqual([anyway.model, anyway.unmarked, anyway.anyway], [LARGE, true, true]);
  server({ [LARGE]: [] });
  globalThis.fetch = (original => async (url: string, init: RequestInit) =>
    url.includes("/catalog/") ? new Response("", { status: 503 }) : original(url, init))(globalThis.fetch) as typeof fetch;
  await assert.rejects(pickModel(globalThis, API), { message: "Skink couldn’t check whether Otari’s AIs store your questions and pages. Try again in a moment." });
});

test("another server is asked about once, and then used with no check", async () => {
  for (const own of ["https://api.otari.ai", "https://eu.api.otari.ai"]) assert.equal(unsureServer(own), null);
  assert.equal(unsureServer(OWN), OWN);
  assert.equal(unsureServer("https://api.otari.ai.example"), "https://api.otari.ai.example");
  assert.equal(unsureServer("http://api.otari.ai"), "http://api.otari.ai");
  const calls: string[] = [];
  globalThis.fetch = (async (url: string) => { calls.push(url); return Response.json({ data: listed(FIRST) }); }) as typeof fetch;
  api = OWN + "/api/v1";
  await assert.rejects(pickModel(globalThis, api));
  assert.deepEqual(calls, [], "nothing goes there before a yes");
  useServerAnyway(OWN);
  assert.equal(unsureServer(OWN), null);
  assert.deepEqual(await pickModel(globalThis, api), { api, model: FIRST });
  saved = JSON.stringify({ api, model: FIRST });
  assert.equal(await pickAgain(globalThis), null);
  assert.deepEqual(calls, [OWN + "/api/v1/models"]);
  api = API;
});
