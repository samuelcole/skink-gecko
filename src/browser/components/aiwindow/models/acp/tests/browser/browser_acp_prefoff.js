/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// With browser.smartwindow.acp.enabled off (the default), Smart Window must
// behave as stock: no agent-status chip, ever, whatever an earlier chat's
// agent session left behind. AcpAgent.sys.mjs keeps the last session's modes
// in a module-level variable even after a session ends (so the chip can
// still show an agent's last-known mode while the pref is briefly toggled
// off and on in the same chat) - this test sets that state up itself, with
// a real turn against the test-double agent, rather than depending on an
// earlier test file in the same mochitest run to have left it behind. That
// also means it isn't checking AcpAgent.sys.mjs's own module load state:
// that's a process-wide cache other ACP-enabled tests in the same run
// populate too, so it can't tell this test's own pref gate apart from one
// loaded earlier in the same browser.

add_task(async function test_pref_off_no_agent_chip_even_after_an_earlier_agent_chat() {
  const win = window;

  await useAcpTestAgent();
  await openSidebarBeside(win, fixtureUrl("shop.html"));
  const chipWhileOn = agentChip(win);
  Assert.ok(
    /Test double/.test(chipWhileOn.label ?? ""),
    "sets up its own state: a real turn leaves the agent's modes behind"
  );
  await turn(win, "mode auto");
  if (AIWindow.isAIWindowActive(win)) {
    AIWindow.toggleAIWindow(win, false, "other");
  }

  await SpecialPowers.pushPrefEnv({
    set: Object.entries(acpPrefs({ acp: false, name: "unused" })),
  });

  await openSidebarBeside(win, fixtureUrl("shop.html"));
  try {
    const chip = agentChip(win);
    Assert.ok(chip.found, "the model chip renders with the pref off");
    Assert.equal(chip.modes.length, 0, "no agent modes are offered with the pref off");
    Assert.ok(
      !/Test double|unused/.test(chip.label ?? ""),
      "the chip shows Smart Window's own model, not an agent status - even right after this chat's own agent turn"
    );
  } finally {
    if (AIWindow.isAIWindowActive(win)) {
      AIWindow.toggleAIWindow(win, false, "other");
    }
  }
});
