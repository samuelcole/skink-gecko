/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// Shared helpers for the ACP (Agent Client Protocol) browser-chrome tests:
// drives the real Smart Window sidebar chat against a scripted test-double
// agent, the same way the pre-landing Node/BiDi harness did, but in process
// (these tests already run with chrome privileges, so no remote protocol is
// needed). Port of that harness's acp.mjs/turns.mjs/sw.mjs, folded into one
// file; see the harness-evidence note in the unit's PR for the original.

const { AIWindow } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/ui/modules/AIWindow.sys.mjs"
);
const { AIWindowUI } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/ui/modules/AIWindowUI.sys.mjs"
);
const { IntentClassifier } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/IntentClassifier.sys.mjs"
);
const { AcpAgentPicker } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/acp/AcpAgentPicker.sys.mjs"
);
// NetUtil is already a global in browser-chrome mochitest's test scope
// (unlike xpcshell, where it needs an explicit import).

/**
 * POSTs one JSON-RPC call to a bound MCP url, with the given headers.
 *
 * Origin is a forbidden header name: fetch() silently drops it, exactly so
 * a script can't spoof what a real page's network stack sends. This builds
 * the request on the raw nsIHttpChannel a page's fetch() is itself
 * implemented on, where setRequestHeader has no such restriction, to send
 * the header a page really would.
 *
 * @returns {Promise<{status: number, body: string}>}
 */
function postMcp(url, { token, origin } = {}, body = { jsonrpc: "2.0", id: 1, method: "tools/list" }) {
  return new Promise((resolve, reject) => {
    const chan = NetUtil.newChannel({ uri: url, loadUsingSystemPrincipal: true }).QueryInterface(
      Ci.nsIHttpChannel
    );
    chan.requestMethod = "POST";
    chan.setRequestHeader("Content-Type", "application/json", false);
    if (token !== undefined) {
      chan.setRequestHeader("Authorization", `Bearer ${token}`, false);
    }
    if (origin) {
      chan.setRequestHeader("Origin", origin, false);
    }
    const text = JSON.stringify(body);
    const stream = Cc["@mozilla.org/io/string-input-stream;1"].createInstance(Ci.nsIStringInputStream);
    stream.setUTF8Data(text);
    chan.QueryInterface(Ci.nsIUploadChannel2).explicitSetUploadStream(stream, "application/json", -1, "POST", false);
    let responseBody = "";
    chan.asyncOpen({
      onStartRequest() {},
      onDataAvailable(request, inputStream, offset, count) {
        responseBody += NetUtil.readInputStreamToString(inputStream, count);
      },
      onStopRequest(request, statusCode) {
        if (!Components.isSuccessCode(statusCode)) {
          reject(new Error(`request to ${url} failed: ${statusCode}`));
          return;
        }
        resolve({ status: request.QueryInterface(Ci.nsIHttpChannel).responseStatus, body: responseBody });
      },
    });
  });
}

// This build's AIWindowUI has no findAiWindow: the sidebar's ai-window
// element is reached by querying the sidebar <browser>'s own content
// document (an in-process, privileged document, so this is a direct
// property read - no SpecialPowers/content-process hop needed), and its
// smartbar is the shadow root's "#ai-window-smartbar".
function findAiWindow(browser) {
  const el = browser?.contentDocument?.querySelector("ai-window:defined") ?? null;
  if (el && !("smartbar" in el)) {
    Object.defineProperty(el, "smartbar", {
      get() {
        return this.shadowRoot?.querySelector("#ai-window-smartbar") ?? null;
      },
      configurable: true,
    });
  }
  return el;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Races `promise` against a timer, so a step that can hang (a close or
 * teardown call waiting on a turn or dialog that a regression leaves stuck)
 * can't turn a clear, named assertion failure into a bare test timeout. The
 * raced-out operation isn't cancelled, only no longer awaited.
 *
 * @template T
 * @param {Promise<T>} promise
 * @param {number} ms
 * @param {string} label
 * @returns {Promise<T>}
 */
function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    sleep(ms).then(() => {
      throw new Error(`timed out after ${ms}ms waiting for: ${label}`);
    }),
  ]);
}

/**
 * Closes any top-level window other than `keep` - the "Falling back to
 * window prompt" path a regression (stale bound browser) can take opens
 * one of these, outside anything BrowserTestUtils.closeWindow(newWin)
 * closes with it, and a mochitest file fails if one is still open when it
 * ends.
 *
 * @param {Window[]} keep
 */
