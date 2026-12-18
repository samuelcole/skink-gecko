/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// A missing agent or a mid-turn crash shows a clear, agent-
// specific message (never the generic "Something went wrong"), and the
// chat resumes with session/load when the agent advertised it, reusing its
// sessionId so a crash or a revoked tab token doesn't lose context.

requestLongerTimeout(6);

/**
 * AcpAgent's own "stderr" mirror (`lazy.console.debug("stderr", line)`,
 * prefix "AcpAgent") carries the test-double agent's session/new and
 * session/load lines (it logs each to its own stderr - see
 * acp_test_agent.mjs) - the only way to tell, from outside, whether a
 * reconnect reused the live process (a tab close, never a crash) or needed
 * a brand new one (a crash always does, and the test-double agent's own
 * sessionId-keyed memory is then necessarily empty - "fresh" below).
 * nsIConsoleAPIStorage.addLogEventListener - not the "console-api-log-event"
 * observer topic, which this storage service's own comment says it stopped
 * notifying through - is how this console.createInstance() instance's
 * messages actually reach outside code. This works around
 * Subprocess.sys.mjs's call() being frozen (neither writable nor
 * configurable - a direct assignment and Object.defineProperty both throw).
 */
function captureAgentSessionEvents() {
  const lines = [];
  const storage = Cc["@mozilla.org/consoleAPI-storage;1"].getService(Ci.nsIConsoleAPIStorage);
  const listener = ev => {
    if (ev.prefix === "AcpAgent" && ev.level === "debug") {
      lines.push((ev.arguments ?? []).join(" "));
    }
  };
  storage.addLogEventListener(listener, Services.scriptSecurityManager.getSystemPrincipal());
  registerCleanupFunction(() => storage.removeLogEventListener(listener));
  return {
    sessionsNew: () => lines.map(l => l.match(/^stderr session\/new (\S+)/)?.[1]).filter(Boolean),
    sessionsLoad: () =>
      lines
        .map(l => l.match(/^stderr session\/load (\S+) fresh=(true|false)/))
        .filter(Boolean)
        .map(m => ({ id: m[1], fresh: m[2] === "true" })),
  };
}

/**
 * (e) continues the pre-tab-close conversation directly through
 * Chat.fetchWithHistory, the same way scenario (b) of the token test does -
 * closing a tab
 * replaces the sidebar's own conversation with a fresh, empty one for
 * whatever tab is now selected, so transcript(win)/chatWindow(win) would
 * show that new conversation, not the one actually continued here. Mirrors
 * transcript()'s own role/content mapping, applied straight to the
 * conversation object instead of through the UI.
 */
function lastAssistantTextOf(conversation) {
  const msg = conversation.messages.filter(m => m.role === 1).at(-1);
  const body = msg?.content?.body;
  return typeof body === "string" ? body : "";
}

async function waitConversationQuiet(conversation, { timeoutMs = 20000, quietMs = 600 } = {}) {
  const t0 = Date.now();
  let lastSig = "";
  let since = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const msgs = conversation.messages;
    const sig = JSON.stringify(msgs.map(m => [m.role, m.content]));
    if (sig !== lastSig) {
      lastSig = sig;
      since = Date.now();
    }
    const last = msgs.at(-1);
    if (last?.role === 1 && last.content?.body && Date.now() - since > quietMs) {
      return;
    }
    await sleep(100);
  }
}

/**
 * Clicks the real "Open settings" button inside the live sidebar's own
 * remote content frame (#aichat-browser, about:aichatcontent) - the
 * actual rendered chat-assistant-error that a user sees, not the isolated
 * helper component renderedErrorText() exercises.
 *
 * @param {MozBrowser} side - the sidebar's own <browser>, from
 *   openSidebarBeside.
 */
async function clickOpenSettingsButton(side) {
  const el = findAiWindow(side);
  const aichatBrowser = el?.shadowRoot?.querySelector("#aichat-browser");
  Assert.ok(!!aichatBrowser, "found the sidebar's #aichat-browser");
  await SpecialPowers.spawn(aichatBrowser, [], async () => {
    content.document
      .querySelector("ai-chat-content")
      ?.shadowRoot?.querySelector("chat-assistant-error")
      ?.shadowRoot?.querySelector("moz-button")
      ?.click();
  });
}

