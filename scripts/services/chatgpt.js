/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { randomBytes, createHash, setTimeout } from "./gecko.js";
import { pagePolicy, signInPage } from "../../ui/src/skink/signInPage.mjs";
import { applyRoute, secondsToWait, serveResponses } from "./responses.js";

const { HttpServer } = ChromeUtils.importESModule("chrome://remote/content/server/httpd.sys.mjs");
const issuer = "https://auth.openai.com";
const resource = "https://api.openai.com/v1";
const dynamic = "dynamic_agent_client";
const scopes = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const random = () => randomBytes(32).toString("base64url");
const cipher = () => Cc["@mozilla.org/security/sdr;1"].getService(Ci.nsISecretDecoderRing);
const path = () => PathUtils.join(PathUtils.profileDir, "skink-chatgpt.json");
const decode = s => ChromeUtils.base64URLDecode(s, {padding: "reject"});
const parse = s => JSON.parse(new TextDecoder().decode(decode(s)));

class SignInError extends Error {}

function requireValue(ok, message = "Authorization failed.") {
  if (!ok) throw new SignInError(message);
}

async function step(message, task) {
  try {
    return await task();
  } catch (error) {
    if (error instanceof SignInError || error.name === "BrowserUnavailable") throw error;
    throw new SignInError(message);
  }
}

async function read() {
  if (!await IOUtils.exists(path())) return {accounts: []};
  return JSON.parse(cipher().decryptString(await IOUtils.readUTF8(path())));
}

function accountLabel(accounts, account) {
  // Earlier builds stored the registration number with every email.
  const name = entry => entry.label.replace(/ · \d+$/, "");
  const label = name(account);
  const matches = accounts.filter(entry => name(entry) === label);
  return matches.length === 1 ? label : label + " (account " + (matches.indexOf(account) + 1) + ")";
}

async function save(data, signal) {
  const encrypted = cipher().encryptString(JSON.stringify(data));
  const tmp = await IOUtils.createUniqueFile(PathUtils.profileDir, "chatgpt.tmp", 0o600);
  try {
    await IOUtils.writeUTF8(tmp, encrypted);
    signal?.throwIfAborted();
    await IOUtils.move(tmp, path(), {noOverwrite:false});
  } finally {
    await IOUtils.remove(tmp, {ignoreAbsent:true});
  }
}

// One profile owns the registration file. Serialize rotating refresh tokens and
// account changes, but never hold the lock while waiting for browser consent.
let pending = Promise.resolve();
// A refused sign-in still needs replacing if the profile can't save the mark.
const refused = new Set();
function update(fn, signal) {
  const result = pending.then(async () => {
    const data = await read();
    const previous = signal && JSON.stringify(data);
    const value = await fn(data);
    await save(data, signal);
    if (signal?.aborted) {
      await save(JSON.parse(previous));
      signal.throwIfAborted();
    }
    return value;
  });
  pending = result.catch(() => {});
  return result;
}

// Keep only the fields the picker needs. A missing effort list means one
// option: let the service use its default, not a guessed reasoning level.
const efforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
function listedModels(catalog) {
  requireValue(Array.isArray(catalog?.models), "Unexpected ChatGPT model list.");
  const models = new Map();
  for (const m of catalog.models) {
    if (m?.visibility !== "list" || typeof m.slug !== "string" || !/^[!-~]{1,256}$/.test(m.slug) ||
        m.supports_tools === false || m.supports_function_calling === false || models.has(m.slug)) continue;
    const levels = Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels : [];
    models.set(m.slug, {model:m.slug, name:typeof m.display_name === "string" ? m.display_name.trim() : "",
      levels:efforts.filter(e => levels.some(level => (level?.effort ?? level) === e))});
  }
  return [...models.values()];
}

