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

/** The sidebar chat beside tools.html, its WebMCP tools registered. */
async function besideTools(win) {
  await useAcpTestAgent();
  await openSidebarBeside(win, fixtureUrl("shop.html"));
  registerCleanupFunction(async () => {
    if (AIWindow.isAIWindowActive(win)) {
      AIWindow.toggleAIWindow(win, false, "other");
    }
    for (const tab of [...win.gBrowser.tabs].slice(1)) {
      BrowserTestUtils.removeTab(tab);
    }
  });
  const opened = await turn(win, `tool open_in_tab {"url":"${fixtureUrl("tools.html")}"}`);
  Assert.ok(/increment/.test(lastAssistantText(opened)), "the page's tools are listed");
}

add_task(async function test_c_a_grant_covers_only_the_next_call() {
  const win = window;
  await besideTools(win);

  await typeAndSend(win, `askandcall call_page_tool {"name":"increment"}`);
  Assert.equal((await answerConfirm(win, true)).answered, "accept", "the agent's card is allowed");
  let t = await waitTurn(win);
  Assert.ok(/value.{0,6}1/.test(lastAssistantText(t)), "the covered call ran");

  // The same tool again, straight away, without a new grant.
  await typeAndSend(win, `tool call_page_tool {"name":"increment"}`);
  const c = await answerConfirm(win, false);
  Assert.equal(c.answered, "cancel", "a second call asks again: one grant covers one call");
  Assert.ok(/increment/.test(c.title), "and Firefox's own card names the tool");
  t = await waitTurn(win);
  Assert.ok(/declined/.test(lastAssistantText(t)), "denying it stops the call");
});
