/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A thin layer over ui/src/wire/client.ts: `window.electron`'s exact shape
// and behavior for goose's renderer, now built on the one typed
// implementation of the SkinkRequest/SkinkResponse wire instead of
// hand-rolling request/response and pane-event plumbing here. Anything
// below that isn't wire traffic (permissions' localStorage fallback, the
// action-gate wiring at the end) is unchanged.

import { defaultSettings } from "/src/utils/settings.ts";
import { createDomTransport, SkinkWireClient } from "skink-wire";

const client = new SkinkWireClient(createDomTransport(document, window));

// `window.electron.on`/`emit` were never limited to known pane names: any
// pushed event reached any listener registered for its name, and a caller
// could also `emit` one locally onto the same bus. Keep that single bus,
// fed from every pane push the client forwards.
const listeners = new EventTarget();
client.onAny((name, args) => listeners.dispatchEvent(new CustomEvent(name, { detail: args })));

let chatModel;
class AgentSocket extends EventTarget {
  readyState = 0;
  #wire = client.openAgentChannel();
  channel = this.#wire.id;
  constructor() {
    super();
    this.#wire.onMessage((type, text) => this.receive(type, text));
    this.#wire.open().catch(() => this.receive("error"));
  }
  send(text) {
    this.#wire.send(text).catch(() => this.receive("error"));
  }
  receive(type, text) {
    if (type === "open") {
      chatModel = text;
      this.readyState = 1;
    }
    if (type === "message") {
      this.dispatchEvent(new MessageEvent(type, { data: text }));
      return;
    }
    if (type === "close" || type === "error") {
      this.readyState = 3;
    }
    this.dispatchEvent(new Event(type));
  }
  close() {
    this.#wire.close();
    this.receive("close");
  }
}

async function removeDeveloperTools(list, remove) {
  const sensitive = ext => ["developer", "analyze", "computercontroller"].includes(ext.extensionKey);
  for (const id of window.electron.chats) {
    for (const ext of (await list(id)).filter(sensitive)) await remove(id, ext.extensionKey);
    if ((await list(id)).some(sensitive)) throw new Error("Tools still active");
  }
}