function stops(account) {
  const models = account.catalog;
  // Prefer a smaller family for routine work, preserving account order
  // within each class. No name or effort is offered unless it was listed.
  const light = models.find(m => /(?:^|-)mini(?:-|$)/i.test(m.model)) ??
    models.find(m => !/(?:^|-)astra(?:-|$)/i.test(m.model)) ?? models[0];
  // List order says nothing about strength. Without a known stronger
  // family, Deep can only mean more effort on the same model.
  const strong = models.find(m => /(?:^|-)astra(?:-|$)/i.test(m.model)) ?? light;
  const choices = [];
  if (light) {
    const add = (stop, {model, name}, effort) => choices.push({stop, model, name, effort});
    const middle = light.levels.includes("medium") ? "medium" : light.levels.find(e => e === "low") ?? light.levels[0];
    const first = light.levels[0];
    // Catalog levels are sorted weakest first. Prefer high without jumping
    // above it unless every listed level is above high.
    const deep = strong.levels.findLast(e => efforts.indexOf(e) <= efforts.indexOf("high")) ?? strong.levels[0];
    if (first !== middle) add("Quick", light, first);
    add("Everyday", light, middle);
    if (strong !== light || deep !== middle) add("Deep", strong, deep);
  }
  const selected = account.stop ?? "Everyday";
  return {choices, selected, missing: !choices.some(c => c.stop === selected)};
}