function closeStrayWindows(keep) {
  for (const win of Services.wm.getEnumerator(null)) {
    if (!keep.includes(win) && !win.closed) {
      try {
        win.close();
      } catch {
        // Already on its way out.
      }
    }
  }
}

/** The sidebar's ai-window element if open and in a chat, else any tab's. */
function chatWindow(win) {
  const side = win.document.getElementById(AIWindowUI.BROWSER_ID);
  const sideEl = side && findAiWindow(side);
  if (sideEl && sideEl.conversation?.messages?.length) {
    return sideEl;
  }
  for (const tab of win.gBrowser.tabs) {
    const el = findAiWindow(tab.linkedBrowser);
    if (el) {
      return el;
    }
  }
  return sideEl;
}

/** Prefs the ACP checks need, on top of browser.toml's own `prefs`. */
function acpPrefs({ acp = true, command = "", args = [], env = {}, name = "Test double", extra = {} } = {}) {
  return {
    "browser.smartwindow.model": "none",
    "browser.smartwindow.customEndpoint": "http://127.0.0.1:9/v1",
    // firefox.js's own default (a real Mozilla endpoint) is still what
    // Smart Window's non-ACP model features (title generation, suggestions)
    // use; these tests never reach a real network, ACP on or off.
    "browser.smartwindow.endpoint": "http://localhost:0/v1",
    "browser.smartwindow.pageActions.enabled": acp,
    "browser.smartwindow.acp.enabled": acp,
    "browser.smartwindow.acp.command": command,
    "browser.smartwindow.acp.args": JSON.stringify(args),
    "browser.smartwindow.acp.env": JSON.stringify(env),
    "browser.smartwindow.acp.agentName": name,
    "browser.smartwindow.acp.logLevel": "All",
    ...extra,
  };
}

/**
 * Finds a node-capable interpreter to run the test-double agent under.
 *
 * @returns {Promise<string>}
 */
async function findNodeBinary() {
  const fromEnv = Services.env.get("MOZ_NODE_PATH");
  if (fromEnv) {
    return fromEnv;
  }
  // MOZ_NODE_PATH is how the test harnesses resolve Node for their own
  // servers (moz-http2, NodeServer.sys.mjs), but it isn't one of the
  // variables a plain browser-chrome run passes into the browser's own
  // environment - only --setenv MOZ_NODE_PATH=<path> does. Mozilla's build
  // bootstrap (./mach bootstrap) always puts its own Node at this one,
  // well-known path, the same one mozbuild's NODEJS subst resolves to, so
  // this is a documented fallback, not a guess.
  const homeDir = Services.dirsvc.get("Home", Ci.nsIFile).path;
  const bootstrapped = PathUtils.join(homeDir, ".mozbuild", "node", "bin", "node");
  if (await IOUtils.exists(bootstrapped)) {
    return bootstrapped;
  }
  throw new Error(
    "No Node binary found: set MOZ_NODE_PATH, pass --setenv MOZ_NODE_PATH=<path>, or run ./mach bootstrap"
  );
}

/**
 * Points Smart Window's ACP connection (browser.smartwindow.acp.command/
 * args/env) at the scripted test-double agent, the same way a real
 * deployment points it at goose or Claude Code. AcpAgent.sys.mjs spawns the
 * actual process itself, lazily, on the first turn that needs one - this
 * never spawns a second one of its own. Call from a test's own setup;
 * registers cleanup that ends whatever connection AcpAgent made.
 *
 * @param {object} [options]
 * @param {object} [options.env] - Extra environment for the agent process
 *   (e.g. ACP_LOAD_SESSION=0).
 * @param {object} [options.extra] - Extra prefs, merged over the defaults.
 * @returns {Promise<void>}
 */
async function useAcpTestAgent({ env = {}, extra = {} } = {}) {
  const command = await findNodeBinary();
  await SpecialPowers.pushPrefEnv({
    set: Object.entries(acpPrefs({ command, args: [getTestFilePath("acp_test_agent.mjs")], env, extra })),
  });
  forceChatIntent();
  registerCleanupFunction(shutdownAcpAgent);
}

