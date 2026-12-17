/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// SKK-301 unit 4, item 7: when the bound tab moves to another window
// (TabClose with detail.adoptedBy, then a docShell swap), does AcpTabTools
// rebind the token to the browser that now holds the chat's tab, so tool
// calls read its real content instead of answering "the tab has been
// closed"? And after the move, does the token still reach only that one
// tab - not whichever tab happens to be selected in the new window? Ported
// from the pre-landing Node/BiDi harness's move-rebind-check.mjs. (The
// askPermission-targets-the-tab-after-it-moves case is already covered by
// browser_acp_tab_scope.js.)
//
// Before the fix: AcpTabTools.bind() freezes `browser` once; a move leaves
// it pointing at the detached old <browser>, so read_tab answers "the tab
// this chat was opened beside has been closed." even though the content is
// alive in the new window.

requestLongerTimeout(2);

/** Moves `win`'s bound (selected) tab to a brand-new window, as the
 * lifecycle check's control-tab-move does, giving TabClose, SwapDocShells
 * and EndSwapDocShells time to all settle. Returns the destination window.
 */
async function moveToNewWindow(win) {
  const tab = win.gBrowser.selectedTab;
  win.gBrowser.addTab(fixtureUrl("news.html"), {
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await sleep(300);
  const newWin = await BrowserTestUtils.openNewBrowserWindow();
  await sleep(1000);
  newWin.gBrowser.adoptTab(tab, { tabIndex: 0, selectTab: true });
  await sleep(1500);
  return newWin;
}

add_task(async function test_read_tab_reads_the_moved_tabs_real_content() {
  await useAcpTestAgent();
  captureTabToolsBindings();
  const win = await BrowserTestUtils.openNewBrowserWindow();
  let newWin;
  try {
    await openSidebarBeside(win, fixtureUrl("shop.html"));
    await turn(win, "tool read_tab {}");
    const binding = lastTabToolsBinding();
    Assert.ok(!!binding, "captured the bound tab's token");

    newWin = await moveToNewWindow(win);
    const after = await probeBinding(binding);
    const text = JSON.parse(after.body ?? "{}").result?.content?.[0]?.text ?? "";
    Assert.equal(after.status, 200, "read_tab still authenticates after the move");
    Assert.ok(/\/shop/.test(text), "after the move, read_tab reads the moved tab's real content");
    Assert.ok(!/has been closed/.test(text), "...not \"has been closed\"");
  } finally {
    if (newWin && !newWin.closed) {
      await BrowserTestUtils.closeWindow(newWin);
    }
    if (!win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
  }
});

// Tab scope after the move: a second tab exists in the destination window
// and is the one selected there, but the token must still resolve to the
// bound (moved) tab for a read, and must still refuse an act (not in ACTS'
// read-only set) while a different tab is selected - never falling back to
// "whichever tab is selected in this window" once bind() no longer holds a
// frozen browser reference.
add_task(async function test_tab_scope_is_held_after_the_move() {
  await useAcpTestAgent();
  captureTabToolsBindings();
  const win = await BrowserTestUtils.openNewBrowserWindow();
  let newWin;
  try {
    await openSidebarBeside(win, fixtureUrl("shop.html"));
    await turn(win, "tool read_tab {}");
    const binding = lastTabToolsBinding();
    Assert.ok(!!binding, "captured token");

    newWin = await moveToNewWindow(win);
    // OpenBrowserWindow gave the destination window its own starting blank
    // tab alongside the adopted one; select that one so the bound tab is no
    // longer newWin.gBrowser.selectedBrowser.
    const other = newWin.gBrowser.tabs.find(t => t !== newWin.gBrowser.selectedTab);
    Assert.ok(!!other, "selected a different tab in the destination window");
    newWin.gBrowser.selectedTab = other;
    await sleep(300);

    const read = await probeBinding(binding);
    const readText = JSON.parse(read.body ?? "{}").result?.content?.[0]?.text ?? "";
    Assert.equal(read.status, 200, "read_tab still authenticates");
    Assert.ok(
      /\/shop/.test(readText) && !/\/news/.test(readText),
      "read_tab still reads the bound (moved) tab, not the selected (news) one, after the move"
    );

    const act = await postMcp(binding.url, { token: binding.token }, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "open_in_tab", arguments: { url: fixtureUrl("tools.html") } },
    });
    const actText = JSON.parse(act.body ?? "{}").result?.content?.[0]?.text ?? "";
    Assert.ok(
      /looking at another tab/.test(actText),
      "an act while another tab is selected in the destination window still refuses (tab scope held after the move)"
    );
  } finally {
    if (newWin && !newWin.closed) {
      await BrowserTestUtils.closeWindow(newWin);
    }
    if (!win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
  }
});
