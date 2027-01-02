/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Online providers: the saved sign-ins, the questions Skink asks before
// anything goes to one, and the grant that starting one requires. Both UIs
// use this module. The old UI's questions are Gecko's own prompts, over the
// window. The new UI's are drawn in its window, and SkinkUIHost takes only an
// answer from there: a page or the model can't draw or answer either.

function check(ok) {
  if (!ok) throw new Error("Invalid Skink request");
}

export const OTARI_PREF = "skink.otari.providers";
export const GATEWAY_PREF = "skink.agent.gateway";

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

// The Otari servers signed in for web search, the latest first. One used only
// for chats doesn't count. With any here, searches go to Otari and nowhere
// else, even when they fail: the same rule as the old UI's.
export function searchServers() {
  try {
    return JSON.parse(Services.prefs.getStringPref(OTARI_PREF, "[]"))
      .filter(entry => entry?.[1] && entry[1].provider !== "chat").map(([api]) => api).reverse();
  } catch {
    return [];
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

// Otari's own API moved, and a key saved before that may not work where it is
// now. Then the person hears so and can sign in again; the key stays saved.
export const SIGN_IN_AGAIN = "Otari didn’t accept your saved sign-in. Sign in to Otari again. " +
  "If your account is on Otari’s EU server, use https://eu.api.otari.ai.";
const REFUSED = [401, 403, 421];

function requestApi(api) {
  return ChromeUtils.importESModule("resource:///actors/SkinkServices.sys.mjs").otariRequestApi(api);
}

function signInRefused(api) {
  const error = new Error(SIGN_IN_AGAIN);
  error.name = "SkinkSignInRefused";
  error.api = api;
  return error;
}

// Throws only when a moved sign-in is plainly refused. With no connection, or
// any other answer, the chat goes on and reports its own errors.
export async function checkMovedSignIn(win, api) {
  if (requestApi(api) === api) return;
  const { key } = gatewayCredentials(api);
  const controller = new win.AbortController();
  const timer = win.setTimeout(() => controller.abort(), 5000);
  let status = 0;
  try {
    ({ status } = await fetch(requestApi(api) + "/models", {
      headers: { Authorization: "Bearer " + key }, credentials: "omit",
      redirect: "error", signal: controller.signal,
    }));
  } catch {
    // Not an answer.
  } finally {
    win.clearTimeout(timer);
  }
  if (REFUSED.includes(status)) throw signInRefused(api);
}

// The Otari models Skink takes when nobody chose one, the best first. Raise the
// number with any change to the order, and Skink picks again.
const PREVIOUS = ["mistralai/mistral-large-4", "z-ai/glm-5.3", "deepseek/deepseek-v4.1-flash", "mistralai/mistral-small-4"];
const STOPS = { Quick: "deepseek/deepseek-v4.1-flash-1214", Deep: "moonshotai/kimi-k3.1-pro" };
const PREFERRED = [STOPS.Quick, STOPS.Deep, ...PREVIOUS];
const PICK_VERSION = 3;
// Where one provider offers a model in several ways, the only one Skink takes.
// Bedrock's other name for this one lets any AWS region in the world have it.
const EXACT = { "amazon/ergo-1.0": "bedrock:us.amazon.ergo-1.0" };

// The name to ask for in a model's catalog entry, or null when none will do.
// It's the exact name of one provider's offering, which Otari never swaps for
// another; with the model's plain name, it may use any provider. Only an
// offering marked as zero retention counts, and nothing unclear does.
export function pickOffering(entry, exact = EXACT[entry.id]) {
  const marked = o => o?.zero_data_retention === true && o.provider_filtered === false;
  const offering = entry.offerings.find(o => marked(o) && (!exact || o.selector === exact) &&
    entry.offerings.every(other => other?.selector !== o.selector || marked(other)) &&
    typeof o.provider === "string" && o.provider &&
    typeof o.selector === "string" && /^[!-~]{1,256}$/.test(o.selector) && o.selector.startsWith(o.provider + ":"));
  return offering?.selector ?? null;
}

// {api, model, name, version, checked} for someone who didn't choose a model,
// or null when none of `models` will do. Throws when none is found and the
// server didn't say for one of them who keeps data. The sign-in goes along, so
// the answer counts the account's own provider keys, and only to the server
// that has just listed `models` for it.
// `saved` is the one in use, looked at last.
export async function chooseZeroRetention(win, api, models, saved) {
  const wanted = PREFERRED.filter(id => models.some(m => m.id === id));
  if (models.some(m => m.id === saved) && !wanted.includes(saved)) wanted.push(saved);
  let unknown = false;
  for (const name of wanted) {
    const entry = await catalogEntry(win, api, name);
    const model = entry && pickOffering(entry);
    // Without a version, the next start looks at the better one again.
    if (model) return { api, model, name, version: unknown ? undefined : PICK_VERSION, checked: true };
    unknown ||= !entry;
  }
  check(!unknown);
  return null;
}

export function otariStop(pick) {
  if (!promised(pick.api)) return null;
  return pick.stop ?? (pick.checked && !pick.unmarked && Object.keys(STOPS).find(stop => STOPS[stop] === pick.name)) ?? null;
}

export async function otariStops(win, api, current = () => true) {
  if (!promised(api)) return [];
  const old = pickForWarning();
  const selected = old.api === api && otariStop(old);
  const account = gatewayIdentity(api);
  const models = await gatewayModels(win, api);
  const picks = [];
  // Check the current choice first: don't keep sending to a known lost
  // offering while another catalog request is outstanding.
  const order = Object.keys(STOPS).sort((a, b) => Number(b === selected) - Number(a === selected));
  let unknown = false;
  for (const stop of order) {
    const name = STOPS[stop];
    const listed = models.some(m => m.id === name);
    const entry = listed && await catalogEntry(win, api, name);
    check(current() && gatewayIdentity(api) === account);
    if (listed && !entry) { unknown = true; continue; }
    const exact = entry && stop === selected && pickOffering(entry, old.model);
    const model = exact || (entry && pickOffering(entry));
    const pick = { api, model, name, version: PICK_VERSION, checked: true, stop };
    if (stop === selected && (!exact || old.unmarked)) {
      const latest = savedGateway();
      check(latest.api === api && latest.model === old.model && latest.stop === old.stop);
      // Leave a warning for manual tasks that still use the old offering.
      if (!exact) saveGateway({ ...latest, stop, unmarked: true, anyway: undefined });
      if (model) saveGateway(pick);
    }
    if (model) picks.push(pick);
  }
  check(picks.length || !unknown);
  return picks.sort((a, b) => Number(a.stop === "Deep") - Number(b.stop === "Deep"));
}

// What the server says of one model, or null without a clear answer.
async function catalogEntry(win, api, name) {
  if (!/^[\w.-]+\/[\w.:-]+$/.test(name) || name.split("/").includes("..")) return null;
  const { secret, key } = gatewayCredentials(api);
  const controller = new win.AbortController();
  const timer = win.setTimeout(() => controller.abort(), 15000);
  let entry = null;
  try {
    const response = await fetch(requestApi(api) + "/catalog/models/" + name, {
      headers: { Authorization: "Bearer " + key }, credentials: "omit",
      redirect: "error", signal: controller.signal,
    });
    if (response.ok) entry = await response.json();
  } catch {
    // No answer.
  } finally {
    win.clearTimeout(timer);
  }
  check(savedGateways().get(api)?.secret === secret);
  return entry?.id === name && Array.isArray(entry.offerings) && !JSON.stringify(entry).includes(key) ? entry : null;
}

// Skink's word on who keeps data covers Otari's own two servers. Someone who
// uses another one is asked once whether to, and nothing is checked there.
const OTARI = ["https://api.otari.ai", "https://eu.api.otari.ai"];
const ANYWAY_PREF = "skink.otari.useAnyway";
// Everything Skink says about what an Otari AI stores, for both windows.
export const MAY_STORE = "This AI may store your questions, the pages it reads and what Skink remembers about you.";
const CANT_CHECK = "Skink couldn’t check whether Otari’s AIs store your questions and pages. Try again in a moment.";
export const unsureWords = server => "Skink can’t tell whether the AI at " + server + " stores your questions and pages. Use it anyway?";

function promised(api) {
  const { origin } = new URL(requestApi(api));
  // A check can name a stand-in, with a test data root only.
  return OTARI.includes(origin) || (!!Services.prefs.getStringPref("skink.goose.dataRoot", "") &&
    Services.env.get("SKINK_TEST_OTARI").split(" ").includes(origin));
}

function anyway() {
  try {
    const origins = JSON.parse(Services.prefs.getStringPref(ANYWAY_PREF, "[]"));
    return Array.isArray(origins) ? origins : [];
  } catch {
    return [];
  }
}

// The server's address if the person has yet to say that Skink may use it,
// or null. `origin` is what they typed, before its API's path.
export function unsureServer(origin) {
  const api = origin + "/api/v1";
  const { origin: server } = new URL(requestApi(api));
  return promised(api) || anyway().includes(server) ? null : server;
}

export function useServerAnyway(origin) {
  const server = unsureServer(origin);
  if (server) Services.prefs.setStringPref(ANYWAY_PREF, JSON.stringify([...anyway(), server]));
}

// What saveGateway keeps for someone who chose Otari but no model. It throws
// what the person is told when Skink can't pick one. `anyway` is their yes to
// an AI that may keep what they send, after hearing that none is marked.
export async function pickModel(win, api, anyway) {
  check(!unsureServer(new URL(requestApi(api)).origin));
  const models = await gatewayModels(win, api);
  // The new defaults are for checked offerings, not custom servers or the
  // existing opt-in to a model whose provider may store what it receives.
  const plain = PREVIOUS.find(id => models.some(m => m.id === id)) ?? models[0].id;
  if (!promised(api)) return { api, model: plain };
  const told = message => Object.assign(new Error(message), { name: "SkinkNoModel" });
  const previous = pickForWarning();
  if (previous.api === api && previous.stop && STOPS[previous.stop]) {
    const name = STOPS[previous.stop];
    const entry = models.some(m => m.id === name) && await catalogEntry(win, api, name);
    if (entry === null) throw told(CANT_CHECK);
    const model = entry && (pickOffering(entry, previous.model) || pickOffering(entry));
    if (model) return { api, name, model, stop: previous.stop, version: PICK_VERSION, checked: true };
    // The person chose Otari again. Its picker isn't reachable until setup
    // succeeds, so a vanished stop mustn't prevent a fresh checked pick.
  }
  const pick = await chooseZeroRetention(win, api, models).catch(() => {
    throw told(CANT_CHECK);
  });
  if (!pick && anyway) return { api, model: plain, version: PICK_VERSION, checked: PREFERRED.includes(plain) || undefined, unmarked: true, anyway: true };
  if (!pick) throw Object.assign(told(MAY_STORE), { unmarked: true });
  return pick;
}

// The saved model is always one Skink picked: a model the person chooses is
// kept with its task (saveChatRoute). So a pick is made again if it's from an
// older list or from before there was a check, or if its mark or the model is
// gone. Returns the new one, or null to keep what's saved, noting there if
// nothing is marked. It throws when it can't tell, and can be tried later: no
// answer is never noted as a check.
export async function pickAgain(win, lostMark) {
  // Answering for another conversation's earlier pick doesn't change this
  // one. Compare the pick alone, not its list of outstanding warnings.
  const choice = () => JSON.stringify({ ...savedGateway(), warnings: undefined });
  let before = choice();
  const old = savedGateway();
  const { api, version } = old;
  // One the person has said yes to isn't looked at again with this list, once
  // every model on it has had an answer.
  if (!promised(api) || (old.anyway && version === PICK_VERSION)) return null;
  // Another AI or server may be chosen meanwhile.
  const moved = () => choice() !== before;
  const models = await gatewayModels(win, api);
  const name = old.name ?? old.model;
  let gone = !models.some(m => m.id === name);
  let { checked } = old;
  if (!gone) {
    const entry = await catalogEntry(win, api, name);
    if (entry) checked = true;
    if (version === PICK_VERSION) check(entry);
    gone = !!entry && !pickOffering(entry, old.name && old.model);
    if (version === PICK_VERSION && !gone && !old.unmarked) return null;
  }
  if (moved()) return null;
  if (gone) {
    // The old mark is already gone, even if the next lookup takes a while.
    // Without a version, a yes to this one doesn't end the search.
    saveGateway({ ...old, checked, unmarked: true, version: undefined });
    before = choice();
    lostMark?.();
  }
  if (old.stop) {
    // A deliberate choice can move to another checked offering of that
    // stop, never to a different stop or the unmarked opt-in path.
    const next = STOPS[old.stop];
    if (!next || !models.some(m => m.id === next)) return null;
    const entry = await catalogEntry(win, api, next);
    check(entry);
    const model = pickOffering(entry);
    if (!model || moved()) return null;
    const pick = { api, model, name: next, checked: true, stop: old.stop, version: PICK_VERSION };
    saveGateway(pick);
    return pick;
  }
  const pick = await chooseZeroRetention(win, api, models, name);
  if (moved()) return null;
  if (!pick) {
    saveGateway({ ...old, checked, unmarked: true, version: PICK_VERSION });
    return null;
  }
  saveGateway(pick);
  return pick;
}

// The same server's newest pick, for a message whose route is an earlier one.
// Only for routes that Skink picked: one chosen by hand stays as it is.
export async function newestPick(route, keepChoice = false) {
  if (route.provider === "ChatGPT") {
    const now = await onlineRoute(route);
    return { ...now, effort: route.effort, stop: route.stop };
  }
  // Recheck the account even when the message was queued for an earlier
  // choice. Its own offering's storage warning still applies at send time.
  if (keepChoice) return onlineRoute(route);
  const { api, model, name, stop, unmarked } = savedGateway();
  if (api === route.destination && stop && unmarked) throw Object.assign(new Error(), { name: "SkinkChoiceGone" });
  return onlineRoute(api === route.destination ? { provider: "Otari", destination: api, model, name } : route);
}

export async function gatewayModels(win, api) {
  const { secret, key } = gatewayCredentials(api);
  const controller = new win.AbortController();
  const timer = win.setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(requestApi(api) + "/models", {
      headers: { Authorization: "Bearer " + key }, credentials: "omit",
      redirect: "error", signal: controller.signal,
    });
    if (requestApi(api) !== api && REFUSED.includes(response.status)) throw signInRefused(api);
    if ([401, 403].includes(response.status)) throw new DOMException("The sign-in was refused", "NotAllowedError");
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

// `name` is the model's plain name, when `model` also names a provider.
// `checked`: the server has said, at least once, whether this one is marked.
// `unmarked`: nothing on Otari was found to be marked as keeping nothing, and
// `anyway`: the person said to use this model all the same.
export function saveGateway({ api, model, name, version, checked, unmarked, anyway, stop }) {
  // An explicit conversation may still use an earlier pick. Keep unanswered
  // warnings by server and model until a yes or a fresh mark for that pair.
  let warnings = [];
  try {
    const old = pickForWarning();
    if (Array.isArray(old.warnings)) warnings = old.warnings.filter(Array.isArray);
    if (old.unmarked && !old.anyway) warnings.push([old.api, old.model]);
  } catch {
    // Setup can replace a damaged preference.
  }
  const others = warnings.filter(([at, id]) => at !== api || id !== model);
  // Classic setup can save the same model without checking it.
  if (others.length !== warnings.length && !checked && !anyway) unmarked = true;
  Services.prefs.setStringPref(GATEWAY_PREF, JSON.stringify({ api, model, name, version, checked, unmarked, anyway, stop,
    warnings: others.length ? others : undefined }));
}

// A conversation can use Otari even if the default has always been local.
function pickForWarning() {
  return JSON.parse(Services.prefs.getStringPref(GATEWAY_PREF, "") || "{}");
}

// Whether `route` goes to Skink's own pick, known to be one that may keep what
// it's sent, with no yes to that.
export function mayKeep(route) {
  if (route.provider !== "Otari") return false;
  const { api, model, unmarked, anyway, warnings = [] } = pickForWarning();
  if (api === route.destination && model === route.model) return unmarked === true && anyway !== true;
  return warnings.some(([at, id]) => at === route.destination && id === route.model);
}

// What Skink knows about this actual offering at send time. A yes to use it
// anyway (or the absence of a pending warning) is not proof about retention.
// The caller snapshots these facts in the transcript, not in the saved route.
export function retentionSnapshot(route) {
  if (typeof route.model !== "string" || !route.model) return null;
  if (route.provider === "ChatGPT") {
    return { connection: "ChatGPT", model: route.model, servingProvider: "OpenAI", zeroRetention: "no" };
  }
  if (route.provider !== "Otari") return null;
  const ai = { connection: "Otari", model: route.model, zeroRetention: "unknown" };
  try {
    const { api, model, name, checked, unmarked } = pickForWarning();
    const offering = route.model.match(/^([^:]+):[^:]/);
    if (offering && promised(route.destination) && api === route.destination &&
        model === route.model && name && checked === true && !unmarked) {
      ai.servingProvider = offering[1];
      ai.zeroRetention = "yes";
    }
  } catch {
    // A lost or unreadable mark doesn't make this a checked offering.
  }
  return ai;
}

export function useModelAnyway(route) {
  if (!mayKeep(route)) return;
  const pick = savedGateway();
  if (pick.api === route.destination && pick.model === route.model) saveGateway({ ...pick, anyway: true });
  else {
    pick.warnings = pick.warnings.filter(([at, id]) => at !== route.destination || id !== route.model);
    Services.prefs.setStringPref(GATEWAY_PREF, JSON.stringify(pick));
  }
}

export function confirmChatGPT(win) {
  return Services.prompt.confirm(win, "Use ChatGPT?",
    "Skink will use your ChatGPT plan and send messages, tool definitions and page content the agent reads to OpenAI. " +
    "This choice is saved until you change providers.");
}

// Where a route's messages go now. Its destination stays the address the
// sign-in has, which chats and a yes are kept under.
const serverFor = ({ provider, destination }) => provider === "Otari" ? requestApi(destination) : destination;

export function confirmShare(win, route) {
  return Services.prompt.confirm(win, "Share this conversation?",
    "Switch this chat to " + route.name + " at " + serverFor(route) + "? " +
    "Starting with your next message, Skink will send this chat’s earlier messages and replies, " +
    "including any page content or tool results in them. Replies may include things Skink remembered. " +
    "The new provider also receives tool definitions " +
    "and any page content it reads. Your other chats aren’t sent, but Skink may send things it remembers from them that seem related to what you say. Your sign-ins stay private.");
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
// the new UI, where the choice is made again.
export function grantSavedChoice(target) {
  return grantFor(target);
}

// The new UI's own yeses. One given in the old UI doesn't count here: that UI
// keeps no record that says so.
//
// A route is {provider, destination, account, model, name}, as in the old UI.
const YES_PREF = "skink.next.onlineYes";
const CHAT_ROUTE_PREF = "skink.chatRoute.";

export const LOCAL_ROUTE = Object.freeze({ provider: "Local", model: "local", name: "Local model",
  destination: Services.appinfo.OS === "Darwin" ? "This Mac" : "This device" });

export function sameAccount(a, b) {
  // ChatGPT's destination is a label, and changes when a second account with
  // the same address is added. Its account ID is the account.
  return !!a && !!b && a.provider === b.provider && a.account === b.account &&
    (a.provider !== "Otari" || a.destination === b.destination);
}

// Fills in who `provider` is signed in as now. Throws when nobody is.
export async function onlineRoute({ provider, destination, model, name = model }) {
  check(model === undefined ? provider === "ChatGPT" : typeof model === "string" && /^[!-~]{1,256}$/.test(model));
  if (provider === "Otari") check(typeof name === "string" && /^[!-~]{1,256}$/.test(name));
  if (provider === "Otari") {
    return { provider, destination, account: gatewayIdentity(destination), model, name };
  }
  check(provider === "ChatGPT");
  const { ChatGPT } = ChromeUtils.importESModule("resource:///actors/SkinkServices.sys.mjs");
  const account = (await ChatGPT.accounts()).find(a => a.active && a.connected);
  check(account);
  return { provider, destination: "OpenAI · " + account.label, account: account.id, model, name: model };
}

function stillSignedIn(route) {
  if (route.provider === "Otari") check(gatewayIdentity(route.destination) === route.account);
}

// The grant that startAgent needs, or null without a yes to this provider and
// account. It never asks: choosing the provider in Skink's own window is the
// yes. Only the latest is kept, so another provider, server or sign-in has to
// be chosen again.
export function agreedToUse(route) {
  let yes = null;
  try {
    yes = JSON.parse(Services.prefs.getStringPref(YES_PREF, "null"));
  } catch {
    // Unreadable is not a yes.
  }
  return sameAccount(yes, route) ? grantFor(route) : null;
}

// Records the yes without a question. Only for a provider the person has just
// chosen in Skink's own window, whose screen says where their questions and
// page content go.
export function saveYes(route) {
  stillSignedIn(route);
  const { provider, destination, account } = route;
  Services.prefs.setStringPref(YES_PREF, JSON.stringify({ provider, destination, account }));
}

// The model this conversation was switched to, or null if it never was. Both
// UIs keep it in the same record, so a chat switched to the local model in
// one never goes online in the other. `agreed` is the new UI's own yes; the
// old UI writes the record without it.
export function chatRoute(session) {
  check(typeof session === "string" && session && session.length <= 256);
  const saved = Services.prefs.getStringPref(CHAT_ROUTE_PREF + session, "");
  if (!saved) return null;
  const cipher = Cc["@mozilla.org/security/sdr;1"].getService(Ci.nsISecretDecoderRing);
  const record = JSON.parse(cipher.decryptString(saved));
  check(record.session === session && record.route?.provider);
  return { route: record.route, agreed: record.agreed === true, byDefault: record.byDefault === true };
}

export function forgetChatRoute(session) {
  Services.prefs.clearUserPref(CHAT_ROUTE_PREF + session);
}

// `byDefault`: the conversation wasn't switched. It went to `route` because
// that was the model for everything, so a change of that one moves it too.
export function saveChatRoute(session, route, byDefault = false) {
  const cipher = Cc["@mozilla.org/security/sdr;1"].getService(Ci.nsISecretDecoderRing);
  Services.prefs.setStringPref(CHAT_ROUTE_PREF + session,
    cipher.encryptString(JSON.stringify({ session, route, agreed: true, byDefault })));
}

// Asks before this conversation's earlier messages go to `route`. The local
// model needs no yes: they stay on this computer. `ask` shows the question
// and answers true only for a yes to this very one.
export async function agreeToShare(ask, session, route, byDefault = false) {
  if (route.provider !== "Local") {
    const chosen = agreedToUse(route);
    if (await ask(session, route) !== true) return false;
    // Another provider can be chosen, or the sign-in replaced, while the
    // question is open, here or in another window.
    check(sameAccount(await onlineRoute(route), route));
    if (chosen && !agreedToUse(route)) return false;
  }
  saveChatRoute(session, route, byDefault);
  return true;
}
