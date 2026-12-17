/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// With browser.smartwindow.acp.enabled off (the default), Smart Window must
// behave as stock: no agent-status chip, ever, whatever an earlier chat's
// agent session left behind. Doesn't check AcpAgent.sys.mjs's own module
// load state: that's a process-wide cache other tests in the same run (any
// ACP-enabled one) also populate, so it can't tell this test's own pref
// gate apart from one loaded earlier in the same browser.

add_task(async function test_pref_off_no_agent_chip_even_after_an_earlier_agent_chat() {
  await SpecialPowers.pushPrefEnv({
    set: Object.entries(acpPrefs({ acp: false, name: "unused" })),
  });

  const win = window;
  await openSidebarBeside(win, fixtureUrl("shop.html"));
  try {
    const chip = agentChip(win);
    Assert.ok(chip.found, "the model chip renders with the pref off");
    Assert.equal(chip.modes.length, 0, "no agent modes are offered with the pref off");
    Assert.ok(
      !/Test double|unused/.test(chip.label ?? ""),
      "the chip shows Smart Window's own model, not an agent status - even if an agent ran in this browser already"
    );
  } finally {
    if (AIWindow.isAIWindowActive(win)) {
      AIWindow.toggleAIWindow(win, false, "other");
    }
    await SpecialPowers.popPrefEnv();
  }
});
