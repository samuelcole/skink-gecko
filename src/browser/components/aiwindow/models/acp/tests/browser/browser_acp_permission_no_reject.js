/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// AcpAgent.sys.mjs's askPermission reads (ok ? allow : reject).optionId once
// the user answers the tab-modal dialog. When the agent offers only an
// allow option - no reject option at all - and the user clicks "No", that
// read throws (reject is undefined), and the throw escapes #onAgentMessage's
// await of onPermission in both transports: the agent's
// session/request_permission is never answered, and the turn hangs forever.
// This answers it with {outcome: "cancelled"} instead.

requestLongerTimeout(2);

add_task(async function test_a_no_with_no_reject_option_does_not_hang_the_agent() {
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

  await typeAndSend(win, "asknoreject write_note");
  const c = await answerConfirm(win, false);
  Assert.equal(c.answered, "cancel", "the permission dialog is answered 'No'");

  const t = await waitTurn(win, { timeoutMs: 8000 });
  Assert.ok(
    !t.timedOut,
    "the turn settles instead of hanging: the agent's session/request_permission got an answer"
  );
  Assert.ok(
    /Permission outcome: cancelled\./.test(lastAssistantText(t)),
    "with no reject option, 'No' is answered as cancelled, not read off the agent's missing reject option"
  );
});
