/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Connecting to an Otari gateway, as the Skink app does (skink/otari/ in the
// goose fork): find the server, sign in with OAuth and PKCE through a loopback
// redirect, list the models that can call tools (goose needs them), choose
// one, and check it really takes tools. Runs in the parent process, where
// fetch isn't bound by a page's CORS and a loopback listener can exist.

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  HttpServer: "chrome://remote/content/server/httpd.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

// Hosted Otari, run by Mozilla.ai.
export const HOSTED_OTARI = "https://otari.ai";
export const CLIENT_ID = "skink";
const PREFIXES = ["/api/v1", "/v1"];
// The models Skink prefers, best first (the Skink app's otariModels.ts).
const PREFERRED_MODELS = ["mistralai/mistral-large-4", "z-ai/glm-5.3", "deepseek/deepseek-v4.1-flash", "mistralai/mistral-small-4"];
const REQUEST_TIMEOUT_MS = 10_000;
const PROBE_TIMEOUT_MS = 60_000;
export const OAUTH_TIMEOUT_MS = 5 * 60_000;
// Only used to ask the server whether it would start a sign-in. Registered
// loopback redirects may use any port (RFC 8252).
const PROBE_CALLBACK_ORIGIN = "http://localhost:49152";
const CALLBACK_PAGE =
  '<!doctype html><meta charset="utf-8"><title>Skink</title><p style="font-family:system-ui;margin:3em">You can close this page and go back to Skink.</p>';

export function endpoints(origin, prefix) {
  const api = `${origin}${prefix}`;
  return {
    api,
    models: `${api}/models`,
    chatCompletions: `${api}/chat/completions`,
    authorize: `${api}/oauth/apps/authorize`,
    token: `${api}/oauth/apps/token`,
  };
}

/** The name Skink saves an Otari under: a remote one is named for its host. */
export function providerName(origin) {
  const { hostname } = new URL(origin);
  return ["localhost", "127.0.0.1", "[::1]"].includes(hostname) ? "Otari" : `Otari (${hostname})`;
}

function timeoutSignal(ms) {
  const controller = new AbortController();
  lazy.setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

function otariFetch(url, init, ms) {
  return fetch(url, { ...init, redirect: "error", signal: timeoutSignal(ms) });
}

const base64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const randomString = n => base64url(crypto.getRandomValues(new Uint8Array(n)));

async function pkcePair() {
  const verifier = randomString(48);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(new Uint8Array(digest)) };
}

function authorizeUrl(ep, { clientId, redirectUri, state, challenge }) {
  const url = new URL(ep.authorize);
  url.search = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: redirectUri,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  return url.toString();
}

/**
 * Looks for Otari's API at `origin`. A 401 counts as found: the server is
 * there and wants a key.
 *
 * @returns {Promise<{prefix: string}|null>}
 */
export async function detect(origin) {
  for (const prefix of PREFIXES) {
    let response;
    try {
      response = await otariFetch(endpoints(origin, prefix).models, {}, REQUEST_TIMEOUT_MS);
    } catch (e) {
      return null;
    }
    if (response.ok || response.status === 401 || response.status === 403) {
      return { prefix };
    }
  }
  return null;
}

/**
 * Otari answers a request it would accept with a redirect to its consent
 * page, and anything else with an error, so only a redirect counts. Nothing
 * is granted without the user's consent, which this never reaches.
 */
async function authorizeAccepts(ep, clientId, redirectUri) {
  try {
    const { challenge } = await pkcePair();
    const response = await fetch(authorizeUrl(ep, { clientId, redirectUri, state: randomString(24), challenge }), {
      redirect: "manual",
      signal: timeoutSignal(REQUEST_TIMEOUT_MS),
    });
    return response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400);
  } catch (e) {
    return false;
  }
}

/**
 * How Skink can sign in here: with its registered client ID, as an open app
 * whose client ID is its callback origin, or not at all (older servers).
 *
 * @returns {Promise<"registered"|"open"|"none">}
 */
export async function signInMode(ep) {
  const probeRedirect = `${PROBE_CALLBACK_ORIGIN}/`;
  if (await authorizeAccepts(ep, CLIENT_ID, probeRedirect)) {
    return "registered";
  }
  if (await authorizeAccepts(ep, PROBE_CALLBACK_ORIGIN, probeRedirect)) {
    return "open";
  }
  return "none";
}

/**
 * OAuth 2 authorization code with S256 PKCE. The redirect lands on a listener
 * on 127.0.0.1 that only takes a request carrying the state it issued; httpd
 * refuses any Host but its own, which stops DNS rebinding. A callback naming
 * a different issuer (RFC 9207) ends the sign-in. Otari returns a long-lived
 * key with no refresh token.
 *
 * @param {object} options
 * @param {object} options.ep  endpoints()
 * @param {"registered"|"open"} options.mode
 * @param {(url: string) => any} options.open  shows the sign-in page
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{ok: true, key: string} | {ok: false, reason: string}>}
 */