/**
 * Clicks the real Open settings button and confirms it opens
 * about:preferences at the Agent group, through the real actor chain
 * (chat-assistant-error -> ai-chat-content -> AIChatContentChild ->
 * AIChatContentParent -> openPreferences) - Done-when #3's end-to-end
 * check, mirroring openSmartWindowSettings's own agentSelection wait.
 *
 * The tab-open promise is created before the click, not after: the click's
 * own round trip (through the remote content frame, two actors, and
 * openPreferences) can finish before SpecialPowers.spawn's promise resolves
 * back in this process, so starting to listen afterward can miss the
 * "TabOpen" event already fired and hang forever.
 *
 * @param {Window} win
 * @param {MozBrowser} side
 */
async function assertOpenSettingsButtonOpensAgentSettings(win, side) {
  const newTabPromise = BrowserTestUtils.waitForNewTab(
    win.gBrowser,
    url => url.startsWith("about:preferences"),
    true
  );
  await clickOpenSettingsButton(side);
  const tab = await newTabPromise;
  await TestUtils.waitForCondition(
    () => tab.linkedBrowser.contentDocument?.getElementById("agentSelection"),
    "the agent picker's radio group renders in about:preferences"
  );
  BrowserTestUtils.removeTab(tab);
}

function withCleanupWindow(win) {
  registerCleanupFunction(async () => {
    if (AIWindow.isAIWindowActive(win)) {
      AIWindow.toggleAIWindow(win, false, "other");
    }
    for (const tab of [...win.gBrowser.tabs].slice(1)) {
      BrowserTestUtils.removeTab(tab);
    }
  });
}

