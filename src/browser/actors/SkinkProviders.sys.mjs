/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Online providers: the saved sign-ins, the questions Skink asks before
// anything goes to one, and the grant that starting one requires. Both UIs
// use this module. The questions are Gecko's own prompts, over the window:
// a page or the model can't draw or answer them.

function check(ok) {
  if (!ok) throw new Error("Invalid Skink request");
}

export const OTARI_PREF = "skink.otari.providers";
const GATEWAY_PREF = "skink.agent.gateway";

// Read the encrypted records owned by the Otari sign-in service.
export function savedGateways() {
  try {
    const records = new Map(JSON.parse(Services.prefs.getStringPref(OTARI_PREF, "[]")));
    const endpoint = /^(https:\/\/[a-zA-Z0-9.-]+|https?:\/\/(127\.0\.0\.1|localhost|\[::1\]))(:[0-9]{1,5})?\/(api\/)?v1$/;
    return new Map([...records].filter(([api, record]) =>
      typeof api === "string" && api.length <= 512 && endpoint.test(api) &&
      URL.canParse(api) && new URL(api).href === api && record?.secret));
  } catch {
    return new Map();
  }
}

// A replacement sign-in at the same URL needs its own sharing decision.
export function gatewayIdentity(api) {
  const secret = savedGateways().get(api)?.secret;
  check(secret);
  const hash = Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash);
  hash.init(hash.SHA256);
  const bytes = new TextEncoder().encode(secret);
  hash.update(bytes, bytes.length);
  return hash.finish(true);
}

export function gatewayCredentials(api) {
  const secret = savedGateways().get(api)?.secret;
  check(secret);
  const cipher = Cc["@mozilla.org/security/sdr;1"].getService(Ci.nsISecretDecoderRing);
  const saved = JSON.parse(cipher.decryptString(secret));
  check(saved.api === api && typeof saved.key === "string" && /^[!-~]+$/.test(saved.key));
  return { secret, key: saved.key };
}

export async function chooseGateway(win) {
  const apis = [...savedGateways().keys()];
  check(apis.length);
  const index = { value: 0 };
  if (apis.length > 1 && !Services.prompt.select(win, "Choose Otari server",
    "Which server should handle your chats?", apis, index)) return null;
  const api = apis[index.value];
  if (!Services.prompt.confirm(win, "Use Otari?",
    "Skink will send messages, tool definitions and page content the agent reads to " +
    api + " using your Otari sign-in. This choice is saved until you change providers.")) return null;
  const models = await gatewayModels(win, api);
  const model = models.find(m => m.id === "mistralai/mistral-large-4") || models[0];
  return { api, model: model.id };
}

export async function gatewayModels(win, api) {
  const { secret, key } = gatewayCredentials(api);
  const controller = new win.AbortController();
  const timer = win.setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(api + "/models", {
      headers: { Authorization: "Bearer " + key }, credentials: "omit",
      redirect: "error", signal: controller.signal,
    });
    check(response.ok);
    const { data } = await response.json();
    const models = data.filter(m => typeof m?.id === "string" && !m.id.includes(key) && /^[!-~]{1,256}$/.test(m.id) &&
      (m.type == null || m.type === "chat") &&
      (m.supported_parameters == null || m.supported_parameters.includes("tools")));
    check(models.length && savedGateways().get(api)?.secret === secret);
    return models;
  } finally {
    win.clearTimeout(timer);
  }
}

export function savedGateway() {
  return JSON.parse(Services.prefs.getStringPref(GATEWAY_PREF));
}

export function saveGateway({ api, model }) {
  Services.prefs.setStringPref(GATEWAY_PREF, JSON.stringify({ api, model }));
}

export function confirmChatGPT(win) {
  return Services.prompt.confirm(win, "Use ChatGPT?",
    "Skink will use your ChatGPT plan and send messages, tool definitions and page content the agent reads to OpenAI. " +
    "This choice is saved until you change providers.");
}

export function confirmShare(win, { name, destination }) {
  return Services.prompt.confirm(win, "Share this conversation?",
    "Switch this chat to " + name + " at " + destination + "? " +
    "Starting with your next message, Skink will send this chat’s earlier messages and replies, " +
    "including any page content or tool results in them. The new provider also receives tool definitions " +
    "and any page content it reads. Other chats, saved memories and credentials stay private.");
}

// Proof of a yes. Only this module can make one, so startAgent can refuse an
// online start that nobody agreed to.
const grants = new WeakSet();

function grantFor({ provider, destination, account }) {
  check(provider && account);
  const grant = Object.freeze({ provider, destination, account });
  grants.add(grant);
  return grant;
}

export function checkGrant(grant) {
  check(grants.has(grant));
  if (grant.provider === "Otari") check(gatewayIdentity(grant.destination) === grant.account);
}

// For the old UI only. It saves a choice of provider only after a yes, so
// there the choice its document was opened with is the yes. It isn't one for
// the new UI, which asks for itself.
export function grantSavedChoice(target) {
  return grantFor(target);
}