export async function signIn({ ep, mode, open, signal, timeoutMs = OAUTH_TIMEOUT_MS }) {
  const { verifier, challenge } = await pkcePair();
  const issuer = new URL(ep.authorize).origin;
  const state = randomString(24);
  let settle;
  const callback = new Promise(resolve => (settle = resolve));
  const server = new lazy.HttpServer();
  server.registerPathHandler("/", (request, response) => {
    const params = new URLSearchParams(request.queryString);
    if (params.get("state") !== state) {
      response.setStatusLine(request.httpVersion, 400, "Bad Request");
      return;
    }
    response.setHeader("Content-Type", "text/html; charset=utf-8", false);
    response.write(CALLBACK_PAGE);
    const issuers = params.getAll("iss");
    const code = params.get("code");
    const error = params.get("error");
    if (issuers.length > 1 || (issuers.length === 1 && issuers[0] !== issuer)) {
      settle({ ok: false, reason: "error" });
    } else if (error === "access_denied") {
      settle({ ok: false, reason: "cancelled" });
    } else if (error || !code) {
      settle({ ok: false, reason: "denied" });
    } else {
      settle({ code });
    }
  });
  const timer = lazy.setTimeout(() => settle({ ok: false, reason: "timeout" }), timeoutMs);
  const onAbort = () => settle({ ok: false, reason: "cancelled" });
  signal?.addEventListener("abort", onAbort);
  try {
    server.start(-1);
    const callbackOrigin = `http://localhost:${server.identity.primaryPort}`;
    const redirectUri = `${callbackOrigin}/`;
    const clientId = mode === "registered" ? CLIENT_ID : callbackOrigin;
    await open(authorizeUrl(ep, { clientId, redirectUri, state, challenge }));
    const outcome = await callback;
    if (!outcome.code) {
      return outcome;
    }
    const exchanged = await exchangeCode(ep, { clientId, code: outcome.code, verifier, redirectUri });
    return signal?.aborted ? { ok: false, reason: "cancelled" } : exchanged;
  } catch (e) {
    console.error("Skink: signing in to Otari failed:", e);
    return { ok: false, reason: "error" };
  } finally {
    lazy.clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    await new Promise(resolve => server.stop(resolve));
  }
}

async function exchangeCode(ep, { clientId, code, verifier, redirectUri }) {
  try {
    const response = await otariFetch(
      ep.token,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier, redirect_uri: redirectUri }).toString(),
      },
      REQUEST_TIMEOUT_MS
    );
    if (!response.ok) {
      return { ok: false, reason: "token" };
    }
    const body = await response.json();
    if (typeof body.access_token !== "string" || !body.access_token) {
      return { ok: false, reason: "token" };
    }
    return { ok: true, key: body.access_token };
  } catch (e) {
    return { ok: false, reason: "token" };
  }
}

/**
 * Models that chat and can call tools. Older Otari releases describe neither,
 * and those models are kept; the tool probe still checks the chosen one.
 *
 * @returns {Promise<{ok: true, models: string[]} | {ok: false, reason: "unauthorized"|"error"}>}
 */
export async function listModels(ep, key) {
  try {
    const response = await otariFetch(ep.models, { headers: { authorization: `Bearer ${key}` } }, REQUEST_TIMEOUT_MS);
    if (response.status === 401 || response.status === 403) {
      return { ok: false, reason: "unauthorized" };
    }
    if (!response.ok) {
      return { ok: false, reason: "error" };
    }
    const { data = [] } = await response.json();
    const chatsWithTools = m =>
      (m.type === undefined || m.type === null || m.type === "chat") &&
      (!Array.isArray(m.supported_parameters) || m.supported_parameters.includes("tools"));
    return { ok: true, models: data.filter(chatsWithTools).map(m => m.id).filter(id => typeof id === "string" && id) };
  } catch (e) {
    return { ok: false, reason: "error" };
  }
}

/** The first preferred model on offer, otherwise the first one listed. */
export function pickModel(models) {
  return PREFERRED_MODELS.find(m => models.includes(m)) ?? models[0];
}

async function probeCompletion(ep, key, model, withTools) {
  const response = await otariFetch(
    ep.chatCompletions,
    {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "Reply with OK." }],
        max_tokens: 16,
        stream: false,
        ...(withTools
          ? { tools: [{ type: "function", function: { name: "get_current_time", description: "Returns the current time.", parameters: { type: "object", properties: {} } } }] }
          : {}),
      }),
    },
    PROBE_TIMEOUT_MS
  );
  return response.status;
}

/**
 * Sends one request offering a tool. If that's refused for a reason other
 * than the key or load, the same request without the tool tells a model that
 * can't take tools apart from a server that's failing.
 *
 * @returns {Promise<"supported"|"unsupported"|"unauthorized"|"error">}
 */
export async function probeTools(ep, key, model) {
  try {
    const withTools = await probeCompletion(ep, key, model, true);
    if (withTools >= 200 && withTools < 300) {
      return "supported";
    }
    if (withTools === 401 || withTools === 403) {
      return "unauthorized";
    }
    if (withTools === 408 || withTools === 429 || withTools >= 500) {
      return "error";
    }
    const without = await probeCompletion(ep, key, model, false);
    return without >= 200 && without < 300 ? "unsupported" : "error";
  } catch (e) {
    return "error";
  }
}