export const ChatGPT = {
  // One entry for each sign-out under way, {account}, from any window. Nothing
  // more is sent with that account.
  leaving: new Set(),
  fetch: (url, options) => fetch(url, options),
  // `here` opens it in Skink's own window instead.
  open(url, here) {
    if (here) return here(url);
    const external = Cc["@mozilla.org/uriloader/external-protocol-service;1"].getService(Ci.nsIExternalProtocolService);
    const handler = external.getProtocolHandlerInfoFromOS("https", {});
    handler.preferredAction = Ci.nsIHandlerInfo.useSystemDefault;
    try {
      handler.launchWithURI(Services.io.newURI(url));
    } catch {
      throw new DOMException("Cannot launch default browser", "BrowserUnavailable");
    }
  },
  async accounts() {
    const data = await read();
    return data.accounts.map(account => ({
      id: account.id, label: accountLabel(data.accounts, account),
      connected: !!account.tokens, active: data.active === account.id,
      // OpenAI has refused this account's saved tokens since it last signed
      // in: still "connected" (callers that look it up, sign it out, or list
      // it in Settings still find it), but due for a fresh sign-in, not a
      // silent retry.
      refused: !!account.refused || refused.has(account.id),
    }));
  },
  failure(error) {
    return error instanceof SignInError ? error.message : "Check access to saved credentials and try again.";
  },
  async connect(id, signal, here) {
    const host = await update(data => data.host ??= "urn:uuid:" + Services.uuid.generateUUID().toString().slice(1,-1));
    const original = (await read()).accounts.find(a => a.id === id);
    requireValue(!id || original);
    const client = original?.client || dynamic;
    const nonce = random(), state = random(), verifier = random();
    const config = await step("Could not reach OpenAI sign-in.", () => discovery(signal));
    const {code, issued, redirect} = await step("Browser sign-in did not finish.", () =>
      authorize(config, {client, host, state, nonce, verifier, here}, signal));
    const grant = await step("Could not exchange the sign-in code.", () =>
      exchange(config, {grant_type:"authorization_code", code, client_id:issued,
        code_verifier:verifier, redirect_uri:redirect}, signal));
    const claims = await step("Could not verify the identity signature.", () =>
      verify(config, grant.id_token, issued, nonce, signal));
    requireValue(!original || original.subject === claims.sub, "Choose the same ChatGPT account to reconnect.");
    const tokens = credentials(grant);
    const catalog = await step("Could not load ChatGPT models.", () =>
      request(resource + "/models", {headers:{Authorization:"Bearer " + tokens.access}}, signal));
    const models = listedModels(catalog);
    const model = models[0];
    requireValue(model, "ChatGPT listed no available models.");
    const saved = await update(data => {
      signal.throwIfAborted();
      let account = data.accounts.find(a => a.client === issued);
      if (account) requireValue(account.subject === claims.sub && account.id === id);
      else {
        requireValue(!id);
        account = {client:issued, id:random(), subject:claims.sub, label:claims.email || "ChatGPT"};
        data.accounts.push(account);
      }
      account.tokens = tokens;
      account.catalog = models;
      // The original window still uses its own model picker.
      account.model = model.model;
      account.modelName = model.name;
      delete account.refused; // a fresh sign-in is worth trying again
      data.active = account.id;
      return {id:account.id, model:account.model, modelName:account.modelName};
    }, signal);
    refused.delete(saved.id);
    return saved;
  },
  async signOut(id) {
    const leaving = {account:id};
    ChatGPT.leaving.add(leaving);
    return update(async data => {
      const account = data.accounts.find(a => a.id === id);
      requireValue(account?.tokens);
      let revoked = false;
      for (let attempt = 0; attempt < 2 && !revoked; attempt++) {
        try {
          if (attempt) await new Promise(resolve => setTimeout(resolve, 500));
          const config = await discovery();
          const url = config.revocation_endpoint;
          requireValue(new URL(url).origin === issuer);
          const res = await ChatGPT.fetch(url, {method:"POST", redirect:"error", credentials:"omit",
            signal:AbortSignal.timeout(10000), body:new URLSearchParams({client_id:account.client,
              token:account.tokens.refresh, token_type_hint:"refresh_token"})});
          revoked = res.status === 200;
          if (res.status < 500) break;
        } catch {}
      }
      delete account.tokens;
      if (data.active === id) delete data.active;
      return revoked;
    }).finally(() => ChatGPT.leaving.delete(leaving));
  },
  async capabilities(id, refresh = false) {
    const data = await read();
    const account = data.accounts.find(a => a.id === id);
    requireValue(data.active === id && account?.tokens);
    if (!refresh && account.catalog) return stops(account);
    const token = await currentAccess(id);
    let reply;
    try {
      reply = await request(resource + "/models", {headers:{Authorization:"Bearer " + token}});
    } catch (error) {
      // Before the picker, only the saved model was available at startup.
      // Keep that path offline, but never mask a refused or replaced login.
      if (refresh || account.catalog || account.stop || !account.model || [401, 403].includes(error.status)) throw error;
      const latest = await read();
      requireValue(latest.active === id && latest.accounts.some(a => a.id === id && a.tokens?.access === token));
      return stops({catalog:[{model:account.model, name:account.modelName, levels:[]}]});
    }
    const catalog = listedModels(reply);
    return update(latest => {
      const current = latest.accounts.find(a => a.id === id);
      requireValue(latest.active === id && current?.tokens?.access === token);
      current.catalog = catalog;
      return stops(current);
    });
  },
  async chooseStop(id, stop, current = () => true) {
    await ChatGPT.capabilities(id, true);
    return update(data => {
      const account = data.accounts.find(a => a.id === id);
      requireValue(current() && data.active === id && account?.tokens);
      const choice = stops(account).choices.find(c => c.stop === stop);
      requireValue(choice);
      account.stop = stop;
      return choice;
    });
  },
  async models(account) {
    const {active} = await read();
    requireValue(active === account);
    const token = await currentAccess(active);
    const catalog = await request(resource + "/models", {headers:{Authorization:"Bearer " + token}});
    return catalog.models.filter(m => m.visibility === "list" && typeof m.slug === "string" &&
      /^[!-~]{1,256}$/.test(m.slug)).map(m => ({model:m.slug, name:m.display_name?.trim() || m.slug}));
  },
  async start(currentRoute) {
    const data = await read();
    const account = data.accounts.find(a => a.id === data.active);
    requireValue(account?.tokens);
    const service = serveResponses({...account, label:accountLabel(data.accounts, account)}, async (body, signal, turn) => {
      const allowed = () => {
        const route = currentRoute(account.id, turn);
        requireValue(route?.provider === "ChatGPT" && route.account === account.id &&
          ![...ChatGPT.leaving].some(leaving => leaving.account === account.id));
        return route;
      };
      allowed();
      const access = await currentAccess(account.id, signal);
      signal.throwIfAborted();
      applyRoute(body, allowed()); // signing out can have begun meanwhile
      const res = await ChatGPT.fetch(resource + "/responses", {method:"POST", credentials:"omit", redirect:"error", signal,
        headers:{"Content-Type":"application/json", Authorization:"Bearer " + access}, body:JSON.stringify(body)});
      // A late 401 must not undo a new sign-in. Even if saving fails,
      // return the service's original refusal.
      if (res.status === 401) await update(latest => {
        const current = latest.accounts.find(a => a.id === account.id);
        if (current?.tokens?.access === access) {
          refused.add(current.id);
          current.refused = true;
        }
      }).catch(() => {});
      return res;
    });
    try {
      if (!account.port) await update(latest => {
        const current = latest.accounts.find(a => a.id === account.id);
        requireValue(current?.tokens && !current.port);
        current.port = service.port;
      });
      return {...service, account:account.id};
    } catch (error) {
      service.close();
      throw error;
    }
  },
};

