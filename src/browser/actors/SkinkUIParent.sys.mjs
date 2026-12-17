/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Subprocess } from "resource://gre/modules/Subprocess.sys.mjs";
import { SkinkAgent } from "resource:///actors/SkinkAgent.sys.mjs";

const DOCUMENT = "resource://skink-ui/index.html";
const SETTINGS = {
  showPricing: "boolean",
  showThinking: "boolean", useSystemTheme: "boolean", theme: "string",
  language: "string", responseStyle: "string", recentModels: "array",
  seenAnnouncementIds: "array",
};

const METHODS = new Set([
  "initialize", "session/new", "session/load", "session/list", "session/prompt",
  "session/cancel", "session/set_config_option", "session/set_mode", "session/set_model",
  "session/resume", "session/close", "session/delete",
  ...[
    "session/extensions/list", "session/extensions/remove", "session/extensions/add",
    "session/system-prompt/set", "session/info", "session/rename", "session/archive",
    "session/unarchive", "session/live-voice/availability", "session/conversation/truncate",
    "config/read", "config/read-all", "config/upsert", "config/extensions/list",
    "config/extensions/add", "config/extensions/set-enabled", "defaults/read", "defaults/save",
    "defaults/clear", "preferences/read", "preferences/save", "providers/list",
    "providers/canonical-model-info", "providers/supported-models/list", "providers/catalog/list",
    "providers/setup/catalog/list", "providers/catalog/template", "providers/readiness/check",
    "providers/config/read", "providers/config/save", "providers/config/authenticate",
    "providers/config/status", "providers/custom/create", "providers/inventory/refresh",
    "local-inference/models/list", "local-inference/models/download",
    "local-inference/models/download/progress", "local-inference/models/download/cancel",
    "tools/list", "slash-commands/list", "agent-mentions/list",
  ].map(name => "_goose/unstable/" + name),
]);

function check(ok) {
  if (!ok) throw new Error("Invalid Skink request");
}

function paths() {
  const testRoot = Services.prefs.getStringPref("skink.goose.dataRoot", "");
  const home = Services.dirsvc.get("Home", Ci.nsIFile).path;
  const dir = testRoot ? PathUtils.join(testRoot, "service") :
    Services.env.get("SKINK_AGENT_SERVICE_DIR") || PathUtils.join(home, "Library", "Application Support", "Skink");
  return { testRoot, dir, home, cwd: PathUtils.join(dir, "workspace") };
}

async function probeAgent(port) {
  const probe = new XMLHttpRequest();
  probe.open("GET", "https://127.0.0.1:" + port + "/status");
  probe.channel.QueryInterface(Ci.nsIHttpChannel).redirectionLimit = 0;
  probe.timeout = 4000;
  await new Promise(resolve => { probe.onloadend = resolve; probe.send(); });
  return { cert: probe.channel?.securityInfo?.serverCert, status: probe.status };
}

