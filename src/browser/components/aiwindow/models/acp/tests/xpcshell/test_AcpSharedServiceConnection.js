/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

// AcpSharedServiceConnection: the pinned-connection transport AcpAgent uses
// to reach Skink's shared agent service. These tests never reach a real
// goose or the network - the "shared service" is a plain (unencrypted)
// WebSocket test server this suite already ships
// (resource://testing-common/NodeServer.sys.mjs), which lets ensurePinned's
// own fast path ("already trusted" on a 200 from /status) skip certificate
// handling entirely, so the connection logic under test is exercised
// without standing up TLS.

const { SharedServiceConnection } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/acp/AcpSharedServiceConnection.sys.mjs"
);
// AcpTabTools comes from head.js, shared with test_AcpTabTools_auth.js.
const { NodeWebSocketPlainServer } = ChromeUtils.importESModule(
  "resource://testing-common/NodeServer.sys.mjs"
);
const { TestUtils } = ChromeUtils.importESModule("resource://testing-common/TestUtils.sys.mjs");

const DISCOVERY_DIR_PREF = "browser.smartwindow.acp.sharedServiceDiscoveryDir";
const DISCOVERY_FILE_NAME = "agent-service.json";

/**
 * Stands up a fake shared agent service: a plain WebSocket server with a
 * `/status` path that always answers 200, and a discovery file pointing at
 * it. Firefox's own ensurePinned() never gets past its "already trusted"
 * fast path, so the certFingerprint in the file is never read.
 *
 * @returns {Promise<{server: NodeWebSocketPlainServer, dir: string}>}
 */
async function fakeSharedService() {
  const server = new NodeWebSocketPlainServer();
  await server.start();
  await server.registerPathHandler("/status", function (req, resp) {
    resp.writeHead(200);
    resp.end("ok");
  });
  // A bare-bones JSON-RPC responder: enough for SharedServiceConnection's
  // initialize handshake and to resolve whatever it asks next, so a
  // request only stays pending if the test means it to (by killing the
  // connection before this ever gets to answer). "test/push" is this
  // suite's own seam, never a real agent service method: it sends `raw`
  // verbatim first - an unsolicited notification a test wants the
  // connection to receive, such as session/update for a sessionId the test
  // wants to probe - then answers the push call itself, so a test awaiting
  // it knows the notification already went out.
  await server.registerMessageHandler(function (data, ws) {
    let msg;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    if (msg?.method === "test/push") {
      ws.send(msg.params.raw);
      ws.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }));
      return;
    }
    if (msg?.id !== undefined) {
      ws.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: msg.method === "initialize" ? { protocolVersion: 1, agentCapabilities: {} } : {},
        })
      );
    }
  });
  const dir = PathUtils.join(PathUtils.tempDir, `acp-shared-service-${Services.uuid.generateUUID().toString().slice(1, -1)}`);
  await IOUtils.makeDirectory(dir);
  await IOUtils.writeJSON(PathUtils.join(dir, DISCOVERY_FILE_NAME), {
    version: 1,
    acpUrl: `ws://127.0.0.1:${server.port()}`,
    secret: "unused-in-these-tests",
    certFingerprint: "unused: ensurePinned's fast path never reads this over a plain connection",
    goosePid: 1,
  });
  Services.prefs.setStringPref(DISCOVERY_DIR_PREF, dir);
  return { server, dir };
}

function fakeSession(token) {
  return {
    tools: { token },
    onUpdate: () => {},
    onPermission: () => Promise.resolve({ outcome: "cancelled" }),
  };
}

add_task(async function test_connects_and_initializes() {
  const { server } = await fakeSharedService();
  try {
    const conn = await SharedServiceConnection.start();
    Assert.ok(!conn.closed, "a freshly started connection is open");
    Assert.ok(conn.agentCapabilities, "initialize's result is captured as agentCapabilities");
    conn.kill();
  } finally {
    Services.prefs.clearUserPref(DISCOVERY_DIR_PREF);
    await server.stop();
  }
});