/**
 * Typing into the Smartbar normally runs a real, downloaded ML model to
 * tell a search from a chat message - never anything these tests exercise.
 * Call from a test's own setup when it drives the Smartbar (typeAndSend,
 * turn) without going through useAcpTestAgent (for example, the agent
 * picker's checks, which set up their agent through AcpAgentPicker.choose()
 * instead of pointing straight at the test double). Idempotent and
 * self-restoring; safe to call more than once in one test.
 */
function forceChatIntent() {
  if (IntentClassifier.__skk301OrigGetPromptIntent) {
    return;
  }
  IntentClassifier.__skk301OrigGetPromptIntent = IntentClassifier.getPromptIntent;
  IntentClassifier.getPromptIntent = async () => "chat";
  registerCleanupFunction(() => {
    IntentClassifier.getPromptIntent = IntentClassifier.__skk301OrigGetPromptIntent;
    delete IntentClassifier.__skk301OrigGetPromptIntent;
  });
}

/**
 * Writes an executable stand-in for a named ACP agent binary (never a real
 * goose or Claude Code) that always runs the scripted test-double agent,
 * for AcpAgentPicker.detect() to find by that exact name - goose or
 * claude-agent-acp, the names detect() itself looks for. Each call gets its
 * own directory, so a test can control exactly which agents are "present".
 *
 * @param {string[]} names
 * @returns {Promise<string>} The directory holding the fake binaries.
 */
async function makeFakeAgentDir(names) {
  const node = await findNodeBinary();
  const dir = PathUtils.join(
    PathUtils.tempDir,
    `acp-picker-fakebins-${Services.uuid.generateUUID().toString().slice(1, -1)}`
  );
  await IOUtils.makeDirectory(dir, { ignoreExisting: true });
  for (const name of names) {
    const path = PathUtils.join(dir, name);
    await IOUtils.writeUTF8(
      path,
      `#!/bin/bash\nexec "${node}" "${getTestFilePath("acp_test_agent.mjs")}"\n`
    );
    await IOUtils.setPermissions(path, 0o755);
  }
  return dir;
}

/**
 * Writes a discovery file good enough for AcpSharedServiceConnection's
 * isAvailable() (a plain existence check - see readDiscovery for the shape
 * a real connection attempt would also need, which these checks never make).
 *
 * @returns {Promise<string>} The directory holding the discovery file.
 */
async function makeSkinkDiscoveryDir() {
  const dir = PathUtils.join(
    PathUtils.tempDir,
    `acp-picker-discovery-${Services.uuid.generateUUID().toString().slice(1, -1)}`
  );
  await IOUtils.makeDirectory(dir, { ignoreExisting: true });
  await IOUtils.writeJSON(PathUtils.join(dir, "agent-service.json"), {
    version: 1,
    acpUrl: "wss://127.0.0.1:1/acp",
    secret: "not-a-real-secret",
    certFingerprint: "00:00",
    goosePid: 1,
    pid: 1,
  });
  return dir;
}

/**
 * Prefs for AcpAgentPicker.detect() to see only `searchDirs` (never this
 * machine's own PATH or install locations) and, when given, a discovery
 * directory for the shared-service ("Skink") candidate. Push with
 * SpecialPowers.pushPrefEnv; empty strings mean "nothing found" for either.
 */
function pickerSearchPrefs({ searchDirs = "", discoveryDir = "" } = {}) {
  return {
    "browser.smartwindow.acp.agentSearchDirsOverride": searchDirs,
    "browser.smartwindow.acp.sharedServiceDiscoveryDir": discoveryDir,
  };
}

/** The exact call AcpAgentPicker.detect() makes. */
function detectAgents() {
  return AcpAgentPicker.detect();
}

/** The exact calls the settings pane's agentSelection Setting makes. */
async function chooseAgent(id) {
  const detected = await AcpAgentPicker.detect();
  AcpAgentPicker.choose(id, detected);
  return detected.map(a => a.id);
}

/** The raw ACP prefs AcpAgentPicker.choose() writes, read back directly. */
function acpPrefSnapshot() {
  return {
    enabled: Services.prefs.getBoolPref("browser.smartwindow.acp.enabled", false),
    sharedService: Services.prefs.getBoolPref("browser.smartwindow.acp.sharedService", false),
    command: Services.prefs.getStringPref("browser.smartwindow.acp.command", ""),
    args: Services.prefs.getStringPref("browser.smartwindow.acp.args", "[]"),
    env: Services.prefs.getStringPref("browser.smartwindow.acp.env", "{}"),
    agentName: Services.prefs.getStringPref("browser.smartwindow.acp.agentName", ""),
  };
}

