/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// SKK-301 unit 6, scenarios (c), (d) and (e) from the pre-landing Node/BiDi
// harness (picker-check.mjs): choosing an agent reaches it on the next chat
// turn, switching mid-chat ends the old connection, and choosing none turns
// ACP off and ends whatever connection was live. (detect() and choose()'s
// own prefs, needing no chat turn, are ported as xpcshell instead - see
// test_AcpAgentPicker.js.)

requestLongerTimeout(2);

add_task(async function test_choosing_goose_reaches_it_on_the_next_turn() {
  await SpecialPowers.pushPrefEnv({ set: Object.entries(acpPrefs({ acp: false })) });
  const dir = await makeFakeAgentDir(["goose"]);
  await SpecialPowers.pushPrefEnv({ set: Object.entries(pickerSearchPrefs({ searchDirs: dir })) });
  registerCleanupFunction(shutdownAcpAgent);

  forceChatIntent();
  const detected = await detectAgents();
  Assert.ok(
    detected.some(a => a.id === "goose"),
    "(c) choose() saw goose among the detected agents"
  );
  await chooseAgent("goose");
  const snap = acpPrefSnapshot();
  Assert.ok(
    snap.enabled === true &&
      snap.sharedService === false &&
      snap.command === PathUtils.join(dir, "goose") &&
      snap.args === JSON.stringify(["acp"]) &&
      snap.agentName === "goose",
    "(c) choosing goose wrote command/args/agentName/enabled, and left sharedService off"
  );

  const win = window;
  await openSidebarBeside(win, fixtureUrl("shop.html"));
  registerCleanupFunction(async () => {
    if (AIWindow.isAIWindowActive(win)) {
      AIWindow.toggleAIWindow(win, false, "other");
    }
    for (const tab of [...win.gBrowser.tabs].slice(1)) {
      BrowserTestUtils.removeTab(tab);
    }
  });
  const t = await turn(win, "stream hello from the picker");
  Assert.equal(
    lastAssistantText(t),
    "hello from the picker",
    "(c) the chosen agent actually replies on the chat turn"
  );
  const chip = agentChip(win);
  Assert.ok(
    chip.found && /goose/.test(chip.label ?? ""),
    "(c) the composer shows the chosen agent, not Smart Window's own model"
  );
});

add_task(async function test_switching_agents_mid_chat_ends_the_old_connection() {
  await SpecialPowers.pushPrefEnv({ set: Object.entries(acpPrefs({ acp: false })) });
  const dir = await makeFakeAgentDir(["goose", "claude-agent-acp"]);
  await SpecialPowers.pushPrefEnv({ set: Object.entries(pickerSearchPrefs({ searchDirs: dir })) });
  registerCleanupFunction(shutdownAcpAgent);
  captureTabToolsBindings();
  forceChatIntent();

  await chooseAgent("goose");
  const win = window;
  await openSidebarBeside(win, fixtureUrl("shop.html"));
  registerCleanupFunction(async () => {
    if (AIWindow.isAIWindowActive(win)) {
      AIWindow.toggleAIWindow(win, false, "other");
    }
    for (const tab of [...win.gBrowser.tabs].slice(1)) {
      BrowserTestUtils.removeTab(tab);
    }
  });
  await turn(win, "tool read_tab {}");
  const binding = lastTabToolsBinding();
  Assert.ok(!!binding, "(d) captured the first agent's bound token");
  const before = await probeBinding(binding);
  Assert.equal(before.status, 200, "(d) token works before switching: 200");

  await chooseAgent("claude-code");
  const after = await probeBinding(binding);
  Assert.equal(after.status, 401, "(d) switching to Claude Code ended the old connection: old token now 401");
  const snap = acpPrefSnapshot();
  Assert.equal(snap.agentName, "Claude Code", "(d) prefs now point at Claude Code");
});

add_task(async function test_choosing_none_turns_acp_off_and_ends_the_connection() {
  await SpecialPowers.pushPrefEnv({ set: Object.entries(acpPrefs({ acp: false })) });
  const dir = await makeFakeAgentDir(["goose"]);
  await SpecialPowers.pushPrefEnv({ set: Object.entries(pickerSearchPrefs({ searchDirs: dir })) });
  registerCleanupFunction(shutdownAcpAgent);
  captureTabToolsBindings();
  forceChatIntent();

  await chooseAgent("goose");
  const win = window;
  await openSidebarBeside(win, fixtureUrl("shop.html"));
  registerCleanupFunction(async () => {
    if (AIWindow.isAIWindowActive(win)) {
      AIWindow.toggleAIWindow(win, false, "other");
    }
    for (const tab of [...win.gBrowser.tabs].slice(1)) {
      BrowserTestUtils.removeTab(tab);
    }
  });
  await turn(win, "tool read_tab {}");
  const binding = lastTabToolsBinding();
  Assert.ok(!!binding, "(e) captured a token while an agent was chosen");

  await chooseAgent("none");
  const snap = acpPrefSnapshot();
  Assert.equal(snap.enabled, false, "(e) choosing none turned acp.enabled off");
  const after = await probeBinding(binding);
  Assert.equal(after.status, 401, "(e) choosing none ended the old connection: old token now 401");
  const chip = agentChip(win);
  Assert.ok(
    chip.found === true && chip.modes.length === 0 && !/goose/i.test(chip.label ?? ""),
    "(e) with none chosen, the chip shows Smart Window's own model, not the old agent (pref-off behavior)"
  );
});
