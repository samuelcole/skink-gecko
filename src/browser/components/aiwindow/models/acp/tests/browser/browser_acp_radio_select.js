/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// SKK-301 unit 7, Tasks B and D: the agent picker's radio must show the
// current choice as selected in the rendered DOM (not just in the Setting's
// own cached value), and choosing an agent other than none must grey out
// Smart Window's own model setting with a note; choosing none must restore
// it, keeping whatever model was already chosen. Ported from the
// pre-landing Node/BiDi harness's radio-select-check.mjs.

requestLongerTimeout(2);

async function withSettingsTab(win, label, run) {
  const tab = await openSmartWindowSettings(win);
  try {
    Assert.ok(
      !!tab.linkedBrowser.contentDocument.getElementById("agentSelection"),
      `${label} settings opened with the agent picker rendered`
    );
    await run(tab);
  } finally {
    BrowserTestUtils.removeTab(tab);
  }
}

// (a) ACP off from the start: the pane must show "none" selected, not blank.
add_task(async function test_none_shows_selected_with_acp_off_from_the_start() {
  await SpecialPowers.pushPrefEnv({
    set: Object.entries({ ...acpPrefs({ acp: false }), ...pickerSearchPrefs() }),
  });
  registerCleanupFunction(shutdownAcpAgent);

  await withSettingsTab(window, "(a)", async tab => {
    const pane = await waitForAgentPane(tab, "none");
    Assert.equal(pane.groupValue, "none", "(a) the radio group's own value is none");
    Assert.deepEqual(
      pane.checkedRadios,
      ["none"],
      "(a) the rendered DOM shows the none radio checked, not blank"
    );
    Assert.equal(pane.modelDisabled, false, "(a) model setting stays enabled with none chosen");
    Assert.equal(pane.noteHidden, true, "(a) the agent note is hidden with none chosen");
  });
});

// (b) Choose goose, then reopen the pane: it must show goose selected, and
// grey out + explain the model setting.
add_task(async function test_goose_shows_selected_after_choosing_it_and_reopening() {
  await SpecialPowers.pushPrefEnv({ set: Object.entries(acpPrefs({ acp: false })) });
  const dir = await makeFakeAgentDir(["goose"]);
  await SpecialPowers.pushPrefEnv({ set: Object.entries(pickerSearchPrefs({ searchDirs: dir })) });
  registerCleanupFunction(shutdownAcpAgent);

  const detected = await detectAgents();
  Assert.ok(
    detected.length === 1 && detected[0].id === "goose",
    "(b) goose detected"
  );
  const chosen = await chooseAgent("goose");
  Assert.ok(chosen.includes("goose"), "(b) choose(goose) saw it among detected");

  await withSettingsTab(window, "(b)", async tab => {
    const pane = await waitForAgentPane(tab, "goose");
    Assert.equal(pane.groupValue, "goose", "(b) the radio group's own value is goose");
    Assert.deepEqual(
      pane.checkedRadios,
      ["goose"],
      "(b) the rendered DOM shows the goose radio checked"
    );
    Assert.equal(pane.modelDisabled, true, "(b) model setting is disabled with an agent chosen");
    Assert.equal(pane.noteHidden, false, "(b) the agent note shows with an agent chosen");
  });
});

// (d) Choose goose with a model already saved, switch to none, reopen: the
// model setting re-enables and the saved model choice is untouched.
add_task(async function test_none_restores_the_model_setting_and_its_saved_choice() {
  await SpecialPowers.pushPrefEnv({
    set: Object.entries({
      ...acpPrefs({ acp: false }),
      "browser.smartwindow.firstrun.modelChoice": "2",
    }),
  });
  const dir = await makeFakeAgentDir(["goose"]);
  await SpecialPowers.pushPrefEnv({ set: Object.entries(pickerSearchPrefs({ searchDirs: dir })) });
  registerCleanupFunction(shutdownAcpAgent);

  await chooseAgent("goose");
  const before = Services.prefs.getStringPref("browser.smartwindow.firstrun.modelChoice", "");
  Assert.equal(before, "2", "(d) a model was already chosen before switching to an agent");

  await chooseAgent("none");
  const after = Services.prefs.getStringPref("browser.smartwindow.firstrun.modelChoice", "");
  Assert.equal(after, before, "(d) choosing none left the saved model choice untouched");

  await withSettingsTab(window, "(d)", async tab => {
    const pane = await waitForAgentPane(tab, "none");
    Assert.equal(pane.modelDisabled, false, "(d) choosing none re-enables the model setting");
    Assert.equal(pane.noteHidden, true, "(d) choosing none hides the agent note");
  });
});
