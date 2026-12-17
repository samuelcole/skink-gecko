/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// runTurn does `session.queue = queue` with no guard: starting a second
// turn on a session takes over its only route for incoming session/update
// notifications (session.onUpdate), and leaves the first turn's own queue
// with nothing left to push a termination event into it. The stock UI's
// own Stop handler sets isGenerating back to false - re-enabling the
// composer - before the first turn's runTurn call has actually unwound, so
// a user really can click Stop and send straight away: Chat.fetchWithHistory
// -> AcpAgent.runTurn starts a second turn on the same session while the
// first is still running. Without a guard, the first turn's own call never
// settles until its agent-side work happens to finish on its own (here,
// "slow" runs up to 30s); with the guard, it's ended - session/cancel, plus
// its own queue pushed a termination event - the moment the second turn
// starts, so it settles right away instead.

requestLongerTimeout(2);

function sleepMs(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Races `promise` against a short timer and reports which one it is -
 * never throws, so a turn that's still hanging shows up as a plain false
 * rather than a timeout failure.
 */
async function settlesWithin(promise, ms) {
  let settled = false;
  promise.then(
    () => (settled = true),
    () => (settled = true)
  );
  await Promise.race([promise.catch(() => {}), sleepMs(ms)]);
  return settled;
}

add_task(async function test_a_superseded_turn_is_ended_rather_than_left_hanging() {
  await useAcpTestAgent();
  const win = window;
  const { Chat } = ChromeUtils.importESModule("moz-src:///browser/components/aiwindow/models/Chat.sys.mjs");
  await openSidebarBeside(win, fixtureUrl("shop.html"));
  registerCleanupFunction(async () => {
    if (AIWindow.isAIWindowActive(win)) {
      AIWindow.toggleAIWindow(win, false, "other");
    }
    for (const tab of [...win.gBrowser.tabs].slice(1)) {
      BrowserTestUtils.removeTab(tab);
    }
  });

  const conversation = chatWindow(win).conversation;
  const browsingContext = win.gBrowser.selectedBrowser.browsingContext;

  // Starts a first turn whose agent-side loop runs for up to 30s unless
  // told otherwise - standing in for a first turn the second one
  // supersedes well before it would finish on its own.
  conversation.addUserMessage("slow");
  const firstTurn = Chat.fetchWithHistory({ conversation, browsingContext, mode: "sidebar" });
  firstTurn.catch(() => {}); // Observed below via settlesWithin; never meant to throw here.
  await sleepMs(800);

  // A second turn on the very same conversation, while the first is still
  // running. Its own reply streams over ~2s (50 filler words at the test
  // double's 40ms/word cadence) rather than arriving as one chunk: the
  // first turn's finally - freed by the synthetic "_done" endSupersededTurn
  // pushes into its own queue the moment this second turn starts - needs
  // only pure microtask hops to reach `session.queue = null`, while this
  // reply's words each cross a real pipe round trip to the test-double
  // agent process and back. A single-chunk reply can race ahead of that and
  // mask the bug; stretching the reply over real time does not.
  conversation.addUserMessage("burst 50 SECOND-TURN-REPLY");
  await Chat.fetchWithHistory({ conversation, browsingContext, mode: "sidebar" });

  Assert.ok(
    await settlesWithin(firstTurn, 3000),
    "the superseded first turn settles promptly once a second turn starts on the same session, rather than hanging until its own agent-side work finishes on its own"
  );

  const last = conversation.messages.filter(m => m.role === 1).at(-1);
  const text = typeof last?.content?.body === "string" ? last.content.body : "";
  Assert.equal(
    text,
    `${"filler ".repeat(50)}SECOND-TURN-REPLY`,
    "the second turn's own full reply reaches the conversation - not cut " +
      "short partway through by the superseded first turn's finally " +
      "clearing session.queue out from under it, which would silently drop " +
      "every update meant for the second turn from that point on"
  );
});
