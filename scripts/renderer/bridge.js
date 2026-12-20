/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { defaultSettings } from "/src/utils/settings.ts";

let next = 0;
const pending = new Map();
const sockets = new Map();
function request(action, ...args) {
  return new Promise((resolve, reject) => {
    const id = ++next;
    pending.set(id, { resolve, reject });
    document.dispatchEvent(new CustomEvent("SkinkRequest", {
      bubbles: true, detail: JSON.stringify({ id, action, args }),
    }));
  });
}

window.addEventListener("SkinkResponse", event => {
  const message = JSON.parse(event.detail);
  if (message.pane) {
    listeners.dispatchEvent(new CustomEvent(message.pane, {detail:message.args}));
    return;
  }
  const { id, result, error, channel, type, text } = message;
  if (channel) {
    sockets.get(channel)?.receive(type, text);
    return;
  }
  const call = pending.get(id);
  pending.delete(id);
  if (error) call?.reject(new Error(error));
  else call?.resolve(result);
});

let chatModel;
class AgentSocket extends EventTarget {
  readyState = 0;
  channel = ++next;
  constructor() {
    super();
    sockets.set(this.channel, this);
    request("open", this.channel).catch(() => this.receive("error"));
  }
  send(text) {
    request("send", this.channel, text).catch(() => this.receive("error"));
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
      sockets.delete(this.channel);
    }
    this.dispatchEvent(new Event(type));
  }
  close() {
    request("close", this.channel);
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

const config = Object.freeze(await request("config"));
const listeners = new EventTarget();
const inactive = () => () => {};
const off = async () => false;
const empty = async () => [];
const notice = text => request("notice", String(text).slice(0, 500));
const policy = await request("permissions.load").catch(() => null);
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
    request("permissions.save", field, policy[field]).catch(() =>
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
  chatLocalMemory: session => request("chatLocalMemory", session),
  chatModel: session => request("chatModel", session),
  chatModels: (session, provider) => request("chatModels", session, provider),
  selectChatModel: (session, choice) => request("selectChatModel", session, choice),
  hasOtari: () => request("hasOtari"),
  chooseProvider: (provider, account) => request("chooseProvider", provider, account),
  chatGPTAccounts: () => request("chatGPTAccounts"),
  cancelChatGPT: () => request("cancelChatGPT"),
  signOutChatGPT: id => request("signOutChatGPT", id),
  modelCached: () => request("modelCached"),
  cancelModel: () => request("cancelModel"),
  setupError: () => request("setupError"),
  AgentSocket, removeDeveloperTools, chats: [], currentChat: null,
  platform: /^Mac/.test(navigator.platform) ? "darwin" : /^Win/.test(navigator.platform) ? "win32" : "linux",
  arch: /x86_64|x64|Win64/.test(navigator.userAgent) ? "x64" : "arm64",
  getConfig: () => config, getVersion: () => config.GOOSE_VERSION,
  getAcpConnectionInfo: async () => ({ isManagedBackend: true }),
  // Only the MCP App renderer reads these: the sandbox proxy's address for
  // a site's frames, and its secret, not an ACP server.
  getAcpUrl: site => request("appProxy", typeof site === "string" ? site : "").then(proxy => proxy.url),
  getSecretKey: () => request("appProxy", "").then(proxy => proxy.secret),
  async getSetting(key) {
    const value = await request("get", key);
    if (key === "useSystemTheme" || key === "responseStyle") return value ?? defaultSettings[key];
    return value;
  },
  setSetting: (key, value) => request("set", key, value),
  getIsFullScreen: () => request("fullscreen"),
  isAnyWindowFocused: () => request("focused"),
  openExternal: url => request("link", url),
  showNotification: notice,
  reactReady() { document.documentElement.dataset.skinkReady = "true"; },
  reloadApp() { location.reload(); },
  on(name, handler) {
    const listener = event => handler(event.detail);
    listeners.addEventListener(name, listener);
    return () => listeners.removeEventListener(name, listener);
  },
  emit(name, detail) { listeners.dispatchEvent(new CustomEvent(name, { detail })); },
  logInfo() {}, onStartRecipe: inactive,
  onOpenWebLink(handler) {
    const next = () => request("nextLink").catch(() => {});
    const off = window.electron.on("incomingLink", async url => {
      try { await handler(url); } finally { next(); }
    });
    next();
    return off;
  },
  localModels: { machineInfo: () => request("machine"), ollamaModels: () => request("ollama") },
  otari: Object.fromEntries(["searchServers", "connectSearch", "connectChat", "chatServers", "useChatForSearch", "check", "connect", "cancelConnect", "listModels", "probeTools",
    "saved", "keyInfo", "openManage", "disconnect"].map(name =>
      [name, (...args) => request("otari." + name, ...args)])),
  search: { web: query => request("search.web", query) },
  memory: {
    ...Object.fromEntries(["getState", "getSettings", "retryInstall", "forget", "adopt", "recallForTurn",
      "retainUserTurn", "retainObserved", "retainInferred", "containsRecalled", "noteTyped",
      "listMaps", "putMap", "deleteMap", "getSiteTool", "putSiteTool", "deleteSiteTool"]
      .map(name => [name, (...args) => request("memory." + name, ...args)])),
    onModelRequest: handler => window.electron.on("memory.model", async ([id, input]) => {
      let text;
      try { text = await handler(input); } catch { text = null; }
      await request("memory.modelResult", id, text);
    }),
  },
  pages: {
    attach: id => request("pages.attach", id),
    setTools: (id, tools) => request("pages.tools", id, tools),
    onCall: handler => window.electron.on("pages.call", async args => {
      let result;
      try { result = await handler(...args); }
      catch { result = {text: "Page tool failed", isError:true}; }
      await request("pages.result", args[0], args[1], result);
    }),
    onCancel: handler => window.electron.on("pages.cancel", args => handler(...args)),
  },
  siteRelay: {
    open: (...args) => request("relay.open", ...args),
    close: id => request("relay.close", id),
    isOpen: url => request("relay.active", url),
    getToolInfo: (id, name) => request("relay.info", id, name),
    onGate: handler => window.electron.on("relay.gate", async ([gate]) => {
      let answer;
      try { answer = await handler(gate); } catch { answer = {allow:false}; }
      await request("relay.answer", gate.sessionId, gate.requestId, answer);
    }),
    onGateWithdraw: handler => window.electron.on("relay.withdraw", ([id]) => handler(id)),
  },
  webPane: {
    liveTools: config.liveTools,
    live: (session, id) => request("pane.live", session, id),
    onEvent: handler => window.electron.on("pane.event", args => handler(...args)),
    ...Object.fromEntries(["open","close","go","navigate","navigation","place","read","snapshot","targets","prepare","act","point","callTool","cancelTool"]
      .map(name => [name, (...args) => request("pane." + name, ...args)])),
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
