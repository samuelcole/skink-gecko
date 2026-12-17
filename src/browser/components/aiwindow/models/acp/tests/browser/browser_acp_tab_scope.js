/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// Tab scope: PageActions' pageBrowser() must resolve the ACP-bound tab from
// AcpTabTools' scope object, never fall back to the window's currently
// selected tab. list_page_tools and point_at_text aren't in AcpTabTools'
// own ACTS set (unlike choose_on_page/open_in_tab/call_page_tool), so only
// that hook stands between a tab switch and acting on the wrong page.
//
// Also covers the live AcpTabTools.bind() `get browser()`: after the bound
// tab moves to another window, a tool-call permission request must target
// that new window, not the one the tab left.

add_task(async function test_tab_scope_bound_tab_not_selected_tab() {
  await useAcpTestAgent();
  const win = window;
  await openSidebarBeside(win, fixtureUrl("tools.html"));

  registerCleanupFunction(async () => {
    if (AIWindow.isAIWindowActive(win)) {
      AIWindow.toggleAIWindow(win, false, "other");
    }
    for (const tab of [...win.gBrowser.tabs].slice(1)) {
      BrowserTestUtils.removeTab(tab);
    }
  });

  let t = await turn(win, "tool list_page_tools {}");
  Assert.ok(
    /increment/.test(lastAssistantText(t)),
    "list_page_tools, still on the bound tab, sees the tools page's own tool"
  );

  await typeAndSend(win, "later 1 list_page_tools {}");
  const newsTab1 = await openAndSelectTab(win, fixtureUrl("news.html"));
  await sleep(2000);
  let lastCall = acpCallLog().at(-1);
  Assert.ok(
    /increment/.test(lastCall?.text ?? "") && /tools\.html/.test(lastCall?.text ?? ""),
    "a tab switch mid-turn: list_page_tools still gets the bound (tools) tab, not the selected (news) one"
  );
  BrowserTestUtils.removeTab(newsTab1);
  win.gBrowser.selectedTab = win.gBrowser.tabs[0];
  await waitTurn(win);

  await typeAndSend(win, 'later 1 point_at_text {"quote":"Counter"}');
  const newsTab2 = await openAndSelectTab(win, fixtureUrl("news.html"));
  await sleep(2000);
  lastCall = acpCallLog().at(-1);
  Assert.ok(
    /ok.{0,3}true/.test(lastCall?.text ?? "") && /Counter/.test(lastCall?.text ?? ""),
    "a tab switch mid-turn: point_at_text still gets the bound (tools) tab, not the selected (news) one"
  );
  BrowserTestUtils.removeTab(newsTab2);
  win.gBrowser.selectedTab = win.gBrowser.tabs[0];
  await waitTurn(win);
});

add_task(async function test_askPermission_targets_the_tab_after_it_moves() {
  await useAcpTestAgent();
  const win = window;
  await openSidebarBeside(win, fixtureUrl("shop.html"));
  const movedTab = win.gBrowser.selectedTab;

  // read_tab first, to bind the token before the move - the same shape the
  // real product binds on the first tool call of a chat.
  await turn(win, "tool read_tab {}");

  // Keeps the source window open once its only tab moves away, the same way
  // AcpTabTools' own move-handling checks do.
  win.gBrowser.addTab(fixtureUrl("news.html"), {
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await sleep(300);
  const newWin = win.OpenBrowserWindow();
  await BrowserTestUtils.waitForEvent(newWin, "load");
  await sleep(1000);
  newWin.gBrowser.adoptTab(movedTab, { tabIndex: 0, selectTab: true });
  await sleep(1500);

  try {
    // The dialog this asks for is a tab modal on the moved tab's own
    // browsingContext, which only resolves to the new window if
    // AcpTabTools.bind()'s `browser` getter is read live.
    await typeAndSend(win, "ask write_note");
    const c = await answerConfirm(newWin, true);
    const t = await waitTurn(win);
    Assert.equal(
      c.answered,
      "accept",
      "after the tab moves to another window, the permission dialog shows there, not where the tab used to be"
    );
    Assert.ok(
      /allow\./.test(lastAssistantText(t)),
      "the agent sees the allow outcome once the moved tab's dialog is answered"
    );

    const stillOld = await answerConfirm(win, true);
    Assert.equal(
      stillOld.answered,
      null,
      "no dialog is left behind in the window the tab moved out of"
    );
  } finally {
    if (AIWindow.isAIWindowActive(win)) {
      AIWindow.toggleAIWindow(win, false, "other");
    }
    await BrowserTestUtils.closeWindow(newWin);
    for (const tab of [...win.gBrowser.tabs]) {
      if (win.gBrowser.tabs.length > 1) {
        BrowserTestUtils.removeTab(tab);
      }
    }
  }
});
