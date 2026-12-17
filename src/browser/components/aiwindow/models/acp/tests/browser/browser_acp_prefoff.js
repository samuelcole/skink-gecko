/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// With browser.smartwindow.acp.enabled off (the default), Smart Window must
// behave as stock: no agent-status chip, and AcpAgent.sys.mjs never loaded
// at all - only reading whether the module registry already has it, never
// importing it fresh (that alone would satisfy "never loaded").

add_task(async function test_pref_off_no_agent_chip_and_module_unloaded() {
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
      "the chip shows Smart Window's own model, not an agent status"
    );

    Assert.ok(
      !Cu.isESModuleLoaded(
        "moz-src:///browser/components/aiwindow/models/acp/AcpAgent.sys.mjs"
      ),
      "AcpAgent.sys.mjs is never loaded while the pref is off"
    );
  } finally {
    if (AIWindow.isAIWindowActive(win)) {
      AIWindow.toggleAIWindow(win, false, "other");
    }
    await SpecialPowers.popPrefEnv();
  }
});
