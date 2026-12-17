/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// SKK-301 unit 6, scenarios (a), (b) and (f) from the pre-landing Node/BiDi
// harness (picker-check.mjs): AcpAgentPicker.detect() only ever finds what's
// really on the search path or discovery directory it's given, and
// choose()'s prefs for "none" and "custom". (c), (d) and (e) need a real
// chat turn and the composer chip, so they're ported as browser-chrome
// (browser_acp_picker.js) instead.

const ACP_PREF = "browser.smartwindow.acp.enabled";
const SHARED_SERVICE_PREF = "browser.smartwindow.acp.sharedService";
const COMMAND_PREF = "browser.smartwindow.acp.command";
const ARGS_PREF = "browser.smartwindow.acp.args";
const ENV_PREF = "browser.smartwindow.acp.env";
const NAME_PREF = "browser.smartwindow.acp.agentName";
const SEARCH_DIRS_PREF = "browser.smartwindow.acp.agentSearchDirsOverride";
const DISCOVERY_DIR_PREF = "browser.smartwindow.acp.sharedServiceDiscoveryDir";

function freshTempDir(tag) {
  return PathUtils.join(PathUtils.tempDir, `skk301-picker-${tag}-${Services.uuid.generateUUID().toString().slice(1, -1)}`);
}

/** No fake binaries and no discovery file: detect() finds nothing. */
async function emptySearchPrefs() {
  const emptyDir = freshTempDir("empty");
  await IOUtils.makeDirectory(emptyDir, { ignoreExisting: true });
  Services.prefs.setStringPref(SEARCH_DIRS_PREF, emptyDir);
  Services.prefs.setStringPref(DISCOVERY_DIR_PREF, emptyDir);
}

registerCleanupFunction(() => {
  for (const pref of [ACP_PREF, SHARED_SERVICE_PREF, COMMAND_PREF, ARGS_PREF, ENV_PREF, NAME_PREF, SEARCH_DIRS_PREF, DISCOVERY_DIR_PREF]) {
    Services.prefs.clearUserPref(pref);
  }
});

// (a) Nothing installed: detect() is empty, and the starting choice is "none".
add_task(async function test_nothing_detected_with_no_fakes_on_the_search_path() {
  await emptySearchPrefs();
  const found = await AcpAgentPicker.detect();
  Assert.equal(found.length, 0, "(a) nothing detected with no fakes on the search path");
  const choice = AcpAgentPicker.currentChoiceId(found);
  Assert.equal(choice, "none", "(a) starting choice is none (acp.enabled is false by default)");
});

// (b) Each fake agent shows only when present.
add_task(async function test_only_goose_detected_when_only_its_binary_is_present() {
  await emptySearchPrefs();
  const dir = await makeFakeAgentDir(freshTempDir("goose-only"), ["goose"]);
  Services.prefs.setStringPref(SEARCH_DIRS_PREF, dir);
  const found = await AcpAgentPicker.detect();
  Assert.equal(found.length, 1, "(b) only one agent detected");
  Assert.equal(found[0].id, "goose", "(b) it's goose");
  Assert.equal(found[0].command, PathUtils.join(dir, "goose"), "(b) its command is the fake binary's own path");
});

add_task(async function test_only_claude_code_detected_when_only_its_binary_is_present() {
  await emptySearchPrefs();
  const dir = await makeFakeAgentDir(freshTempDir("claude-only"), ["claude-agent-acp"]);
  Services.prefs.setStringPref(SEARCH_DIRS_PREF, dir);
  const found = await AcpAgentPicker.detect();
  Assert.equal(found.length, 1, "(b) only one agent detected");
  Assert.equal(found[0].id, "claude-code", "(b) it's Claude Code");
});

add_task(async function test_only_skink_detected_when_only_its_discovery_file_exists() {
  await emptySearchPrefs();
  const dir = await makeSkinkDiscoveryDir(freshTempDir("skink-only"));
  Services.prefs.setStringPref(DISCOVERY_DIR_PREF, dir);
  const found = await AcpAgentPicker.detect();
  Assert.equal(found.length, 1, "(b) only one agent detected");
  Assert.equal(found[0].id, "skink", "(b) it's Skink");
  Assert.equal(found[0].sharedService, true, "(b) Skink is the shared-service candidate");
});

add_task(async function test_all_three_detected_when_all_three_are_present() {
  await emptySearchPrefs();
  const bins = await makeFakeAgentDir(freshTempDir("both"), ["goose", "claude-agent-acp"]);
  const discovery = await makeSkinkDiscoveryDir(freshTempDir("discovery"));
  Services.prefs.setStringPref(SEARCH_DIRS_PREF, bins);
  Services.prefs.setStringPref(DISCOVERY_DIR_PREF, discovery);
  const found = await AcpAgentPicker.detect();
  Assert.deepEqual(
    found.map(a => a.id),
    ["skink", "goose", "claude-code"],
    "(b) all three detected, in display order, when all three are present"
  );
});

// (f) Custom keeps today's raw command, args and env untouched.
add_task(async function test_choosing_custom_enables_acp_without_touching_the_raw_fields() {
  await emptySearchPrefs();
  Services.prefs.setStringPref(COMMAND_PREF, "/usr/bin/true");
  Services.prefs.setStringPref(ARGS_PREF, JSON.stringify(["--raw", "arg"]));
  Services.prefs.setStringPref(ENV_PREF, JSON.stringify({ RAW: "1" }));
  Services.prefs.setStringPref(NAME_PREF, "My own agent");
  Services.prefs.setBoolPref(ACP_PREF, false);
  Services.prefs.setBoolPref(SHARED_SERVICE_PREF, true);

  AcpAgentPicker.choose("custom", []);

  Assert.equal(Services.prefs.getBoolPref(ACP_PREF), true, "(f) choosing custom enables ACP");
  Assert.equal(Services.prefs.getBoolPref(SHARED_SERVICE_PREF), false, "(f) choosing custom turns sharedService off");
  Assert.equal(Services.prefs.getStringPref(COMMAND_PREF), "/usr/bin/true", "(f) the raw command is untouched");
  Assert.equal(Services.prefs.getStringPref(ARGS_PREF), JSON.stringify(["--raw", "arg"]), "(f) the raw args are untouched");
  Assert.equal(Services.prefs.getStringPref(ENV_PREF), JSON.stringify({ RAW: "1" }), "(f) the raw env is untouched");
  Assert.equal(Services.prefs.getStringPref(NAME_PREF), "My own agent", "(f) the raw agent name is untouched");
});

// Leave-it-better: choose()'s own existence check (mutant 9 guards this -
// see the unit's evidence) - an id that matches nothing in `detected` (a
// stale radio value from before a rescan, say) must write nothing rather
// than silently enable ACP with empty/undefined fields.
add_task(async function test_choosing_an_undetected_id_writes_nothing() {
  await emptySearchPrefs();
  Services.prefs.setBoolPref(ACP_PREF, false);
  const before = Services.prefs.getStringPref(COMMAND_PREF, "");

  AcpAgentPicker.choose("goose", []);

  Assert.equal(Services.prefs.getBoolPref(ACP_PREF), false, "choosing an id detect() didn't find leaves ACP off");
  Assert.equal(Services.prefs.getStringPref(COMMAND_PREF, ""), before, "and leaves the command pref untouched");
});