async function startAgent() {
  const { home, dir, testRoot, cwd } = paths();
  await IOUtils.makeDirectory(cwd, { permissions: 0o700 });
  const bin = PathUtils.join(Services.dirsvc.get("GreD", Ci.nsIFile).path, "bin");
  const proc = await Subprocess.call({
    command: Services.prefs.getStringPref("skink.goose.path", PathUtils.join(bin, "skink")),
    arguments: ["start"],
    environment: {
      HOME: testRoot || home, PATH: bin + ":/usr/bin:/bin:/usr/sbin:/sbin",
      SKINK_AGENT_SERVICE_DIR: dir, GOOSE_LOCAL_THINKING_BUDGET: "2048",
      ...(testRoot ? {
        SKINK_AGENT_SERVICE_GOOSE_PATH_ROOT: testRoot,
        GOOSE_DISABLE_KEYRING: "1", HF_HOME: PathUtils.join(testRoot, "huggingface"),
      } : {}),
    },
  });
  check((await proc.wait()).exitCode === 0);
  const data = await IOUtils.readJSON(PathUtils.join(dir, "agent-service.json"));
  const url = new URL(data.acpUrl);
  check(data.version === 1 && /^[a-f0-9]{64}$/.test(data.secret) &&
    url.port && data.acpUrl === "wss://127.0.0.1:" + url.port + "/acp?token=" + data.secret);
  // Opening a modal dialog during startup can interrupt the unauthenticated
  // probe before TLS completes. Never retry a certificate that fails the pin.
  let { cert, status } = await probeAgent(url.port);
  if (!cert) {
    const { setTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
    await new Promise(resolve => setTimeout(resolve, 1000));
    ({ cert, status } = await probeAgent(url.port));
  }
  const normalize = value => value.replaceAll(":", "").toUpperCase();
  check(cert && normalize(cert.sha256Fingerprint) === normalize(data.certFingerprint));
  if (status !== 200) {
    Cc["@mozilla.org/security/certoverride;1"].getService(Ci.nsICertOverrideService)
      .rememberValidityOverride(url.hostname, Number(url.port), {}, cert, true);
  }
  return data.acpUrl;
}

export class SkinkUIParent extends JSWindowActorParent {
  sessionQueries = new Map();
  directories = new Map();

  window() {
    const bc = this.browsingContext;
    const win = bc.topChromeWindow;
    const browser = win?.document.getElementById("chat");
    check(bc === bc.top && bc.currentWindowGlobal === this.manager &&
      this.manager.documentURI.specIgnoringRef === DOCUMENT &&
      this.manager.documentPrincipal.originNoSuffix === "resource://skink-ui" &&
      !this.manager.documentPrincipal.isSystemPrincipal &&
      win?.document.documentURI === "chrome://browser/content/skink/skink.xhtml" &&
      browser?.browsingContext === bc);
    return win;
  }

  didDestroy() {
    this.disconnect();
  }

  disconnect() {
    this.sessionQueries.clear();
    this.directories.clear();
    this.channel = null;
    const socket = this.socket;
    this.socket = null;
    socket?.close(1000, "");
  }

  allows(method, params) {
    if (!METHODS.has(method)) return false;
    const bundled = ext => ["builtin", "platform"].includes(ext?.type) &&
      ["developer", "analyze", "tutorial", "memory", "autovisualiser", "computercontroller"].includes(ext.name);
    if (method === "session/load" || method === "session/resume") {
      if (!params.cwd || params.cwd !== this.directories.get(params.sessionId)) return false;
    } else if (params.cwd !== undefined && params.cwd !== paths().cwd) {
      return false;
    }
    if (params.mcpServers !== undefined && (!Array.isArray(params.mcpServers) || params.mcpServers.length)) return false;
    if (method === "session/new") {
      if (params.cwd !== paths().cwd) return false;
      const meta = params._meta ?? {};
      if (Object.keys(meta).some(key => !["client", "enabledExtensions"].includes(key))) return false;
      if (!Array.isArray(meta.enabledExtensions) || !meta.enabledExtensions.every(
        ext => bundled(ext) && ["developer", "analyze"].includes(ext.name)
      )) return false;
    }
    if (method.endsWith("/extensions/add")) return bundled(params.extension);
    if (method.endsWith("/extensions/set-enabled")) return ["developer", "analyze"].includes(params.configKey);
    if (method === "_goose/unstable/config/read") {
      return !params.isSecret && ["voice_dictation_provider", "GOOSE_PROVIDER", "GOOSE_MODEL", "SKINK_DEVELOPER_MODE"].includes(params.key);
    }
    if (method === "_goose/unstable/config/upsert") {
      return !params.isSecret && typeof params.value === "boolean" &&
        ["SKINK_DEVELOPER_MODE", "GOOSE_TELEMETRY_ENABLED"].includes(params.key);
    }
    return true;
  }

  async receiveMessage(message) {
    try {
      return { result: await this.handleRequest(message) };
    } catch {
      if (message.data?.action === "open") {
        SkinkAgent.emit({ text: "Could not connect to the Skink agent. Try reopening Skink." });
      }
      return { error: "Skink could not complete this request" };
    }
  }

  async handleRequest({ name, data }) {
    if (name === "Disconnect") return this.disconnect();
    const win = this.window();
    check(name === "Request" && Array.isArray(data.args));
    const { action, args: [key, value] } = data;
    switch (action) {
      case "config":
        return { GOOSE_VERSION: Services.appinfo.version, GOOSE_WORKING_DIR: paths().cwd };
      case "ollama": {
        const get = async path => {
          const res = await win.fetch("http://127.0.0.1:11434/api/" + path, {
            signal: win.AbortSignal.timeout(1000), redirect: "error", credentials: "omit",
          });
          return res.ok ? res.json() : null;
        };
        try {
          if (typeof (await get("version"))?.version !== "string") return [];
          return (await get("tags")).models.map(m => m.name).filter(n => typeof n === "string");
        } catch { return []; }
      }
      case "machine":
        return { platform: "darwin", arch: "arm64", totalMemoryBytes: Services.sysinfo.getProperty("memsize"),
          freeDiskBytes: Services.dirsvc.get("ProfD", Ci.nsIFile).diskSpaceAvailable };
      case "fullscreen": return win.fullScreen;
      case "focused": return win.document.hasFocus();
      case "link": {
        check(typeof key === "string" && key.length < 8192);
        const url = new URL(key);
        check(["https:", "http:"].includes(url.protocol) && !url.username && !url.password);
        SkinkAgent.openLink(url.href);
        return { ok: true };
      }
      case "notice":
        check(typeof key === "string" && key.length <= 500);
        SkinkAgent.emit({ text: key });
        return;
      case "get":
      case "set": {
        check(typeof key === "string");
        if (!Object.hasOwn(SETTINGS, key) && action === "get") return undefined;
        check(Object.hasOwn(SETTINGS, key));
        const pref = "skink.ui." + key;
        if (action === "set") {
          check((Array.isArray(value) ? "array" : typeof value) === SETTINGS[key] &&
            JSON.stringify(value).length <= 16384);
          Services.prefs.setStringPref(pref, JSON.stringify(value));
        }
        const stored = Services.prefs.getStringPref(pref, "");
        return stored ? JSON.parse(stored) : undefined;
      }
      case "open": {
        check(Number.isSafeInteger(key));
        this.disconnect();
        this.channel = key;
        const url = await startAgent();
        this.window();
        check(this.channel === key);
        // DOM WebSocket includes the credential-bearing URL in console errors.
        const socket = Cc["@mozilla.org/network/protocol;1?name=wss"]
          .getService(Ci.nsIWebSocketProtocolHandler).newWebSocketChannel();
        socket.initLoadInfo(null, Services.scriptSecurityManager.getSystemPrincipal(), null,
          Ci.nsILoadInfo.SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL, Ci.nsIContentPolicy.TYPE_WEBSOCKET);
        this.socket = socket;
        const forward = (type, text) => {
          if (socket !== this.socket) return;
          this.window();
          // Other clients can create chats outside our workspace. Only the agent
          // can authorize the original directory for a particular session.
          if (type === "message" && this.sessionQueries.size) {
            const reply = JSON.parse(text);
            if (!reply.method && this.sessionQueries.has(reply.id)) {
              const id = this.sessionQueries.get(reply.id);
              this.sessionQueries.delete(reply.id);
              const session = reply.result?.session;
              if (session?.sessionId === id && typeof session.cwd === "string") {
                this.directories.set(id, session.cwd);
              }
            }
          }
          this.sendAsyncMessage("Event", { channel: key, type, text });
        };
        socket.asyncOpen(Services.io.newURI(url), "null", {}, 0, {
          onStart() { forward("open"); },
          onMessageAvailable(_, text) { forward("message", text); },
          onBinaryMessageAvailable() { socket.close(1003, ""); },
          onAcknowledge() {},
          onServerClose() { socket.close(1000, ""); },
          OnError() { forward("error"); },
          onStop() { forward("close"); },
        }, null);
        return;
      }
      case "close":
        if (key === this.channel) this.disconnect();
        return;
      case "send": {
        check(this.socket && key === this.channel && typeof value === "string");
        const msg = JSON.parse(value);
        check(msg.jsonrpc === "2.0");
        if (msg.method !== undefined) {
          const params = msg.params ?? {};
          if (!this.allows(msg.method, params)) {
            if (msg.id != null) this.sendAsyncMessage("Event", { channel: key, type: "message",
              text: JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Unavailable in Skink Gecko" } }) });
            return;
          }
        } else {
          check(msg.id != null && ("result" in msg || "error" in msg));
        }
        if (msg.method === "_goose/unstable/session/info" && msg.id != null) {
          this.sessionQueries.set(msg.id, msg.params.sessionId);
        }
        this.socket.sendMsg(value);
        return;
      }
      default: throw new Error("Unsupported Skink operation");
    }
  }
}
