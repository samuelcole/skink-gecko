/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// scripts/services/chatgpt.js, with Firefox's own parts stood in for: a
// refused refresh (400/401 from the token endpoint) must mark the account
// but other failures (5xx, network, abort) must not; and
// a fresh sign-in forgets the mark, including one a slow old request is
// still about to (wrongly) try to set.

import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";

const issuer = "https://auth.openai.com";
const resource = "https://api.openai.com/v1";

// --- A minimal stand-in for the one Gecko module this file imports. ---
let nextPort = 4300;
const instances = [];
class HttpServer {
  constructor() {
    this.handlers = new Map();
    instances.push(this);
  }
  registerPathHandler(path, handle) {
    this.handlers.set(path, handle);
  }
  start(port) {
    this.identity = { primaryPort: port > 0 ? port : nextPort++ };
  }
  stop(cb) {
    cb?.();
  }
}
globalThis.ChromeUtils = {
  importESModule(url) {
    if (url.includes("Timer.sys.mjs")) return { setTimeout, clearTimeout, setInterval, clearInterval };
    if (url.includes("httpd.sys.mjs")) return { HttpServer };
    throw new Error("Unexpected module: " + url);
  },
  base64URLEncode: bytes => Buffer.from(bytes).toString("base64url"),
  base64URLDecode: s => new Uint8Array(Buffer.from(s, "base64url")),
};
globalThis.Services = { uuid: { generateUUID: () => ({ toString: () => "{" + crypto.randomUUID() + "}" }) } };
const cipher = { encryptString: s => s, decryptString: s => s };
globalThis.Cc = {
  "@mozilla.org/security/sdr;1": { getService: () => cipher },
  "@mozilla.org/security/hash;1": {
    createInstance: () => {
      let hash;
      return {
        SHA256: 1,
        init() { hash = createHash("sha256"); },
        update(bytes) { hash.update(Buffer.from(bytes)); },
        finish() { return Array.from(hash.digest(), b => String.fromCharCode(b)).join(""); },
      };
    },
  },
  // Used by responses.js (serveResponses), which chatgpt.js's start() calls into.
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
globalThis.Ci = { nsISecretDecoderRing: {}, nsICryptoHash: {}, nsIBinaryInputStream: {}, nsIBinaryOutputStream: {} };

// An in-memory stand-in for the profile's one encrypted file.
let files;
globalThis.IOUtils = {
  async exists(path) { return files.has(path); },
  async readUTF8(path) { return files.get(path); },
  async writeUTF8(path, data) {
    if (this.failOnce) {
      this.failOnce = false;
      throw new Error("Could not save");
    }
    files.set(path, data);
  },
  async move(from, to) { files.set(to, files.get(from)); files.delete(from); },
  async remove(path) { files.delete(path); },
  async createUniqueFile(dir) { return dir + "/tmp" + Math.random(); },
};
globalThis.PathUtils = { profileDir: "/profile", join: (...parts) => parts.join("/") };

const { ChatGPT } = await import("./services/chatgpt.js");

// --- A signing key for a fake OpenAI, and a JWT built the same way. ---
const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
const keyPair = await crypto.subtle.generateKey({ ...algorithm, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, true, ["sign", "verify"]);
const jwk = await crypto.subtle.exportKey("jwk", keyPair.publicKey);
const b64 = value => Buffer.from(JSON.stringify(value)).toString("base64url");
async function idToken(claims) {
  const unsigned = b64({ alg: "RS256", kid: "k1" }) + "." + b64(claims);
  const signature = await crypto.subtle.sign(algorithm, keyPair.privateKey, Buffer.from(unsigned));
  return unsigned + "." + Buffer.from(signature).toString("base64url");
}
const config = { issuer, authorization_endpoint: issuer + "/authorize", token_endpoint: issuer + "/token", jwks_uri: issuer + "/keys", revocation_endpoint: issuer + "/revoke" };
const response = (value, status = 200) => new Response(status === 200 ? JSON.stringify(value) : null, { status });

test('the return page permits exactly its own inline style', async () => {
  const { pagePolicy, signInPage } = await import('../ui/src/skink/signInPage.mjs');
  for (const nonce of [undefined, 'fixture']) {
    const [, css] = signInPage(nonce).match(/<style>(.*?)<\/style>/s);
    const hash = createHash('sha256').update(css).digest('base64');
    assert.equal(pagePolicy, `default-src 'none'; style-src 'sha256-${hash}'`);
  }
});

// --- A sign-in from a clean slate, so each test starts fresh. ---
async function freshAccount({ scope = "chatgpt.tokens.use.direct resource.invoke", models } = {}) {
  files = new Map();
  let auth;
  ChatGPT.open = async url => {
    auth = Object.fromEntries(new URL(url).searchParams);
    const server = instances.at(-1);
    const handle = server.handlers.get("/auth/callback");
    const query = new URLSearchParams({ state: auth.state, client_id: "oaiapp_fixture", code: "fixturecode" });
    handle({ method: "GET", getHeader: () => "127.0.0.1:" + server.identity.primaryPort, queryString: query.toString() }, { setHeader() {}, setStatusLine() {}, write() {} });
  };
  ChatGPT.fetch = async (url, options) => {
    if (url === config.authorization_endpoint || url === issuer + "/.well-known/openid-configuration") return response(config);
    if (url === config.jwks_uri) return response({ keys: [{ ...jwk, kid: "k1" }] });
    if (url === config.token_endpoint) {
      const grant = Object.fromEntries(options.body);
      assert.equal(grant.grant_type, "authorization_code");
      // An hour, so a test that isn't about refreshing never has to.
      return response({ token_type: "Bearer", access_token: "access1", refresh_token: "refresh1", expires_in: 3600,
        scope, id_token: await idToken({ iss: issuer, sub: "fixture-sub", email: "test@example.org", aud: "oaiapp_fixture", exp: Math.floor(Date.now() / 1000) + 300, nonce: auth.nonce }) });
    }
    if (url === resource + "/models") return response({ models: models ?? [{ slug: "gpt-fixture", display_name: "GPT Fixture", visibility: "list" }] });
    throw new Error("Unexpected fetch: " + url);
  };
  await ChatGPT.connect(null, new AbortController().signal);
  return (await ChatGPT.accounts())[0];
}

/** Backdates an account's saved tokens, so currentAccess() has to refresh
 * them instead of returning the cached access token. */
function forceExpired(id) {
  const data = JSON.parse(files.get("/profile/skink-chatgpt.json"));
  data.accounts.find(a => a.id === id).tokens.expires = Date.now() - 1000;
  files.set("/profile/skink-chatgpt.json", JSON.stringify(data));
}

const listed = (slug, ...levels) => ({ slug, visibility: "list", supported_reasoning_levels: levels.map(effort => ({ effort })) });

test("the account's visible choices survive sign-in and send only the selected effort with tools", async () => {
  const models = [listed("fixture-astra", "high"), { ...listed("hidden"), visibility: "hide" },
    { ...listed("no-tools"), supports_tools: false }, listed("fixture-mini", "medium", "low", "bogus", "low")];
  const account = await freshAccount({ models });
  const { choices, selected } = await ChatGPT.capabilities(account.id);
  assert.deepEqual(choices.map(({stop, model, effort}) => [stop, model, effort]), [
    ["Quick", "fixture-mini", "low"], ["Everyday", "fixture-mini", "medium"], ["Deep", "fixture-astra", "high"],
  ]);
  assert.equal(selected, "Everyday");
  const route = { provider: "ChatGPT", account: account.id, ...choices[0] };
  const service = await ChatGPT.start(() => route);
  const server = instances.at(-1);
  const handle = server.handlers.get("/" + account.id + "/chat/completions");
  const headers = { Host: "127.0.0.1:" + server.identity.primaryPort, Authorization: "Bearer " + service.gateway.key };
  let sent;
  ChatGPT.fetch = async (_, options) => { sent = JSON.parse(options.body); return response({}, 400); };
  const payload = { messages: [{role:"user", content:"hi"}], reasoning:{effort:"high"}, tools:[{function:{name:"lookup"}}] };
  await new Promise(finish => handle({ method: "POST", hasHeader: name => name in headers, getHeader: name => headers[name],
    bodyInputStream: new TextEncoder().encode(JSON.stringify(payload)) },
    { processAsync() {}, setHeader() {}, finish, bodyOutputStream: [] }));
  assert.equal(sent.model, "fixture-mini");
  assert.deepEqual(sent.reasoning, {effort:"low"});
  assert.equal(sent.tools[0].name, "lookup");
});

test("a saved Deep choice prefers high without changing Quick or Everyday", async () => {
  const account = await freshAccount({ models: [{ ...listed("fixture", "max", "medium", "xhigh", "low", "high"),
    display_name: "GPT Fixture" }] });
  // Only the stop name was saved by older builds, not its effort.
  const profile = "/profile/skink-chatgpt.json";
  const data = JSON.parse(files.get(profile));
  data.accounts[0].stop = "Deep";
  files.set(profile, JSON.stringify(data));
  const { choices, selected, missing } = await ChatGPT.capabilities(account.id);
  assert.equal(selected, "Deep");
  assert.equal(missing, false);
  assert.deepEqual(choices.map(c => [c.stop, c.model, c.name, c.effort]), [
    ["Quick", "fixture", "GPT Fixture", "low"],
    ["Everyday", "fixture", "GPT Fixture", "medium"],
    ["Deep", "fixture", "GPT Fixture", "high"],
  ]);
});

test("Deep prefers the strongest listed effort below high, then the lowest above it", async () => {
  const { applyRoute } = await import("./services/responses.js");
  const mini = listed("fixture-mini", "low", "medium");
  const account = await freshAccount({ models: [mini] });
  for (const [levels, expected] of [
    [["none", "low", "medium", "xhigh", "max"], "medium"],
    [["xhigh", "max"], "xhigh"],
    [["max"], "max"],
    [[], undefined],
  ]) {
    ChatGPT.fetch = async () => response({ models: [mini, listed("fixture-astra", ...levels)] });
    const pick = await ChatGPT.chooseStop(account.id, "Deep");
    const request = {};
    applyRoute(request, pick);
    assert.deepEqual(request, expected === undefined ? {model: "fixture-astra"} :
      {model: "fixture-astra", reasoning: {effort: expected}});
  }
});

test("a saved Deep choice is missing if it would now duplicate Everyday", async () => {
  const account = await freshAccount({ models: [listed("fixture", "low", "medium", "high")] });
  await ChatGPT.chooseStop(account.id, "Deep");
  ChatGPT.fetch = async () => response({ models: [listed("fixture", "low", "medium", "xhigh")] });
  const { choices, selected, missing } = await ChatGPT.capabilities(account.id, true);
  assert.deepEqual(choices.map(c => c.stop), ["Quick", "Everyday"]);
  assert.equal(selected, "Deep");
  assert.equal(missing, true);
});

test("no invented effort on a restricted account; a removed choice isn't silently replaced", async () => {
  const account = await freshAccount({ models: [listed("only")] });
  const available = await ChatGPT.capabilities(account.id);
  assert.deepEqual(available.choices.map(c => [c.stop, c.model, c.effort]), [["Everyday", "only", undefined]]);
  ChatGPT.fetch = async () => response({ models: [listed("only", "low", "medium", "high")] });
  const pick = await ChatGPT.chooseStop(account.id, "Quick");
  assert.equal(pick.effort, "low");
  assert.equal((await ChatGPT.capabilities(account.id)).selected, "Quick");
  ChatGPT.fetch = async () => response({ models: [listed("only", "medium")] });
  await assert.rejects(ChatGPT.chooseStop(account.id, "Quick"));
  assert.equal((await ChatGPT.capabilities(account.id, true)).missing, true);
});

test("another listed model is not evidence that it is stronger", async () => {
  const account = await freshAccount({ models: [listed("gpt-6", "low", "medium", "high"), listed("gpt-5", "low", "medium")] });
  const { choices } = await ChatGPT.capabilities(account.id);
  assert.deepEqual(choices.map(c => [c.model, c.effort]), [["gpt-6", "low"], ["gpt-6", "medium"], ["gpt-6", "high"]]);
  const restricted = await freshAccount({ models: [listed("first"), listed("second")] });
  assert.deepEqual((await ChatGPT.capabilities(restricted.id)).choices.map(c => c.stop), ["Everyday"]);
});

test("a pre-picker sign-in can still start with its saved model if the list is offline", async () => {
  const account = await freshAccount();
  const data = JSON.parse(files.get("/profile/skink-chatgpt.json"));
  delete data.accounts[0].catalog;
  files.set("/profile/skink-chatgpt.json", JSON.stringify(data));
  ChatGPT.fetch = async () => { throw new Error("offline"); };
  const { choices } = await ChatGPT.capabilities(account.id);
  assert.deepEqual(choices.map(c => [c.stop, c.model, c.effort]), [["Everyday", "gpt-fixture", undefined]]);
  await assert.rejects(ChatGPT.capabilities(account.id, true));
});

test("a fresh sign-in isn't refused", async () => {
  const account = await freshAccount();
  assert.equal(account.refused, false);
});

test("the token endpoint refusing a refresh (400) marks the account", async () => {
  const account = await freshAccount();
  forceExpired(account.id);
  const route = { provider: "ChatGPT", account: account.id, model: "gpt-fixture" };
  ChatGPT.fetch = async (url, options) => {
    if (url === config.authorization_endpoint || url === issuer + "/.well-known/openid-configuration") return response(config);
    if (url === config.token_endpoint) return response(null, 400); // refresh_token grant, refused
    throw new Error("Unexpected fetch: " + url);
  };
  const service = await ChatGPT.start(() => route);
  const server = instances.at(-1);
  const handle = server.handlers.get("/" + account.id + "/chat/completions");
  const out = [];
  let finish;
  const finished = new Promise(resolve => { finish = resolve; });
  const answer = { status: 200 };
  const headers = { Host: "127.0.0.1:" + server.identity.primaryPort, Authorization: "Bearer " + service.gateway.key };
  handle({ method: "POST", hasHeader: name => name in headers, getHeader: name => headers[name],
    bodyInputStream: new TextEncoder().encode(JSON.stringify({ messages: [{ role: "user", content: "hi" }] })) },
    { setStatusLine: (_, status) => { answer.status = status; }, processAsync() {}, setHeader() {}, finish, bodyOutputStream: out });
  await finished;
  assert.equal(answer.status, 200);
  assert.deepEqual(JSON.parse(out.join("").slice(5)), {error: "ChatGPT unavailable", status: 401});
  assert.equal((await ChatGPT.accounts()).find(a => a.id === account.id).refused, true);
});

for (const [why, respond] of [["a 500 from the token endpoint", () => response(null, 500)], ["a network error", () => { throw new TypeError("network down"); }]])
  test(`${why} doesn't mark the account, and keeps today's message`, async () => {
    const account = await freshAccount();
    forceExpired(account.id);
    const route = { provider: "ChatGPT", account: account.id, model: "gpt-fixture" };
    ChatGPT.fetch = async (url, options) => {
      if (url === config.authorization_endpoint || url === issuer + "/.well-known/openid-configuration") return response(config);
      if (url === config.token_endpoint) return respond();
      throw new Error("Unexpected fetch: " + url);
    };
    const service = await ChatGPT.start(() => route);
    const server = instances.at(-1);
    const handle = server.handlers.get("/" + account.id + "/chat/completions");
    const out = [];
    let finish;
    const finished = new Promise(resolve => { finish = resolve; });
    const answer = { status: 200 };
    const headers = { Host: "127.0.0.1:" + server.identity.primaryPort, Authorization: "Bearer " + service.gateway.key };
    handle({ method: "POST", hasHeader: name => name in headers, getHeader: name => headers[name],
      bodyInputStream: new TextEncoder().encode(JSON.stringify({ messages: [{ role: "user", content: "hi" }] })) },
      { setStatusLine: (_, status) => { answer.status = status; }, processAsync() {}, setHeader() {}, finish, bodyOutputStream: out });
    await finished;
    assert.equal(answer.status, 200);
    assert.match(out.join(""), /"error":"ChatGPT unavailable"/);
    assert.equal((await ChatGPT.accounts()).find(a => a.id === account.id).refused, false);
  });

test("a sign-in clears an earlier mark", async () => {
  const account = await freshAccount();
  // Mark it refused by hand, as a previous refresh would have.
  const data = JSON.parse(files.get("/profile/skink-chatgpt.json"));
  data.accounts.find(a => a.id === account.id).refused = true;
  files.set("/profile/skink-chatgpt.json", JSON.stringify(data));
  assert.equal((await ChatGPT.accounts()).find(a => a.id === account.id).refused, true);

  // Signing in to the same account again clears it.
  let auth;
  ChatGPT.open = async url => {
    auth = Object.fromEntries(new URL(url).searchParams);
    const server = instances.at(-1);
    const handle = server.handlers.get("/auth/callback");
    const query = new URLSearchParams({ state: auth.state, client_id: "oaiapp_fixture", code: "fixturecode2" });
    handle({ method: "GET", getHeader: () => "127.0.0.1:" + server.identity.primaryPort, queryString: query.toString() }, { setHeader() {}, setStatusLine() {}, write() {} });
  };
  ChatGPT.fetch = async (url, options) => {
    if (url === config.authorization_endpoint || url === issuer + "/.well-known/openid-configuration") return response(config);
    if (url === config.jwks_uri) return response({ keys: [{ ...jwk, kid: "k1" }] });
    if (url === config.token_endpoint) {
      return response({ token_type: "Bearer", access_token: "access2", refresh_token: "refresh2", expires_in: 15,
        scope: "chatgpt.tokens.use.direct resource.invoke", id_token: await idToken({ iss: issuer, sub: "fixture-sub", email: "test@example.org",
          aud: "oaiapp_fixture", exp: Math.floor(Date.now() / 1000) + 300, nonce: auth.nonce }) });
    }
    if (url === resource + "/models") return response({ models: [{ slug: "gpt-fixture", display_name: "GPT Fixture", visibility: "list" }] });
    throw new Error("Unexpected fetch: " + url);
  };
  await ChatGPT.connect(account.id, new AbortController().signal);
  assert.equal((await ChatGPT.accounts()).find(a => a.id === account.id).refused, false);
});

test("only the exact input length code crosses the ChatGPT bridge", async () => {
  const account = await freshAccount();
  const route = { provider: "ChatGPT", account: account.id, model: "gpt-fixture" };
  const service = await ChatGPT.start(() => route);
  const server = instances.at(-1);
  const handle = server.handlers.get("/" + account.id + "/chat/completions");
  const headers = { Host: "127.0.0.1:" + server.identity.primaryPort, Authorization: "Bearer " + service.gateway.key };
  const error = { code: "context_length_exceeded", message: "private detail" };
  const length = {error: "ChatGPT unavailable", status: 400, code: error.code};
  const generic = {error: "ChatGPT unavailable", status: 400};
  for (const [reply, expected] of [
    [new Response(JSON.stringify({error}), {status: 400}), length],
    [new Response(`data: ${JSON.stringify({type: "response.failed", response: {error}})}\n\n`), length],
    [new Response(`data: ${JSON.stringify({type: "error", ...error})}\n\n`), length],
    [new Response(JSON.stringify({error: {message: error.code}}), {status: 400}), generic],
    [new Response(JSON.stringify({error}), {status: 429}), {...generic, status: 429}],
  ]) {
    ChatGPT.fetch = async () => reply;
    const out = [];
    await new Promise(finish => handle({ method: "POST", hasHeader: name => name in headers, getHeader: name => headers[name],
      bodyInputStream: new TextEncoder().encode(JSON.stringify({ messages: [{ role: "user", content: "hi" }] })) },
      { processAsync() {}, setHeader() {}, finish, bodyOutputStream: out }));
    assert.deepEqual(JSON.parse(out.join("").slice(5)), expected);
  }
});

test("only a 401 from /responses marks the account", async () => {
  for (const [status, failOnce] of [[429, false], [401, false], [401, true]]) {
    const account = await freshAccount();
    const route = { provider: "ChatGPT", account: account.id, model: "gpt-fixture" };
    ChatGPT.fetch = async url => {
      if (url === resource + "/responses") return response(null, status);
      throw new Error("Unexpected fetch: " + url);
    };
    const service = await ChatGPT.start(() => route);
    const server = instances.at(-1);
    const handle = server.handlers.get("/" + account.id + "/chat/completions");
    const out = [];
    let finish;
    const finished = new Promise(resolve => { finish = resolve; });
    const answer = { status: 200 };
    const headers = { Host: "127.0.0.1:" + server.identity.primaryPort, Authorization: "Bearer " + service.gateway.key };
    IOUtils.failOnce = failOnce;
    handle({ method: "POST", hasHeader: name => name in headers, getHeader: name => headers[name],
      bodyInputStream: new TextEncoder().encode(JSON.stringify({ messages: [{ role: "user", content: "hi" }] })) },
      { setStatusLine: (_, s) => { answer.status = s; }, processAsync() {}, setHeader() {}, finish, bodyOutputStream: out });
    await finished;
    assert.equal(answer.status, 200);
    assert.deepEqual(JSON.parse(out.join("").slice(5)), {error: "ChatGPT unavailable", status});
    assert.equal((await ChatGPT.accounts()).find(a => a.id === account.id).refused, status === 401);
  }
});

test("an old request's 401, after a fresh sign-in, doesn't mark the new tokens", async () => {
  const account = await freshAccount();
  const route = { provider: "ChatGPT", account: account.id, model: "gpt-fixture" };
  // currentAccess() reads today's (stale) access token before this request
  // goes out. By the time OpenAI answers it, a fresh sign-in (racing ahead of
  // this slow request) has already replaced the saved tokens.
  ChatGPT.fetch = async url => {
    if (url !== resource + "/responses") throw new Error("Unexpected fetch: " + url);
    const data = JSON.parse(files.get("/profile/skink-chatgpt.json"));
    const saved = data.accounts.find(a => a.id === account.id);
    saved.tokens = { ...saved.tokens, access: "access-fresh", refresh: "refresh-fresh", expires: Date.now() + 3600000 };
    files.set("/profile/skink-chatgpt.json", JSON.stringify(data));
    return response(null, 401);
  };
  const service = await ChatGPT.start(() => route);
  const server = instances.at(-1);
  const handle = server.handlers.get("/" + account.id + "/chat/completions");

  const out = [];
  let finish;
  const finished = new Promise(resolve => { finish = resolve; });
  const answer = { status: 200 };
  const headers = { Host: "127.0.0.1:" + server.identity.primaryPort, Authorization: "Bearer " + service.gateway.key };
  handle({ method: "POST", hasHeader: name => name in headers, getHeader: name => headers[name],
    bodyInputStream: new TextEncoder().encode(JSON.stringify({ messages: [{ role: "user", content: "hi" }] })) },
    { setStatusLine: (_, s) => { answer.status = s; }, processAsync() {}, setHeader() {}, finish, bodyOutputStream: out });
  await finished;
  assert.equal(answer.status, 200);
  assert.equal((await ChatGPT.accounts()).find(a => a.id === account.id).refused, false, "the fresh sign-in's tokens aren't marked");
});