// The gap this unit closes: #onExit (fired when the shared service's socket
// closes, whether the service hung up or Firefox did) must revoke every
// registered session's bound-tab token, the same way the subprocess
// transport's crash path does - otherwise a tab stays bound to a token that
// answers 200 for a shared-service connection that's already gone.
add_task(async function test_onExit_revokes_every_registered_sessions_token() {
  const { server } = await fakeSharedService();
  const binding = AcpTabTools.bind(fakeBoundBrowser(), fakeConversation());
  try {
    const conn = await SharedServiceConnection.start();
    conn.register("session-1", fakeSession(binding.token));

    const before = await postMcp(binding.url, { token: binding.token });
    Assert.equal(before.status, 200, "the bound token works while the shared service is still connected");

    conn.kill();
    await TestUtils.waitForCondition(() => conn.closed, "the connection's own close event fires");

    const after = await postMcp(binding.url, { token: binding.token });
    Assert.equal(
      after.status,
      401,
      "once the shared service connection ends, the registered session's token is revoked (not left answering 200)"
    );
    Assert.ok(!AcpTabTools.isBound(binding.token), "isBound agrees the token is gone");
  } finally {
    AcpTabTools.revoke(binding.token);
    Services.prefs.clearUserPref(DISCOVERY_DIR_PREF);
    await server.stop();
  }
});

// The gap this unit closes: register() adds to this connection's own
// #sessions map (sessionId -> session), which nothing ever pruned - a chat
// ending, or a session a fresh session/new replaced, only dropped
// AcpAgent.sys.mjs's own conversationId-keyed map, so a later session/update
// for the old sessionId still found and delivered to the dropped session.
add_task(async function test_unregister_stops_updates_reaching_a_dropped_session() {
  const { server } = await fakeSharedService();
  try {
    const conn = await SharedServiceConnection.start();
    const updates = [];
    conn.register("session-1", {
      tools: null,
      onUpdate: u => updates.push(u),
      onPermission: () => Promise.resolve({ outcome: "cancelled" }),
    });
    Assert.equal(conn.sessionCountForTesting(), 1, "the session is registered");

    await conn.request("test/push", {
      raw: JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: "session-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "first" } } },
      }),
    });
    Assert.equal(updates.length, 1, "the registered session receives an update for its sessionId");

    conn.unregister("session-1");
    Assert.equal(
      conn.sessionCountForTesting(),
      0,
      "unregister drops the session from the connection's own map, not just AcpAgent's conversationId map"
    );

    await conn.request("test/push", {
      raw: JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: "session-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "second" } } },
      }),
    });
    Assert.equal(
      updates.length,
      1,
      "once unregistered, a session/update for the same sessionId is never delivered to the dropped session"
    );
    conn.kill();
  } finally {
    Services.prefs.clearUserPref(DISCOVERY_DIR_PREF);
    await server.stop();
  }
});

add_task(async function test_onExit_rejects_requests_still_waiting() {
  const { server } = await fakeSharedService();
  try {
    const conn = await SharedServiceConnection.start();
    const pending = conn.request("session/new", {});
    conn.kill();
    await Assert.rejects(
      pending,
      /./,
      "a request still waiting when the connection ends is rejected, not left hanging"
    );
    Assert.ok(conn.closed, "the connection is marked closed");
  } finally {
    Services.prefs.clearUserPref(DISCOVERY_DIR_PREF);
    await server.stop();
  }
});

add_task(async function test_request_after_closed_is_rejected_immediately() {
  const { server } = await fakeSharedService();
  try {
    const conn = await SharedServiceConnection.start();
    conn.kill();
    await TestUtils.waitForCondition(() => conn.closed, "the connection closes");
    await Assert.rejects(
      conn.request("ping", {}),
      /./,
      "a request made after the connection is already closed is rejected without reaching the socket"
    );
  } finally {
    Services.prefs.clearUserPref(DISCOVERY_DIR_PREF);
    await server.stop();
  }
});