// (c)-(f) spawn and crash a real agent process repeatedly; a fresh window
// per task (as lifecycle.js uses) keeps one task's connection and sidebar
// from bleeding into the next, rather than reusing the single global window.
async function withFreshWindow(run) {
  const win = await BrowserTestUtils.openNewBrowserWindow();
  try {
    await run(win);
  } finally {
    if (!win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
  }
}

// (a) Missing binary: the chosen agent's command no longer exists.
add_task(async function test_missing_binary_shows_a_clear_message() {
  await useAcpTestAgent({
    extra: {
      "browser.smartwindow.acp.command": "/no-such-binary-xyz",
      "browser.smartwindow.acp.agentName": "goose",
    },
  });
  await captureErrors();
  const win = window;
  const side = await openSidebarBeside(win, fixtureUrl("shop.html"));
  withCleanupWindow(win);

  await typeAndSend(win, "hello");
  await sleep(2000);
  const last = readCapturedErrors().at(-1);
  Assert.ok(
    last?.clientReason === "acpAgentMissing" && last?.agentName === "goose",
    "(a) missing binary classified acpAgentMissing, named goose"
  );
  const rendered = await renderedErrorText(win, { clientReason: "acpAgentMissing", agentName: "goose" });
  Assert.ok(
    !rendered.text.includes("Something went wrong") &&
      rendered.text.includes("goose") &&
      /settings/i.test(rendered.text),
    "(a) rendered text names goose, isn't the generic header, points at settings"
  );
  Assert.ok(
    rendered.hasButton && rendered.buttonLabel === "smartwindow-open-settings-btn",
    "(a) the missing-agent message offers the Open settings button"
  );

  await assertOpenSettingsButtonOpensAgentSettings(win, side);
});

// (b) Missing Skink: the shared service's discovery file is gone.
add_task(async function test_missing_shared_service_shows_a_clear_message() {
  const emptyDir = PathUtils.join(PathUtils.tempDir, `acp-crash-empty-${Services.uuid.generateUUID().toString().slice(1, -1)}`);
  await IOUtils.makeDirectory(emptyDir, { ignoreExisting: true });
  await SpecialPowers.pushPrefEnv({
    set: Object.entries(
      acpPrefs({
        acp: true,
        command: "",
        name: "unused",
        extra: {
          "browser.smartwindow.acp.sharedService": true,
          "browser.smartwindow.acp.sharedServiceDiscoveryDir": emptyDir,
        },
      })
    ),
  });
  forceChatIntent();
  registerCleanupFunction(shutdownAcpAgent);
  await captureErrors();
  const win = window;
  const side = await openSidebarBeside(win, fixtureUrl("shop.html"));
  withCleanupWindow(win);

  await typeAndSend(win, "hello");
  await sleep(2000);
  const last = readCapturedErrors().at(-1);
  Assert.ok(
    last?.clientReason === "acpSharedServiceMissing" && last?.agentName === "Skink",
    "(b) missing Skink classified acpSharedServiceMissing, named Skink"
  );
  const rendered = await renderedErrorText(win, { clientReason: "acpSharedServiceMissing", agentName: "Skink" });
  Assert.ok(
    !rendered.text.includes("Something went wrong") &&
      rendered.text.includes("Skink") &&
      /settings/i.test(rendered.text),
    "(b) rendered text names Skink, isn't the generic header, points at settings"
  );
  Assert.ok(
    rendered.hasButton && rendered.buttonLabel === "smartwindow-open-settings-btn",
    "(b) the missing-shared-service message offers the Open settings button"
  );

  await assertOpenSettingsButtonOpensAgentSettings(win, side);
});

// (c) Crash mid-turn, (d) session/load with the same sessionId and a fresh
// token after the crash (old token revoked), (g) the replay isn't shown
// twice.
add_task(async function test_a_crash_mid_turn_reconnects_with_session_load() {
  // (b), run earlier in this file, leaves "sharedService" pushed (its own
  // pushPrefEnv's pop runs too late to matter to this task) - set it back
  // explicitly rather than relying on that pop's timing.
  await useAcpTestAgent({
    extra: { "browser.smartwindow.acp.agentName": "goose", "browser.smartwindow.acp.sharedService": false },
  });
  const events = captureAgentSessionEvents();
  captureTabToolsBindings();
  await captureErrors();
  await withFreshWindow(async win => {
    await openSidebarBeside(win, fixtureUrl("shop.html"));

    let t = await turn(win, "stream first-reply");
    Assert.equal(lastAssistantText(t), "first-reply", "(c) first turn replies normally");

    const binding1 = lastTabToolsBinding();
    Assert.ok(
      !!binding1 && events.sessionsNew().length === 1 && events.sessionsLoad().length === 0,
      "(c) captured the first connection's token and its one session/new"
    );
    const before = await probeBinding(binding1);
    Assert.equal(before.status, 200, "(c) token works before the crash: 200");

    await typeAndSend(win, "die");
    await sleep(1500);
    const crashErr = readCapturedErrors().at(-1);
    Assert.ok(
      crashErr?.clientReason === "acpAgentCrashed" && crashErr?.agentName === "goose",
      "(c) the crash is classified acpAgentCrashed, named goose - not the generic error"
    );
    const rendered = await renderedErrorText(win, { clientReason: "acpAgentCrashed", agentName: "goose" });
    Assert.ok(
      !rendered.text.includes("Something went wrong") &&
        rendered.text.includes("goose") &&
        /send your message again/i.test(rendered.text) &&
        rendered.hasButton,
      "(c) rendered crash text names goose, says to send the message again, isn't generic, and offers a button"
    );
    Assert.equal(
      rendered.buttonLabel,
      "smartwindow-retry-btn",
      "(c) the crash message's button is still Try Again, not Open settings"
    );

    t = await turn(win, "stream resumed-reply");
    Assert.equal(lastAssistantText(t), "resumed-reply", "(d) the next turn reconnects on its own and replies normally");

    Assert.ok(
      events.sessionsNew().length === 1 && events.sessionsLoad().length === 1 && events.sessionsLoad()[0].fresh === true,
      "(d) reconnecting used session/load on a brand new process, not a second session/new"
    );
    const binding2 = lastTabToolsBinding();
    Assert.ok(
      !!binding2 && binding2.token !== binding1.token,
      "(d) captured a second, different token for the reconnect"
    );
    const afterCrash = await probeBinding(binding1);
    Assert.equal(afterCrash.status, 401, "(d) the old token now gets 401 after the crash");
    const fresh = await probeBinding(binding2);
    Assert.equal(fresh.status, 200, "(d) the fresh token from the reload works: 200");

    const snap = transcript(win);
    Assert.ok(
      !JSON.stringify(snap.messages).includes("(replayed)"),
      "(g) the agent's replayed history isn't shown in the chat"
    );
  });
});

// (e) A bound tab closing (no crash) also reconnects with session/load, not
// session/new - closing unit 4's context-loss trade-off.
add_task(async function test_a_tab_close_also_reconnects_with_session_load() {
  await useAcpTestAgent({ extra: { "browser.smartwindow.acp.sharedService": false } });
  const events = captureAgentSessionEvents();
  captureTabToolsBindings();
  await withFreshWindow(async win => {
    await openSidebarBeside(win, fixtureUrl("shop.html"));

    await turn(win, "stream first-reply");
    const binding1 = lastTabToolsBinding();
    const before = await probeBinding(binding1);
    Assert.equal(before.status, 200, "(e) token works before the tab closes: 200");

    const conversation = chatWindow(win).conversation;
    const old = win.gBrowser.selectedTab;
    await openAndSelectTab(win, fixtureUrl("news.html"));
    BrowserTestUtils.removeTab(old);
    await sleep(500);

    // Through Chat.fetchWithHistory directly, staying in the same
    // conversation - the sidebar now shows a fresh one for the new tab.
    const { Chat } = ChromeUtils.importESModule("moz-src:///browser/components/aiwindow/models/Chat.sys.mjs");
    conversation.addUserMessage("stream after-tab-close");
    const fetchDone = Chat.fetchWithHistory({
      conversation,
      browsingContext: win.gBrowser.selectedBrowser.browsingContext,
      mode: "sidebar",
    });
    await waitConversationQuiet(conversation);
    await fetchDone;
    Assert.equal(
      lastAssistantTextOf(conversation),
      "after-tab-close",
      "(e) the next turn still replies normally after the tab closes"
    );

    Assert.ok(
      events.sessionsNew().length === 1 && events.sessionsLoad().length === 1 && events.sessionsLoad()[0].fresh === false,
      "(e) reconnecting used session/load on the same (still live) process - not a second session/new"
    );
    const binding2 = lastTabToolsBinding();
    Assert.ok(
      !!binding2 && binding2.token !== binding1.token,
      "(e) a fresh token was bound for the (new) tab beside the chat"
    );
    const afterClose = await probeBinding(binding1);
    Assert.equal(afterClose.status, 401, "(e) the old token now gets 401 once the bound tab closes");
    const fresh = await probeBinding(binding2);
    Assert.equal(fresh.status, 200, "(e) the fresh token works: 200");
  });
});

// (f) loadSession not advertised: falls back to session/new, and the chat
// still works, even across a crash.
add_task(async function test_without_load_session_a_crash_falls_back_to_session_new() {
  await useAcpTestAgent({
    env: { ACP_LOAD_SESSION: "0" },
    extra: { "browser.smartwindow.acp.sharedService": false },
  });
  const events = captureAgentSessionEvents();
  await withFreshWindow(async win => {
    await openSidebarBeside(win, fixtureUrl("shop.html"));

    await turn(win, "stream first-reply");
    await typeAndSend(win, "die");
    await sleep(1500);
    const t2 = await turn(win, "stream second-reply");
    Assert.equal(
      lastAssistantText(t2),
      "second-reply",
      "(f) without loadSession, the chat still works after a crash"
    );

    Assert.ok(
      events.sessionsNew().length === 2 && events.sessionsLoad().length === 0,
      "(f) reconnecting used a second session/new, never session/load"
    );
  });
});
