/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// SKK-302: when an agent's own ask-first mode and Firefox's own rule for a
// non-read-only publisher tool both fire for the same real call, the user
// used to see two separate dialogs asking the same thing. Now the agent's
// own card is the only one shown: PageActions.sys.mjs's confirm() treats a
// very recent agent-granted permission as already answered for the real
// tool call that follows it (AcpAgent.consumeRecentGrant).

add_task(async function test_a_one_card_covers_both_asks_and_the_tool_runs() {
  await useAcpTestAgent();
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

  // Opened the way browser_acp_core_flow.js does, which waits for the
  // page's WebMCP tools to register before the turn ends.
  const opened = await turn(win, `tool open_in_tab {"url":"${fixtureUrl("tools.html")}"}`);
  Assert.ok(/increment/.test(lastAssistantText(opened)), "the page's tools are listed");

  await typeAndSend(win, `askandcall call_page_tool {"name":"increment"}`);
  const c = await answerConfirm(win, true);
  Assert.equal(c.answered, "accept", "the agent's own card is answered");

  const t = await waitTurn(win);
  Assert.ok(
    !dialogShowing(win),
    "no second card for the real call this same grant already covers"
  );
  Assert.ok(
    /value.{0,6}1/.test(lastAssistantText(t)),
    "the real tool ran once, after a single answer"
  );
});

add_task(async function test_b_denying_the_agents_card_stops_the_call() {
  await useAcpTestAgent();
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

  // Opened the way browser_acp_core_flow.js does, which waits for the
  // page's WebMCP tools to register before the turn ends.
  const opened = await turn(win, `tool open_in_tab {"url":"${fixtureUrl("tools.html")}"}`);
  Assert.ok(/increment/.test(lastAssistantText(opened)), "the page's tools are listed");

  await typeAndSend(win, `askandcall call_page_tool {"name":"increment"}`);
  const c = await answerConfirm(win, false);
  Assert.equal(c.answered, "cancel", "the agent's own card is denied");

  const t = await waitTurn(win);
  Assert.ok(
    /Permission outcome: deny\./.test(lastAssistantText(t)),
    "denying the agent's own card stops it before the real tool runs"
  );
});