const config = Object.freeze(await client.settings.config());
const inactive = () => () => {};
const off = async () => false;
const empty = async () => [];
const notice = text => client.settings.notice(String(text).slice(0, 500));
const policy = await client.permissions.load().catch(() => null);
const permissionKeys = new Map([
  ["goose.pages.alwaysOrigins", "access"],
  ["skink.acting", "acting"],
  ["skink.toolGrants", "tools"],
]);
const permissions = {
  getItem(key) {
    const field = permissionKeys.get(key);
    if (!policy || (field === "acting" && !policy.acting?.ceiling))
      return localStorage.getItem(key);
    return JSON.stringify(policy[field]);
  },
  setItem(key, value) {
    const field = permissionKeys.get(key);
    if (!field || !policy) throw new Error("Skink permissions unavailable");
    policy[field] = JSON.parse(value);
    client.permissions.save(field, policy[field]).catch(() =>
      notice("Skink could not save site permissions. Reopen Skink before continuing."));
  },
};
window.appConfig = { get: key => config[key], getAll: () => ({ ...config }) };
window.electron = {
  gatewayModelName(model) {
    if (chatModel?.slug === model && chatModel?.name) return chatModel.name;
    if (!/^gpt-\d/.test(model)) return model;
    return model.replace(/^gpt-/, "GPT ").replace(/-([a-z])/g, (_, ch) => " " + ch.toUpperCase());
  },
  permissions,
  chatLocalMemory: session => client.providers.chatLocalMemory(session),
  chatModel: session => client.providers.chatModel(session),
  chatModels: (session, provider) => client.providers.chatModels(session, provider),
  selectChatModel: (session, choice) => client.providers.selectChatModel(session, choice),
  hasOtari: () => client.providers.hasOtari(),
  chooseProvider: (provider, account) => client.providers.chooseProvider(provider, account),
  resetProvider: () => client.providers.resetProvider(),
  chatGPTAccounts: () => client.providers.chatGPTAccounts(),
  cancelChatGPT: () => client.providers.cancelChatGPT(),
  signOutChatGPT: id => client.providers.signOutChatGPT(id),
  modelCached: () => client.providers.modelCached(),
  cancelModel: () => client.providers.cancelModel(),
  setupError: () => client.providers.setupError(),
  AgentSocket, removeDeveloperTools, chats: [], currentChat: null,
  platform: /^Mac/.test(navigator.platform) ? "darwin" : /^Win/.test(navigator.platform) ? "win32" : "linux",
  arch: /x86_64|x64|Win64/.test(navigator.userAgent) ? "x64" : "arm64",
  getConfig: () => config, getVersion: () => config.GOOSE_VERSION,
  getAcpConnectionInfo: async () => ({ isManagedBackend: true }),
  // Only the MCP App renderer reads these: the sandbox proxy's address for
  // a site's frames, and its secret, not an ACP server.
  getAcpUrl: site => client.app.appProxy(typeof site === "string" ? site : "").then(proxy => proxy.url),
  getSecretKey: () => client.app.appProxy("").then(proxy => proxy.secret),
  async getSetting(key) {
    const value = await client.settings.get(key);
    if (key === "useSystemTheme" || key === "responseStyle") return value ?? defaultSettings[key];
    return value;
  },
  setSetting: (key, value) => client.settings.set(key, value),
  getIsFullScreen: () => client.app.fullscreen(),
  isAnyWindowFocused: () => client.app.focused(),
  openExternal: url => client.links.open(url),
  showNotification: notice,
  reactReady() { document.documentElement.dataset.skinkReady = "true"; },
  reloadApp() { location.reload(); },
  on(name, handler) {
    // goose's own handler for this one expects Electron's (event, ...args).
    const listener = event => name === "set-view" ? handler(null, ...event.detail) : handler(event.detail);
    listeners.addEventListener(name, listener);
    return () => listeners.removeEventListener(name, listener);
  },
  emit(name, detail) { listeners.dispatchEvent(new CustomEvent(name, { detail })); },
  logInfo() {}, onStartRecipe: inactive,
  onOpenWebLink(handler) {
    const next = () => client.links.requestNext().catch(() => {});
    const off = window.electron.on("incomingLink", async url => {
      try { await handler(url); } finally { next(); }
    });
    next();
    return off;
  },
  localModels: { machineInfo: () => client.app.machine(), ollamaModels: () => client.app.ollama() },
  otari: Object.fromEntries(["searchServers", "connectSearch", "connectChat", "chatServers", "useChatForSearch", "check", "connect", "cancelConnect", "listModels", "probeTools",
    "saved", "keyInfo", "openManage", "disconnect"].map(name =>
      [name, (...args) => client.otariSearch[name](...args)])),
  search: { web: query => client.otariSearch.webSearch(query) },
  memory: {
    ...Object.fromEntries(["getState", "getSettings", "retryInstall", "forget", "adopt", "recallForTurn",
      "retainUserTurn", "retainObserved", "retainInferred", "containsRecalled", "noteTyped",
      "listMaps", "putMap", "deleteMap", "getSiteTool", "putSiteTool", "deleteSiteTool"]
      .map(name => [name, (...args) => client.memory[name](...args)])),
    // Nothing pushes "memory.model" today (see SkinkUIActions.md), so the
    // client has no typed wrapper for it; subscribe through its untyped
    // escape hatch instead, exactly as this used to subscribe through the
    // untyped DOM wire.
    // `window.electron.on`/`emit` are one shared bus (see above): a
    // subscription goose never calls directly, like this one, must go
    // through that same bus too, not straight onto the client's own, so a
    // local `emit` of the same name still reaches it (A1).
    onModelRequest: handler => window.electron.on("memory.model", async ([id, input]) => {
      let text;
      try { text = await handler(input); } catch { text = null; }
      await client.memory.modelResult(id, text);
    }),
  },
  pages: {
    attach: id => client.pages.attach(id),
    setTools: (id, tools) => client.pages.setTools(id, tools),
    onCall: handler => window.electron.on("pages.call", async args => {
      const [session, id, name, callArgs, binding] = args;
      let result;
      try { result = await handler(session, id, name, callArgs, binding); }
      catch { result = {text: "Page tool failed", isError:true}; }
      await client.pages.result(session, id, result);
    }),
    onCancel: handler => window.electron.on("pages.cancel", args => handler(...args)),
  },
  siteRelay: {
    open: (...args) => client.relay.open(...args),
    close: id => client.relay.close(id),
    isOpen: url => client.relay.isOpen(url),
    getToolInfo: (id, name) => client.relay.info(id, name),
    onGate: handler => window.electron.on("relay.gate", async ([gate]) => {
      let answer;
      try { answer = await handler(gate); } catch { answer = {allow:false}; }
      await client.relay.answer(gate.sessionId, gate.requestId, answer);
    }),
    onGateWithdraw: handler => window.electron.on("relay.withdraw", ([id]) => handler(id)),
  },
  webPane: {
    liveTools: config.liveTools,
    live: (session, id) => client.panes.live(session, id),
    onEvent: handler => window.electron.on("pane.event", args => handler(...args)),
    ...Object.fromEntries(["open","close","go","navigate","navigation","place","read","snapshot","targets","prepare","act","point","callTool","cancelTool"]
      .map(name => [name, (...args) => client.panes[name](...args)])),
  },
  getMenuBarIconState: off, getWakelockState: off, getDockIconState: off,
  listFiles: empty, listDirs: empty,
};


// Native chat and voice use the same per-chat question queue as page tools.
const browserQuestions = new Map();
const { askApproval, decide } = await import("/src/acp/actionGate.ts");
window.electron.withdrawApproval = id => browserQuestions.get(id)?.withdraw();
window.electron.approveBrowserAction = async encoded => {
  const { id, session, origin, tool, args, reason } = JSON.parse(encoded);
  if (window.electron.currentChat !== session || !window.electron.agentMayDrivePane(session)) return "no";
  const decision = decide(session, origin, tool, { destructiveHint: !!reason });
  if (decision.kind === "refuse") return "no";
  if (decision.kind === "run") return "automatic";
  const question = askApproval({
    kind: "actions", sessionId: session, origin,
    actions: [{ tool, args, alwaysAsks: reason ? [reason] : [] }],
  });
  browserQuestions.set(id, question);
  const timer = setTimeout(question.withdraw, 90000);
  try {
    return await question.answer;
  } finally {
    clearTimeout(timer);
    browserQuestions.delete(id);
  }
};