/**
 * Opens about:preferences#personalizeSmartWindow in a new tab (closed by the
 * caller) and waits for the agent radio group to render.
 *
 * @param {Window} win
 * @returns {Promise<MozTab>}
 */
async function openSmartWindowSettings(win) {
  const tab = await BrowserTestUtils.openNewForegroundTab(win.gBrowser, "about:preferences#personalizeSmartWindow", true);
  await TestUtils.waitForCondition(
    () => tab.linkedBrowser.contentDocument?.getElementById("agentSelection"),
    "the agent picker's radio group renders in about:preferences"
  );
  return tab;
}

/**
 * Reads the agent picker's rendered DOM directly - the moz-radio-group's own
 * .value, which of its moz-radio children is actually .checked, and
 * modelSelection's disabled state plus its explanatory note's visibility -
 * never the Setting's cached value, which can diverge from what's on screen.
 *
 * @param {MozTab} tab - from openSmartWindowSettings
 */
function readAgentPane(tab) {
  const doc = tab.linkedBrowser.contentDocument;
  const group = doc.getElementById("agentSelection");
  const radios = [...group.querySelectorAll(":scope > moz-radio")];
  return {
    groupValue: group.value,
    checkedRadios: radios.filter(r => r.checked).map(r => r.value),
    optionValues: radios.map(r => r.value),
    modelDisabled: doc.getElementById("modelSelection").disabled,
    noteHidden: doc.getElementById("setting-control-agentChosenModelNote").hidden,
  };
}

/** Waits for the agent pane's radio group to settle on `want` (its own .value). */
async function waitForAgentPane(tab, want) {
  let pane;
  await TestUtils.waitForCondition(() => {
    pane = readAgentPane(tab);
    return pane.groupValue === want;
  }, `the agent picker's radio group settles on ${want}`);
  return pane;
}

// Chat.sys.mjs's fetchWithHistory is one shared-module-singleton object
// (ChromeUtils.importESModule caches by URL), so wrapping its own method
// here is observed by the real production call in ai-window.mjs too - not a
// mock standing in for it. Records each turn's thrown error
// (clientReason/agentName/message), or null for a turn that didn't throw,
// then calls the original through. Idempotent across tests in one file.
async function captureErrors() {
  const { Chat } = ChromeUtils.importESModule("moz-src:///browser/components/aiwindow/models/Chat.sys.mjs");
  if (Chat.__skk301OrigFetchWithHistory) {
    Chat.__skk301Captured.length = 0;
    return;
  }
  Chat.__skk301OrigFetchWithHistory = Chat.fetchWithHistory;
  Chat.__skk301Captured = [];
  Chat.fetchWithHistory = async function (...args) {
    try {
      const r = await Chat.__skk301OrigFetchWithHistory.apply(Chat, args);
      Chat.__skk301Captured.push(null);
      return r;
    } catch (e) {
      Chat.__skk301Captured.push({
        clientReason: e.clientReason ?? null,
        agentName: e.agentName ?? null,
        message: String(e.message ?? e),
      });
      throw e;
    }
  };
  registerCleanupFunction(() => {
    Chat.fetchWithHistory = Chat.__skk301OrigFetchWithHistory;
    delete Chat.__skk301OrigFetchWithHistory;
    delete Chat.__skk301Captured;
  });
}

function readCapturedErrors() {
  const { Chat } = ChromeUtils.importESModule("moz-src:///browser/components/aiwindow/models/Chat.sys.mjs");
  return Chat.__skk301Captured ?? [];
}

