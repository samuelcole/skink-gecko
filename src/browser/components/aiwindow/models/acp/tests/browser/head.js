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
 * Finds a node-capable interpreter to run the test-double agent under: the
 * same one the test harness itself used to start its own Node-backed test
 * servers (moz-http2, the WebSocket test servers), exported to the test
 * process as MOZ_NODE_PATH. Never a path baked into this file: a hardcoded
 * guess would make the test non-portable, and this is the one resolution
 * the harness already makes reliably on every platform it runs on.
 *
 * @returns {string}
 */
function findNodeBinary() {
  const nodeBin = Services.env.get("MOZ_NODE_PATH");
  if (!nodeBin) {
    throw new Error(
      "MOZ_NODE_PATH is not set in this test's environment; the ACP test-double agent needs it to run"
    );
  }
  return nodeBin;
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
  await SpecialPowers.pushPrefEnv({
    set: Object.entries(
      acpPrefs({ command: findNodeBinary(), args: [getTestFilePath("acp_test_agent.mjs")], env, extra })
    ),
  });
  registerCleanupFunction(() => shutdownAcpAgent());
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
