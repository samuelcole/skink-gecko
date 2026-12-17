/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

// What AcpAgent.sys.mjs and AcpSharedServiceConnection.sys.mjs strip from a
// line before it's logged, in either direction: a bearer token (an
// Authorization header this module writes, or one the agent's own output
// happens to echo back - an MCP greeting logging the header it was given,
// say), and a `token=` query value (the shared agent service's acpUrl
// carries its token there).

const { _redactForTesting: redactAgent } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/acp/AcpAgent.sys.mjs"
);
const { _redactForTesting: redactSharedService } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/acp/AcpSharedServiceConnection.sys.mjs"
);

function checkRedacts(name, redact) {
  Assert.equal(
    redact(`> {"id":1,"method":"initialize"}`),
    `> {"id":1,"method":"initialize"}`,
    `${name}: a line with no secret in it passes through unchanged`
  );

  Assert.equal(
    redact(`mcp firefox: headers=[{"name":"Authorization","value":"Bearer abc-123XYZ"}]`),
    `mcp firefox: headers=[{"name":"Authorization","value":"Bearer <redacted>"}]`,
    `${name}: a bearer token is redacted, wherever it appears in the line`
  );

  Assert.equal(
    redact("Bearer one-token and later Bearer another-token"),
    "Bearer <redacted> and later Bearer <redacted>",
    `${name}: every bearer token in a line is redacted, not just the first`
  );

  Assert.equal(
    redact("wss://127.0.0.1:4443/acp?token=s3cr3t-value&other=1"),
    "wss://127.0.0.1:4443/acp?token=<redacted>&other=1",
    `${name}: a token= query value is redacted, leaving the rest of the query alone`
  );

  Assert.equal(
    redact("ws://host/path?other=1&token=s3cr3t-value"),
    "ws://host/path?other=1&token=<redacted>",
    `${name}: token= is redacted wherever it falls in the query string`
  );

  Assert.equal(
    redact("notoken=keep-this and nottoken=keep-that"),
    "notoken=keep-this and nottoken=keep-that",
    `${name}: a parameter that merely ends in "token" is left alone - only ?token=/&token= is redacted`
  );
}

add_task(async function test_AcpAgent_redact() {
  checkRedacts("AcpAgent", redactAgent);
});

add_task(async function test_AcpSharedServiceConnection_redact() {
  checkRedacts("AcpSharedServiceConnection", redactSharedService);
});