async function request(url, options, signal) {
  const timeout = AbortSignal.timeout(20000);
  const res = await ChatGPT.fetch(url, {...options, redirect:"error", credentials:"omit",
    signal:signal ? AbortSignal.any([signal, timeout]) : timeout});
  if (!res.ok) {
    const operation = url === resource + "/models" ? "Model list" : options.method === "POST" ? "Code exchange" : "Sign-in metadata";
    const error = new SignInError(operation + " request failed (HTTP " + res.status + ").");
    if (res.status === 429) error.retryAfter = secondsToWait(res);
    error.status = res.status; // currentAccess reads this for a refused refresh
    throw error;
  }
  return res.json();
}

async function discovery(signal) {
  const config = await request(issuer + "/.well-known/openid-configuration", {}, signal);
  requireValue(config.issuer === issuer);
  for (const key of ["authorization_endpoint","token_endpoint","jwks_uri"])
    requireValue(new URL(config[key]).origin === issuer);
  return config;
}

function authorize(config, {client, host, state, nonce, verifier, here}, signal) {
  signal.throwIfAborted();
  const server = new HttpServer();
  return new Promise((resolve, reject) => {
    const cancel = () => reject(new Error("Sign-in cancelled"));
    signal.addEventListener("abort", cancel, {once:true});
    server.registerPathHandler("/auth/callback", (req, res) => {
      res.setHeader("Cache-Control", "no-store", false);
      res.setHeader("Content-Type", "text/plain; charset=utf-8", false);
      const params = new URLSearchParams(req.queryString);
      if (req.method !== "GET" || req.getHeader("Host") !== "127.0.0.1:" + server.identity.primaryPort ||
          params.getAll("state").length !== 1 || params.get("state") !== state) {
        res.setStatusLine(req.httpVersion, 400, "Invalid callback");
        return;
      }
      const issued = params.get("client_id") || (client === dynamic ? null : client);
      const code = params.get("code");
      const pageNonce = random();
      res.setHeader("Content-Type", "text/html; charset=utf-8", false);
      res.setHeader("Referrer-Policy", "no-referrer", false);
      res.setHeader("Content-Security-Policy", pagePolicy + "; script-src 'nonce-" + pageNonce + "'; frame-ancestors 'none'", false);
      res.write(signInPage(pageNonce));
      if (params.has("error") || !code || !issued || issued === dynamic ||
          (client !== dynamic && issued !== client)) return cancel();
      resolve({code, issued, redirect});
    });
    server.start(-1);
    const redirect = "http://127.0.0.1:" + server.identity.primaryPort + "/auth/callback";
    const url = new URL(config.authorization_endpoint);
    url.search = new URLSearchParams({client_id:client, ext_agent_host_id:host,
      ...(client === dynamic ? {agent_name_hint:"Skink"} : {}), response_type:"code",
      redirect_uri:redirect, scope:scopes, resource, state, nonce,
      code_challenge_method:"S256", code_challenge:createHash("sha256").update(verifier).digest()});
    Promise.resolve(ChatGPT.open(url.href, here)).catch(reject);
  }).finally(() => server.stop(() => {}));
}

