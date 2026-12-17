/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

const { AcpTabTools } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/acp/AcpTabTools.sys.mjs"
);
const { AcpAgentPicker } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/acp/AcpAgentPicker.sys.mjs"
);
const { NetUtil } = ChromeUtils.importESModule("resource://gre/modules/NetUtil.sys.mjs");

/**
 * A plain file at `dir/name`, good enough for AcpAgentPicker's findBinary()
 * (an IOUtils.stat() type check only - it never runs what it finds). No
 * content or permissions needed: detect() only looks.
 *
 * @param {string} dir
 * @param {string} name
 * @returns {Promise<string>} The directory, for agentSearchDirsOverride.
 */
async function makeFakeAgentDir(dir, names) {
  await IOUtils.makeDirectory(dir, { ignoreExisting: true });
  for (const name of names) {
    await IOUtils.writeUTF8(PathUtils.join(dir, name), "#!/bin/true\n");
  }
  return dir;
}

/** A discovery file good enough for AcpSharedServiceConnection.isAvailable(). */
async function makeSkinkDiscoveryDir(dir) {
  await IOUtils.makeDirectory(dir, { ignoreExisting: true });
  await IOUtils.writeJSON(PathUtils.join(dir, "agent-service.json"), {
    version: 1,
    acpUrl: "wss://127.0.0.1:1/acp",
    secret: "not-a-real-secret",
    certFingerprint: "00:00",
    goosePid: 1,
    pid: 1,
  });
  return dir;
}

/**
 * A browser stand-in just real enough to survive AcpTabTools.bind(): it
 * needs an ownerDocument.defaultView so watchTabClose's optional-chained
 * reads don't throw, but with no window and no gBrowser, watchTabClose
 * finds no tab for it and installs no close/unload listeners - which is
 * fine for tests that only exercise the HTTP auth layer (initialize, ping,
 * tools/list) and never a tool call that needs a real tab.
 *
 * @returns {object}
 */
function fakeBoundBrowser() {
  return { ownerDocument: {} };
}

/** A minimal stand-in for the ChatConversation AcpTabTools.bind() stores. */
function fakeConversation() {
  return { messages: [] };
}

/**
 * POSTs one JSON-RPC call to a bound MCP url, with the given headers.
 *
 * Origin is a forbidden header name: fetch() (even from this privileged,
 * chrome-scope xpcshell context) silently drops it, exactly so a script
 * can't spoof what a real page's network stack sends. A plain web page's
 * request still carries its own, unspoofable Origin, which is the one
 * AcpTabTools' server refuses on - so this builds the request on the raw
 * nsIHttpChannel a page's fetch() is itself implemented on, where
 * setRequestHeader has no such restriction, to send the header a page
 * really would.
 *
 * @returns {Promise<{status: number, body: string}>}
 */
function postMcp(url, { token, origin } = {}, body = { jsonrpc: "2.0", id: 1, method: "ping" }) {
  return new Promise((resolve, reject) => {
    const chan = NetUtil.newChannel({
      uri: url,
      loadUsingSystemPrincipal: true,
    }).QueryInterface(Ci.nsIHttpChannel);
    chan.requestMethod = "POST";
    chan.setRequestHeader("Content-Type", "application/json", false);
    if (token !== undefined) {
      chan.setRequestHeader("Authorization", `Bearer ${token}`, false);
    }
    if (origin) {
      chan.setRequestHeader("Origin", origin, false);
    }
    const text = JSON.stringify(body);
    const stream = Cc["@mozilla.org/io/string-input-stream;1"].createInstance(Ci.nsIStringInputStream);
    stream.setUTF8Data(text);
    chan
      .QueryInterface(Ci.nsIUploadChannel2)
      .explicitSetUploadStream(stream, "application/json", -1, "POST", false);
    let responseBody = "";
    chan.asyncOpen({
      onStartRequest() {},
      onDataAvailable(request, inputStream, offset, count) {
        responseBody += NetUtil.readInputStreamToString(inputStream, count);
      },
      onStopRequest(request, statusCode) {
        if (!Components.isSuccessCode(statusCode)) {
          reject(new Error(`request to ${url} failed: ${statusCode}`));
          return;
        }
        resolve({
          status: request.QueryInterface(Ci.nsIHttpChannel).responseStatus,
          body: responseBody,
        });
      },
    });
  });
}