/**
 * Reads the real chat-assistant-error.mjs component's own classification
 * for `error` - which header and args it picks, and whether it offers an
 * action button - and its Fluent-translated text. ai-chat-content renders
 * the real message list in a separate content document (reached only
 * through the AIChatContent actor), so this exercises the component
 * standing alone rather than finding it there; getErrorInformation() is a
 * plain, DOM-free computation (willUpdate's only job, on a real connected
 * element, is to call it), so the real production logic for the given
 * clientReason runs either way.
 *
 * A Lit element's own module (unlike a plain *.sys.mjs logic module)
 * assumes a window's ambient `document` is in scope while it loads, which
 * ChromeUtils.importESModule's shared, window-independent loader doesn't
 * provide ("document is not defined"); browser.xhtml's CSP then refuses
 * both win.eval() and an inline `<script>` (no nonce or hash). It does
 * allow one loaded from a chrome: URL, so the actual work is a real,
 * static module script - acp_chat_assistant_error_helper.mjs, a mochitest
 * support file - appended to `win`'s own document once; this only sends it
 * the error and waits for its result.
 *
 * @param {Window} win
 * @param {object} error - {clientReason, agentName}
 * @returns {Promise<{header: string|null, text: string, hasButton: boolean}>}
 */
async function renderedErrorText(win, error) {
  const doc = win.document;
  if (!doc.__skk301ChatAssistantErrorHelper) {
    const ready = new Promise(resolve =>
      doc.addEventListener("skk301-chat-assistant-error-ready", resolve, { once: true })
    );
    const script = doc.createElement("script");
    script.type = "module";
    script.src = getRootDirectory(gTestPath) + "acp_chat_assistant_error_helper.mjs";
    doc.documentElement.appendChild(script);
    doc.__skk301ChatAssistantErrorHelper = ready;
  }
  await doc.__skk301ChatAssistantErrorHelper;
  const result = new Promise(resolve =>
    doc.addEventListener("skk301-chat-assistant-error-result", e => resolve(e.detail), { once: true })
  );
  doc.dispatchEvent(new doc.defaultView.CustomEvent("skk301-render-chat-assistant-error", { detail: error }));
  return result;
}

/**
 * Opens the sidebar chat beside a tab loaded with `url`, waiting for the
 * Smartbar to render. Mirrors the harness's sidebarBeside exactly.
 *
 * @param {Window} win
 * @param {string} url
 * @returns {Promise<MozBrowser>} The sidebar's own <browser>.
 */
async function openSidebarBeside(win, url) {
  if (!AIWindow.isAIWindowActive(win)) {
    AIWindow.toggleAIWindow(win, true, "other");
  }
  await sleep(500);
  const b = win.gBrowser.selectedBrowser;
  b.fixupAndLoadURIString(url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  await BrowserTestUtils.browserLoaded(b, false, url);
  await AIWindowUI.openSidebar(win);
  const side = win.document.getElementById(AIWindowUI.BROWSER_ID);
  await TestUtils.waitForCondition(() => {
    const el = side && findAiWindow(side);
    return el?.smartbar;
  }, "the sidebar chat renders its Smartbar");
  return side;
}

/**
 * Types `text` into the sidebar Smartbar with trusted key events (the same
 * TextInputProcessor path EventUtils uses) and presses Enter, the same way
 * a real user's keystrokes reach the composer.
 *
 * @param {Window} win
 * @param {string} text
 * @returns {Promise<void>}
 */
async function typeAndSend(win, text) {
  const side = win.document.getElementById(AIWindowUI.BROWSER_ID);
  const el = findAiWindow(side);
  const cw = el.ownerDocument.defaultView;
  const bar = el.smartbar;
  bar.focus?.();
  const editable =
    bar.querySelector?.("[contenteditable=true], textarea, input") ??
    bar.shadowRoot?.querySelector?.("[contenteditable=true], textarea, input") ??
    bar.inputField ??
    bar;
  editable.focus?.();
  await sleep(100);
  const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
  if (!tip.beginInputTransactionForTests(cw)) {
    throw new Error("no input transaction for the Smartbar");
  }
  for (const ch of text) {
    const e = new cw.KeyboardEvent("", { key: ch });
    tip.keydown(e);
    tip.keyup(e);
  }
  await sleep(150);
  const before = el.conversation?.messages?.length ?? 0;
  const enter = new cw.KeyboardEvent("", { key: "Enter", code: "Enter", keyCode: cw.KeyboardEvent.DOM_VK_RETURN });
  tip.keydown(enter);
  tip.keyup(enter);
  await TestUtils.waitForCondition(
    () => (el.conversation?.messages?.length ?? 0) > before,
    "the typed message is submitted"
  );
}

/** A turn's whole transcript, trimmed to what the checks need. */
function transcript(win) {
  const el = chatWindow(win);
  const msgs = (el?.conversation?.messages ?? [])
    .filter(m => m.role !== 2)
    .map(m => {
      const c = m.content ?? {};
      const roles = ["user", "assistant", "system", "tool"];
      const out = { role: roles[m.role] };
      const calls = c.tool_calls ?? c.body?.tool_calls;
      if (calls) {
        out.toolCalls = calls.map(t => ({ name: t.function?.name, args: t.function?.arguments }));
      } else if (m.role === 3) {
        out.tool = c.name;
        out.body = typeof c.body === "string" ? c.body.slice(0, 600) : JSON.stringify(c.body).slice(0, 600);
      } else {
        out.text = typeof c.body === "string" ? c.body : JSON.stringify(c.body ?? "");
      }
      return out;
    });
  return { mode: el?.mode, messages: msgs };
}

/** The last assistant text in a transcript. */
function lastAssistantText(snap) {
  return snap.messages.filter(m => m.role === "assistant" && m.text).at(-1)?.text ?? "";
}

/**
 * Waits for a turn to settle: the last message is a finished assistant
 * reply (no pending tool call) and the transcript has been quiet for
 * `quietMs`.
 *
 * @param {Window} win
 * @param {object} [options]
 * @param {number} [options.timeoutMs]
 * @param {number} [options.quietMs]
 * @returns {Promise<object>} The settled transcript.
 */
async function waitTurn(win, { timeoutMs = 20000, quietMs = 600 } = {}) {
  const t0 = Date.now();
  let lastSig = "";
  let since = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const snap = transcript(win);
    const last = snap.messages.at(-1);
    const sig = JSON.stringify(snap.messages);
    if (sig !== lastSig) {
      lastSig = sig;
      since = Date.now();
    }
    if (last && last.role === "assistant" && last.text && !last.toolCalls && Date.now() - since > quietMs) {
      return snap;
    }
    await sleep(100);
  }
  return { ...transcript(win), timedOut: true };
}

