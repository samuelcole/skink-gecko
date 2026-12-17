/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// A chat ending revokes its bound tab token, even
// when its tab stays open - the gap unit 3b left open (it only revoked on
// tab close, chat/session end via AcpAgent.shutdown(), and agent-connection
// end). ChatStore.deleteConversationById now notifies
// "smartwindow-conversation-deleted"; AcpAgent observes it (while the pref
// is on) and revokes the matching session's token.
//
// (a) Deleting the chat while its tab stays open: the old token gets 200,
// then 401 once the chat is gone.
// (b) sessionFor's robustness: after a tab close revokes a session's token
// out from under it (without AcpAgent ever hearing about it, unlike (a)),
// the next turn in the *same* chat, on a new tab, gets a session with a
// working token - sessionFor must notice the old one is dead and start a
// fresh session rather than hand the agent a token that would 401.

requestLongerTimeout(2);

const { AcpAgent } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/acp/AcpAgent.sys.mjs"
);

add_task(async function test_deleting_the_chat_revokes_its_tab_token() {
  await useAcpTestAgent();
  captureTabToolsBindings();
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

  const el = chatWindow(win);
  const convId = el.conversation?.id;
  await turn(win, "tool read_tab {}");
  const binding = lastTabToolsBinding();
  Assert.ok(!!binding && !!convId, "(a) captured the bound tab's token and conversation id");

  const before = await probeBinding(binding);
  Assert.equal(before.status, 200, "(a) token works before the chat is deleted: 200");
  Assert.equal(
    AcpAgent._connectionSessionCountForTesting(),
    1,
    "(a) the connection has one session registered for this (the only) chat"
  );

  const tabsBefore = win.gBrowser.tabs.length;
  await AIWindow.chatStore.deleteConversationById(convId);
  await sleep(500);
  Assert.equal(win.gBrowser.tabs.length, tabsBefore, "(a) the bound tab itself never closed");

  const after = await probeBinding(binding);
  Assert.equal(
    after.status,
    401,
    "(a) chat deleted while its tab stays open: old token now gets 401 (not 200)"
  );
  Assert.equal(
    AcpAgent._connectionSessionCountForTesting(),
    0,
    "(a) deleting the chat also drops its sessionId from the connection's own map, not just AcpAgent's conversationId map"
  );
});

add_task(async function test_a_tab_close_revoked_session_gets_a_fresh_one_on_its_next_turn() {
  await useAcpTestAgent();
  captureTabToolsBindings();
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

  const el = chatWindow(win);
  const conversation = el.conversation;
  const convId = conversation?.id;
  await turn(win, "tool read_tab {}");
  const oldBinding = lastTabToolsBinding();
  Assert.ok(!!oldBinding && !!convId, "(b) captured the first token and conversation id");

  const before = await probeBinding(oldBinding);
  Assert.equal(before.status, 200, "(b) first token works before its tab closes: 200");

  // A second tab keeps the window open through the close (as the lifecycle
  // check's (a) does), and becomes the tab beside the chat for the next
  // turn.
  const old = win.gBrowser.selectedTab;
  await openAndSelectTab(win, fixtureUrl("news.html"));
  BrowserTestUtils.removeTab(old);
  await sleep(1000);

  const afterClose = await probeBinding(oldBinding);
  Assert.equal(
    afterClose.status,
    401,
    "(b) the bound tab closed: old token now gets 401 (not 200)"
  );

  // The next turn, sent through the real entry point (Chat.fetchWithHistory
  // -> AcpAgent.runTurn) with the currently selected (new) tab's
  // browsingContext, staying in the *same* conversation - bypassing the
  // sidebar UI, which would otherwise show a fresh conversation for
  // whatever tab is now selected instead of continuing this one.
  const { Chat } = ChromeUtils.importESModule(
    "moz-src:///browser/components/aiwindow/models/Chat.sys.mjs"
  );
  conversation.addUserMessage("tool read_tab {}");
  await Chat.fetchWithHistory({
    conversation,
    browsingContext: win.gBrowser.selectedBrowser.browsingContext,
    mode: "sidebar",
  });
  await sleep(500);
  Assert.equal(conversation.id, convId, "(b) the next turn stayed in the same conversation");

  const newBinding = lastTabToolsBinding();
  Assert.notEqual(
    newBinding?.token,
    oldBinding.token,
    "(b) a fresh token was captured for the next turn (a new session, not the same dead one)"
  );

  const afterNewTurn = await probeBinding(newBinding);
  Assert.equal(
    afterNewTurn.status,
    200,
    "(b) after a tab close, the next turn's token works on the new tab: 200 (not 401)"
  );
});