function exchange(config, fields, signal) {
  return request(config.token_endpoint, {method:"POST", body:new URLSearchParams({...fields, resource})}, signal);
}

async function verify(config, token, client, nonce, signal) {
  requireValue(typeof token === "string", "Missing identity token.");
  const parts = token.split(".");
  requireValue(parts.length === 3);
  const header = parse(parts[0]);
  requireValue(header.alg === "RS256" && typeof header.kid === "string");
  const {keys} = await request(config.jwks_uri, {}, signal);
  const jwk = keys.find(k => k.kid === header.kid && k.kty === "RSA" && (!k.use || k.use === "sig"));
  const key = await crypto.subtle.importKey("jwk", jwk, {name:"RSASSA-PKCS1-v1_5", hash:"SHA-256"}, false, ["verify"]);
  requireValue(await crypto.subtle.verify(key.algorithm.name, key, decode(parts[2]),
    new TextEncoder().encode(parts[0] + "." + parts[1])), "Invalid identity signature.");
  const claims = parse(parts[1]);
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  requireValue(claims.iss === issuer, "Unexpected identity issuer.");
  requireValue(audiences.length === 1 && audiences[0] === client &&
    (claims.azp === undefined || claims.azp === client), "The sign-in was issued for a different app.");
  requireValue(claims.nonce === nonce, "The response did not match this sign-in attempt.");
  requireValue(Number.isFinite(claims.exp) && claims.exp > Date.now()/1000, "The sign-in expired. Try again.");
  requireValue(typeof claims.sub === "string" && claims.sub, "Missing ChatGPT account identity.");
  return claims;
}

function credentials(grant) {
  requireValue(grant.token_type?.toLowerCase() === "bearer" && grant.access_token && grant.refresh_token &&
    Number.isFinite(grant.expires_in) && grant.expires_in > 0, "Incomplete session credentials.");
  const permissions = new Set(grant.scope?.split(" "));
  requireValue(permissions.has("chatgpt.tokens.use.direct") && permissions.has("resource.invoke"),
    "ChatGPT plan access was not granted.");
  return {access:grant.access_token, refresh:grant.refresh_token, expires:Date.now()+grant.expires_in*1000,
    scope:grant.scope, identity:grant.id_token};
}

async function currentAccess(id, signal) {
  const data = await read();
  const account = data.accounts.find(a => a.id === id);
  requireValue(account?.tokens && data.active === id);
  if (account.tokens.expires > Date.now()+30000) return account.tokens.access;
  let renewalRefused = false;
  const access = await update(async latest => {
    const current = latest.accounts.find(a => a.id === id);
    requireValue(current?.tokens && latest.active === id);
    if (current.tokens.expires <= Date.now()+30000) {
      const config = await discovery(signal);
      let result;
      try {
        result = await exchange(config, {grant_type:"refresh_token", client_id:current.client,
          refresh_token:current.tokens.refresh});
      } catch (error) {
        // Only a refusal of the refresh itself (400 or 401 from the token
        // endpoint) means the sign-in was refused. A 5xx, a network error or
        // an abort says nothing about the sign-in, and must not look like one.
        if (error?.status === 400 || error?.status === 401) {
          renewalRefused = true;
          refused.add(current.id);
          current.refused = true;
          return null; // Commit the mark before reporting the failure.
        }
        // Other refusals of this exchange don't invalidate the sign-in.
        if (error instanceof SignInError) error.refusalStatus = error.status;
        throw error;
      }
      const next = credentials(result);
      next.identity = current.tokens.identity;
      current.tokens = next;
    }
    return current.tokens.access;
  }).catch(error => {
    if (!renewalRefused) throw error;
    return null;
  });
  if (access === null) {
    const error = new SignInError("Authorization failed.");
    error.refusalStatus = 401;
    throw error;
  }
  return access;
}