/** Runs one turn: types `text`, sends it, and waits for it to settle. */
async function turn(win, text, opts) {
  await typeAndSend(win, text);
  return waitTurn(win, opts);
}

/** Whether PageActions' (or askPermission's) tab-modal confirm dialog is ready to answer on any tab of `win`. */
function dialogShowing(win) {
  for (const tab of win.gBrowser.tabs) {
    const mgr = win.gBrowser.getTabDialogBox(tab.linkedBrowser).getTabDialogManager();
    const d = mgr._dialogs?.[0];
    const doc = d?._frame?.contentDocument;
    const dialog = doc?.querySelector("dialog");
    try {
      if (dialog?.getButton?.("accept")) {
        return true;
      }
    } catch {
      // Not ready yet.
    }
  }
  return false;
}

/**
 * Answers the tab-modal confirm dialog PageActions (or askPermission) shows,
 * if one is open on any tab, within a short poll.
 *
 * @param {Window} win
 * @param {boolean} accept
 * @returns {Promise<{answered: string|null, title?: string, text?: string}>}
 */
async function answerConfirm(win, accept) {
  for (let i = 0; i < 100; i++) {
    for (const tab of win.gBrowser.tabs) {
      const mgr = win.gBrowser.getTabDialogBox(tab.linkedBrowser).getTabDialogManager();
      const d = mgr._dialogs?.[0];
      const doc = d?._frame?.contentDocument;
      const dialog = doc?.querySelector("dialog");
      let ready = false;
      try {
        ready = !!dialog?.getButton?.("accept");
      } catch {
        ready = false;
      }
      if (ready) {
        const text = doc.getElementById("infoBody")?.textContent ?? doc.body?.textContent;
        const title = doc.getElementById("infoTitle")?.textContent;
        dialog.getButton(accept ? "accept" : "cancel").click();
        return { answered: accept ? "accept" : "cancel", title, text: (text ?? "").slice(0, 400) };
      }
    }
    await sleep(100);
  }
  return { answered: null };
}

/** Dispatches the event the Smartbar's stop button sends. */
function stopGeneration(win) {
  const side = win.document.getElementById(AIWindowUI.BROWSER_ID);
  const el = findAiWindow(side);
  el.ownerDocument.dispatchEvent(
    new el.ownerDocument.defaultView.CustomEvent("smartbar-stop-generation")
  );
}

