/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// AcpAgent.sys.mjs redacts a bearer token from every line it writes to the
// agent, but - until now - not from what it reads back: the subprocess
// transport's own stderr mirror and its "<" stdout log both passed the
// agent's raw line straight to the console. Two real paths leak a token
// that way: the MCP greeting the test-double agent logs to stderr echoes
// back the Authorization header Firefox gave it (a real path: any ACP
// agent that logs its own tool headers for debugging would do the same),
// and the agent's own streamed reply can contain anything it's told to say,
// including something that looks like a bearer token, which reaches stdout
// as a session/update and is logged verbatim.

requestLongerTimeout(2);

/**
 * Every line this module's own "AcpAgent"-prefixed console instance logs,
 * at any level - nsIConsoleAPIStorage.addLogEventListener is how a
 * console.createInstance()'s messages reach outside code (see
 * browser_acp_crash_resume.js's captureAgentSessionEvents for the same
 * seam, narrowed there to one prefix/level pair).
 */
function captureAcpDebugLines() {
  const lines = [];
  const storage = Cc["@mozilla.org/consoleAPI-storage;1"].getService(Ci.nsIConsoleAPIStorage);
  const listener = ev => {
    if (ev.prefix === "AcpAgent") {
      lines.push((ev.arguments ?? []).join(" "));
    }
  };
  storage.addLogEventListener(listener, Services.scriptSecurityManager.getSystemPrincipal());
  registerCleanupFunction(() => storage.removeLogEventListener(listener));
  return lines;
}

add_task(async function test_incoming_lines_never_log_a_raw_bearer_token() {
  await useAcpTestAgent();
  captureTabToolsBindings();
  const lines = captureAcpDebugLines();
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

  // A session, and its real tab-tools token, are only created lazily on
  // the first turn (sessionFor runs inside runTurn) - opening the sidebar
  // on its own starts neither. That first turn's session/new greets the
  // bound MCP server, and the test-double agent logs that greeting's
  // headers (including the real Authorization header) to its own stderr,
  // which AcpAgent mirrors through console.debug("stderr", ...).
  //
  // The agent's own tool_call update can name anything - including
  // something shaped like a bearer token - in one line, and reaches stdout
  // as a session/update, logged through console.debug("<", ...). ("ask"
  // puts its argument straight into the tool_call's title, in the same
  // JSON-RPC line the client logs; a stream command's text, by contrast,
  // arrives word by word on separate lines, so it wouldn't show this.)
  await typeAndSend(win, "ask Bearer lookslikeatoken123");
  await answerConfirm(win, true);
  await waitTurn(win);

  const binding = lastTabToolsBinding();
  Assert.ok(!!binding?.token, "a real tab-tools token was bound for this session");

  const joined = lines.join("\n");
  Assert.ok(
    !joined.includes(binding.token),
    "the real bound token never reaches the console raw, from the stderr MCP greeting"
  );
  Assert.ok(
    !/Bearer lookslikeatoken123\b/.test(joined),
    "a bearer-shaped token the agent names in one line is redacted before it reaches the console"
  );
  Assert.ok(
    /Bearer <redacted>/.test(joined),
    "the redacted placeholder shows up in its place, so this isn't just an empty capture"
  );
});
