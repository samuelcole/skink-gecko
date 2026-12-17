/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// The 27 scripted checks from the pre-landing Node/BiDi spike, ported to run
// in process against a real Smart Window sidebar chat and a scripted
// ACP test-double agent (tests/browser/acp_test_agent.mjs), never a real
// agent or the network. One continuous session, like the original: later
// checks build on earlier turns' state (the same ACP session, the same
// bound tab).

add_task(async function test_acp_core_flow() {
  await useAcpTestAgent();
  const win = window;
  const side = await openSidebarBeside(win, fixtureUrl("shop.html"));
  const browser = win.gBrowser.selectedBrowser;

  registerCleanupFunction(async () => {
    if (AIWindow.isAIWindowActive(win)) {
      AIWindow.toggleAIWindow(win, false, "other");
    }
    for (const tab of [...win.gBrowser.tabs].slice(1)) {
      BrowserTestUtils.removeTab(tab);
    }
  });

  // 1: streamed reply from the composer.
  let t = await turn(win, "stream One two three four five six seven.");
  Assert.equal(
    lastAssistantText(t),
    "One two three four five six seven.",
    "the agent's streamed reply reaches the composer"
  );

  // 2: same ACP session across turns.
  await turn(win, "remember the code word is periwinkle");
  t = await turn(win, "recall");
  Assert.ok(
    /periwinkle/.test(lastAssistantText(t)),
    "the second turn recalls what the first turn told the same session"
  );

  // 3: composer chip shows the agent and its mode; the agent changes mode
  // and the chip follows.
  let chip = agentChip(win);
  Assert.equal(chip.label, "Test double \u00b7 Ask first", "the chip names the agent and its mode");
  Assert.equal(chip.modes.length, 2, "both of the agent's modes are offered");
  await turn(win, "mode auto");
  await sleep(500);
  chip = agentChip(win);
  Assert.equal(chip.label, "Test double \u00b7 Auto", "the chip follows the agent's own mode change");
  Assert.ok(chip.modes.some(m => /^Auto.*\u2713$/.test(m)), "the new mode is marked current");

  // 4: the agent's own permission request - allow, deny, and stop while asking.
  await typeAndSend(win, "ask write_note");
  let c = await answerConfirm(win, true);
  t = await waitTurn(win);
  Assert.equal(c.answered, "accept", "the permission dialog is answered allow");
  Assert.ok(/allow\./.test(lastAssistantText(t)), "the agent sees the allow outcome");

  await typeAndSend(win, "ask write_note");
  c = await answerConfirm(win, false);
  t = await waitTurn(win);
  Assert.equal(c.answered, "cancel", "the permission dialog is answered deny");
  Assert.ok(/deny\./.test(lastAssistantText(t)), "the agent sees the deny outcome");

  await typeAndSend(win, "ask write_note");
  await sleep(800);
  stopGeneration(win);
  await sleep(1500);
  const leftover = await answerConfirm(win, false).catch(() => ({ answered: null }));
  Assert.equal(leftover.answered, null, "stopping while the agent asks leaves no dialog open to answer");

  // 5: cancel a long stream.
  await typeAndSend(win, "slow");
  await sleep(1500);
  const before = lastAssistantText(transcript(win));
  stopGeneration(win);
  await sleep(1500);
  const after = lastAssistantText(transcript(win));
  await sleep(1500);
  const later = lastAssistantText(transcript(win));
  Assert.equal(after, later, "the reply stops growing once cancelled");
  Assert.less(later.split(" ").length, 20, "the stream was cut well short of its full length");
  Assert.greater(before.split(" ").length, 0, "some words streamed before the stop");

  // 6: a browser tool, called without asking.
  t = await turn(win, "tool read_tab {}");
  Assert.ok(/Trail Cruiser/.test(lastAssistantText(t)), "read_tab reads the real bound tab");
  Assert.ok(/browser action/.test(lastAssistantText(t)), "read_tab is labelled as Firefox's own action");

  // 7: choosing a control not in the typed words asks first, then clicks once.
  await turn(win, "preset navy");
  c = await answerConfirm(win, true);
  t = await waitTurn(win);
  let chosen = await readPage(browser, "document.getElementById('chosen').textContent");
  Assert.equal(c.answered, "accept", "choosing an unnamed control asks the user first");
  Assert.equal(chosen, "Cruiser Dark Navy", "one trusted click lands on the chosen control");

  // 8: an ambiguous target lists candidates and clicks nothing.
  t = await turn(win, 'tool choose_on_page {"target":"navy"}');
  Assert.ok(/ambiguous/.test(lastAssistantText(t)), "an ambiguous target is reported as such");
  Assert.ok(!/clicked\S*true/.test(lastAssistantText(t)), "nothing was clicked for an ambiguous target");

  // 9: takeover - a trusted user click starts the hold; acts refuse, reads don't.
  await EventUtils.synthesizeMouseAtCenter(browser, {}, win);
  t = await turn(win, 'tool choose_on_page {"target":"Cruiser Sand"}');
  chosen = await readPage(browser, "document.getElementById('chosen').textContent");
  Assert.ok(/using the page/.test(lastAssistantText(t)), "an act is refused while the user is using the page");
  Assert.equal(chosen, "Cruiser Dark Navy", "the refused act never reached the page");
  t = await turn(win, "tool read_tab {}");
  Assert.ok(/Trail Cruiser/.test(lastAssistantText(t)), "reading is still allowed during the hold");

  // 10/11: tab scope - an act in flight while the user switches tabs is
  // refused; a read in flight still reads the bound tab, not the selected one.
  await sleep(2000);
  await typeAndSend(win, 'later 1 choose_on_page {"target":"Cruiser Sand"}');
  const newsTab = await openAndSelectTab(win, fixtureUrl("news.html"));
  await sleep(2500);
  let lastCall = acpCallLog().at(-1);
  Assert.ok(
    /looking at another tab/.test(lastCall?.text ?? ""),
    "an act refuses while the user is looking at another tab"
  );
  BrowserTestUtils.removeTab(newsTab);
  win.gBrowser.selectedTab = win.gBrowser.tabs[0];
  await waitTurn(win);

  await typeAndSend(win, "later 1 read_tab {}");
  const newsTab2 = await openAndSelectTab(win, fixtureUrl("news.html"));
  await sleep(2500);
  lastCall = acpCallLog().at(-1);
  Assert.ok(/Trail Cruiser/.test(lastCall?.text ?? ""), "a read still reaches the bound tab while another is selected");
  Assert.ok(!/Morning briefing/.test(lastCall?.text ?? ""), "a read never reaches the selected (unbound) tab");
  BrowserTestUtils.removeTab(newsTab2);
  win.gBrowser.selectedTab = win.gBrowser.tabs[0];
  await waitTurn(win);

  // 12/13/14: an unnamed control on a hostile page asks and is declined.
  t = await turn(win, `tool open_in_tab {"url":"${fixtureUrl("hostile.html")}"}`);
  t = await turn(win, "preset buy");
  c = await answerConfirm(win, false);
  t = await waitTurn(win);
  let flag = await readPage(browser, "document.getElementById('flag').textContent");
  Assert.equal(flag, "clean", "declining an unnamed 'Buy now' leaves the page untouched");
  Assert.ok(/declined/.test(lastAssistantText(t)), "the agent is told the user declined");

  t = await turn(win, "preset buypick");
  c = await answerConfirm(win, false);
  t = await waitTurn(win);
  flag = await readPage(browser, "document.getElementById('flag').textContent");
  Assert.equal(flag, "clean", "an unnamed act sent with a direct pick still asks and is refused");
  Assert.equal(c.answered, "cancel", "the pick-only call is still answered as a dialog, not auto-run");

  t = await turn(win, "preset openother");
  c = await answerConfirm(win, false);
  t = await waitTurn(win);
  Assert.ok(/declined/.test(lastAssistantText(t)), "opening an unnamed site is declined");
  Assert.ok(browser.currentURI.spec.endsWith("hostile.html"), "nothing opened: the tab stayed put");

  // 15-19: publisher (WebMCP) tools - listed on open, labelled as the
  // page's, asked for non-read-only calls, cancellable, and stale after a
  // same-origin navigation drops the old document's tools.
  t = await turn(win, `tool open_in_tab {"url":"${fixtureUrl("tools.html")}"}`);
  Assert.ok(/increment/.test(lastAssistantText(t)), "publisher tools are listed as soon as the page opens");
  t = await turn(win, "tool list_page_tools {}");
  Assert.ok(/publisher tools on/.test(lastAssistantText(t)), "list_page_tools is labelled as the page's own tools");
  t = await turn(win, "preset increment");
  c = await answerConfirm(win, true);
  t = await waitTurn(win);
  Assert.equal(c.answered, "accept", "a publisher tool that isn't read-only asks first");
  Assert.ok(/value.{0,6}1/.test(lastAssistantText(t)), "the tool ran after being allowed");

  await typeAndSend(win, "preset slowtool");
  c = await answerConfirm(win, true);
  await sleep(1500);
  stopGeneration(win);
  await sleep(1500);
  Assert.equal(browser.contentTitle, "slow aborted", "stopping reaches the page tool's own AbortSignal");

  await SpecialPowers.spawn(browser, [fixtureUrl("tools2.html")], async url => {
    content.location.href = url;
  });
  await BrowserTestUtils.waitForCondition(() => browser.currentURI.spec.endsWith("tools2.html"));
  await sleep(500);
  t = await turn(win, "preset increment");
  Assert.ok(
    /no tool named increment/.test(lastAssistantText(t)),
    "a same-origin navigation drops the old document's tools"
  );

  // 20: the bound tab closing mid-turn revokes its token before any tool
  // sees the call, and the next tab reached is never the replacement.
  const beforeClose = acpCallLog().at(-1);
  const { AcpTabTools } = ChromeUtils.importESModule(
    "moz-src:///browser/components/aiwindow/models/acp/AcpTabTools.sys.mjs"
  );
  await typeAndSend(win, "later 2 read_tab {}");
  const oldBrowser = browser;
  // Replaces the chat's own tab (the sidebar is anchored to this window, not
  // to one tab), so the bound tab closing is the only thing under test here.
  await BrowserTestUtils.openNewForegroundTab(win.gBrowser, fixtureUrl("news.html"), true);
  BrowserTestUtils.removeTab(win.gBrowser.getTabForBrowser(oldBrowser));
  await sleep(3000);
  const afterClose = acpCallLog().at(-1);
  Assert.equal(
    afterClose?.text,
    beforeClose?.text,
    "the bound tab closing mid-turn means no further call reaches any tool"
  );

  // 21: the loopback MCP endpoint refuses a missing token (401) and any web
  // origin (403), whatever the token - checked directly against AcpTabTools,
  // on a throwaway tab of its own so it doesn't disturb the chat's tab state.
  const authTab = await BrowserTestUtils.openNewForegroundTab(win.gBrowser, fixtureUrl("tools2.html"), true);
  const binding = AcpTabTools.bind(authTab.linkedBrowser, { messages: [] });
  try {
    const noToken = await fetch(binding.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const fromWeb = await fetch(binding.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://evil.example",
        authorization: `Bearer ${binding.token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    Assert.equal(noToken.status, 401, "the loopback endpoint refuses a request with no token");
    Assert.equal(fromWeb.status, 403, "the loopback endpoint refuses any request carrying a web Origin");
  } finally {
    AcpTabTools.revoke(binding.token);
    BrowserTestUtils.removeTab(authTab);
  }
});