/** The composer's model chip: with an agent attached it shows the agent and its mode. */
function agentChip(win) {
  const side = win.document.getElementById(AIWindowUI.BROWSER_ID);
  const el = findAiWindow(side);
  const cw = el.ownerDocument.defaultView;
  const find = root => {
    for (const n of root.querySelectorAll("*")) {
      if (n.localName === "input-model-select") {
        return n;
      }
      if (n.shadowRoot) {
        const f = find(n.shadowRoot);
        if (f) {
          return f;
        }
      }
    }
    return null;
  };
  const chip = find(cw.document) ?? find(win.document);
  if (!chip) {
    return { found: false };
  }
  const btn = chip.shadowRoot?.querySelector("moz-button");
  return {
    found: true,
    label: btn?.getAttribute("label") ?? null,
    modes: [...(chip.shadowRoot?.querySelectorAll(".agent-mode-item") ?? [])].map(
      b => b.textContent.replace(/\s+/g, " ").trim() + (b.querySelector(".model-item-check") ? " \u2713" : "")
    ),
  };
}

/** The AcpTabTools call log, read directly (same module instance as production). */
function acpCallLog() {
  const { AcpTabTools } = ChromeUtils.importESModule(
    "moz-src:///browser/components/aiwindow/models/acp/AcpTabTools.sys.mjs"
  );
  return AcpTabTools.callLog;
}

/** Ends the current ACP connection the way shutting down Smart Window does. */
function shutdownAcpAgent() {
  const { AcpAgent } = ChromeUtils.importESModule(
    "moz-src:///browser/components/aiwindow/models/acp/AcpAgent.sys.mjs"
  );
  AcpAgent.shutdown();
}

/**
 * Wraps AcpTabTools.bind() (the same module instance production uses, not a
 * mock) to record every binding it returns - never exposed to the agent or
 * to Firefox's own code, so a check that needs the live token for a real
 * HTTP probe (the lifecycle and move-rebind checks) has no other way to see it.
 * Idempotent across tests in one file.
 */
function captureTabToolsBindings() {
  const { AcpTabTools } = ChromeUtils.importESModule(
    "moz-src:///browser/components/aiwindow/models/acp/AcpTabTools.sys.mjs"
  );
  if (AcpTabTools.__skk301OrigBind) {
    AcpTabTools.__skk301Bindings.length = 0;
    return;
  }
  AcpTabTools.__skk301OrigBind = AcpTabTools.bind;
  AcpTabTools.__skk301Bindings = [];
  AcpTabTools.bind = function (...args) {
    const binding = AcpTabTools.__skk301OrigBind.apply(AcpTabTools, args);
    if (binding) {
      AcpTabTools.__skk301Bindings.push(binding);
    }
    return binding;
  };
  registerCleanupFunction(() => {
    AcpTabTools.bind = AcpTabTools.__skk301OrigBind;
    delete AcpTabTools.__skk301OrigBind;
    delete AcpTabTools.__skk301Bindings;
  });
}

/** The most recent binding captureTabToolsBindings() has seen, or null. */
function lastTabToolsBinding() {
  const { AcpTabTools } = ChromeUtils.importESModule(
    "moz-src:///browser/components/aiwindow/models/acp/AcpTabTools.sys.mjs"
  );
  return AcpTabTools.__skk301Bindings?.at(-1) ?? null;
}

/** POSTs a read_tab tools/call through `binding`, as the agent itself would. */
function probeBinding(binding) {
  return postMcp(
    binding.url,
    { token: binding.token },
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_tab", arguments: {} } }
  );
}

/** Reads `expression` in the tab's content document (untrusted page scope). */
async function readPage(browser, expression) {
  return SpecialPowers.spawn(browser, [expression], async expr => {
    // eslint-disable-next-line no-eval
    return content.eval(expr);
  });
}

/** Base URL for this directory's static fixture pages. */
function fixtureUrl(name) {
  return getRootDirectory(gTestPath).replace("chrome://mochitests/content", "http://mochi.test:8888") + name;
}

/**
 * Loads `url` in a new tab and selects it, the way an agent's own
 * open_in_tab would, without going through the tool at all - used to move
 * the user's attention for tab-scope checks.
 *
 * @param {Window} win
 * @param {string} url
 * @returns {Promise<MozTab>}
 */
async function openAndSelectTab(win, url) {
  const tab = await BrowserTestUtils.openNewForegroundTab(win.gBrowser, url, true);
  await sleep(300);
  return tab;
}
