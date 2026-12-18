/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// SKK-302: every permission ask while an outside agent drives the chat is
// an Allow/Deny card. These cover what the cards do around the edges: a
// grant's reuse window expiring, Stop settling a card Firefox raised, only
// the card's own chat answering it, and a saved card nothing waits on.

const { AcpAgent } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/acp/AcpAgent.sys.mjs"
);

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

add_task(async function test_d_a_grant_expires_after_ten_seconds() {
  const win = window;
  await besideTools(win);

  // A grant that no call consumes.
  await typeAndSend(win, "ask write_note");
  await answerConfirm(win, true);
  await waitTurn(win);
  await sleep(10500);

  await typeAndSend(win, `tool call_page_tool {"name":"increment"}`);
  const c = await answerConfirm(win, false);
  Assert.equal(c.answered, "cancel", "past the window, Firefox asks on its own");
  await waitTurn(win);
});

add_task(async function test_e_stop_settles_firefoxs_own_card() {
  const win = window;
  await besideTools(win);

  await typeAndSend(win, `tool call_page_tool {"name":"increment"}`);
  await TestUtils.waitForCondition(() => dialogShowing(win), "Firefox's own card appears");
  stopGeneration(win);
  await TestUtils.waitForCondition(() => !dialogShowing(win), "Stop settles Firefox's own card too");
  await TestUtils.waitForCondition(
    () => /declined\. Nothing was run/.test(acpCallLog().at(-1)?.text ?? ""),
    "the waiting call returns as not allowed, instead of hanging"
  );

  // The chat isn't left stuck behind it: the next turn runs.
  const t = await turn(win, "tool read_tab {}");
  Assert.ok(/read_tab said/.test(lastAssistantText(t)), "a turn after Stop still runs");
});

add_task(async function test_f_only_the_cards_own_chat_can_answer_it() {
  const win = window;
  await besideTools(win);
  const el = chatWindow(win);

  await typeAndSend(win, "ask write_note");
  await TestUtils.waitForCondition(() => dialogShowing(win), "the agent's card appears");
  const card = el.conversation.messages.findLast(
    m => m.toolUIData?.uiType === "agent-permission-confirmation"
  ).toolUIData;
  const other = { id: "some-other-chat", messages: [] };
  Assert.ok(
    !AcpAgent.handleAgentPermissionUpdate(
      { toolCallId: card.toolCallId, updateType: "agent-permission-answer", updateData: { allow: true } },
      other
    ),
    "an answer from another chat is ignored"
  );
  Assert.ok(dialogShowing(win), "and the card still waits");
  await answerConfirm(win, false);
  const t = await waitTurn(win);
  Assert.ok(/deny\./.test(lastAssistantText(t)), "its own chat's answer still counts");
});

add_task(async function test_g_a_card_nothing_waits_on_disables_on_click() {
  const win = window;
  await besideTools(win);
  const el = chatWindow(win);

  // As if saved mid-ask and reopened after a restart: a card in the chat
  // that no live ask is waiting on.
  const id = "agent-permission-stale";
  el.conversation.addUIToolToCurrentMessage(
    id,
    { uiType: "agent-permission-confirmation", properties: { question: "Allow?", detail: "", answered: false } },
    { emitComplete: false }
  );
  Assert.ok(dialogShowing(win), "the stale card shows as unanswered");
  el.handleToolUIUpdate({ toolCallId: id, updateType: "agent-permission-answer", updateData: { allow: true } });
  Assert.ok(!dialogShowing(win), "clicking it only disables it");
});
