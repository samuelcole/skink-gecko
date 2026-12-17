/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// SKK-301 units 3b and 8: does AcpTabTools revoke a chat's bound token - a
// 401 at the HTTP layer, not a 200 - when (a) its bound tab closes, (b) the
// chat or ACP session ends (AcpAgent.shutdown()), or (c) the agent
// connection ends on its own (the subprocess exits without
// AcpAgent.shutdown() being called)? A tab moved to another window is the
// control: that must stay live, unless the move empties its window, which
// closes right behind the tab without a close of its own. Ported from the
// pre-landing Node/BiDi harness's lifecycle-check.mjs. Each scenario gets
// its own fresh window, closed in its own task, so a regression that leaves
// one hanging only fails that scenario.

requestLongerTimeout(4);

/** Opens `win`'s sidebar beside `url` and binds its token with one turn. */
async function bindToken(win, url) {
  captureTabToolsBindings();
  await openSidebarBeside(win, url);
  await turn(win, "tool read_tab {}");
  return lastTabToolsBinding();
}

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

// (a) Tab close: the bound tab closes mid-chat.
add_task(async function test_tab_close_revokes_the_token() {
  await useAcpTestAgent();
  await withFreshWindow(async win => {
    const binding = await bindToken(win, fixtureUrl("shop.html"));
    Assert.ok(!!binding, "(a) captured the bound tab's token");
    const before = await probeBinding(binding);
    Assert.equal(before.status, 200, "(a) token works before the tab closes: 200");

    const old = win.gBrowser.selectedTab;
    await openAndSelectTab(win, fixtureUrl("news.html"));
    BrowserTestUtils.removeTab(old);
    await sleep(500);

    const after = await probeBinding(binding);
    Assert.equal(after.status, 401, "(a) bound tab closed: old token now gets 401 (not 200)");
  });
});

// Control: moving the bound tab to another window is not a close. A second
// tab keeps the source window open through the move (a window's only tab
// moving closes the window right behind it - that's the next scenario).
add_task(async function test_moving_the_bound_tab_to_another_window_does_not_revoke() {
  await useAcpTestAgent();
  await withFreshWindow(async win => {
    const binding = await bindToken(win, fixtureUrl("shop.html"));
    Assert.ok(!!binding, "(control) captured token for the move case");
    const tab = win.gBrowser.selectedTab;
    win.gBrowser.addTab(fixtureUrl("news.html"), {
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    });
    await sleep(300);
    const newWin = await BrowserTestUtils.openNewBrowserWindow();
    try {
      await sleep(500);
      newWin.gBrowser.adoptTab(tab, { tabIndex: 0, selectTab: true });
      await sleep(1500);
      const after = await probeBinding(binding);
      Assert.equal(
        after.status,
        200,
        "(control) tab moved to another window, source window stays open: token still works (200, not 401)"
      );
    } finally {
      await BrowserTestUtils.closeWindow(newWin);
    }
  });
});

// Control 2: moving a window's only tab elsewhere closes that window right
// behind it - genuinely gone, unlike the control above, so the token should
// not survive it either.
add_task(async function test_moving_a_windows_only_tab_closes_it_behind_the_tab() {
  await useAcpTestAgent();
  const srcWin = await BrowserTestUtils.openNewBrowserWindow();
  let destWin;
  try {
    const binding = await bindToken(srcWin, fixtureUrl("shop.html"));
    Assert.ok(!!binding, "(control 2) captured token");
    const tab = srcWin.gBrowser.selectedTab;
    destWin = await BrowserTestUtils.openNewBrowserWindow();
    await sleep(500);
    destWin.gBrowser.adoptTab(tab, { tabIndex: 0, selectTab: true });
    await sleep(1500);
    const after = await probeBinding(binding);
    Assert.equal(
      after.status,
      401,
      "(control 2) the window closed behind its only, moved tab: old token now gets 401"
    );
  } finally {
    if (!srcWin.closed) {
      await BrowserTestUtils.closeWindow(srcWin);
    }
    if (destWin && !destWin.closed) {
      await BrowserTestUtils.closeWindow(destWin);
    }
  }
});

// (b) Chat/session end: AcpAgent.shutdown(), the same call Smart Window's
// chat-end paths make.
add_task(async function test_agent_shutdown_revokes_the_token() {
  await useAcpTestAgent();
  await withFreshWindow(async win => {
    const binding = await bindToken(win, fixtureUrl("shop.html"));
    Assert.ok(!!binding, "(b) captured token");
    // No wait after shutdown(): it must revoke synchronously, not only once
    // the kill it starts eventually finishes and the connection's own
    // onExit() catches up - that's scenario (c)'s path, and would otherwise
    // mask shutdown() dropping its own revoke loop.
    shutdownAcpAgent();
    const after = await probeBinding(binding);
    Assert.equal(
      after.status,
      401,
      "(b) AcpAgent.shutdown() ended the session: old token now gets 401 (not 200)"
    );
  });
});

// (c) Connection end: the agent subprocess exits on its own, without
// AcpAgent.shutdown() ever being called.
add_task(async function test_agent_process_exiting_on_its_own_revokes_the_token() {
  await useAcpTestAgent();
  await withFreshWindow(async win => {
    const binding = await bindToken(win, fixtureUrl("shop.html"));
    Assert.ok(!!binding, "(c) captured token");
    await typeAndSend(win, "die");
    await sleep(1500);
    const after = await probeBinding(binding);
    Assert.equal(
      after.status,
      401,
      "(c) the agent process exited on its own: old token now gets 401 (not 200)"
    );
  });
});
