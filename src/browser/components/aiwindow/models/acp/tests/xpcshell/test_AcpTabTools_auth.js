/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

// AcpTabTools' loopback MCP server: a bearer token binds one tab for one
// chat, and the HTTP layer enforces that scope before any tool ever runs.
// Firefox hosts this port for the lifetime of the process, so tokens from
// earlier tasks remain live; each task binds and revokes its own.

add_task(async function test_valid_token_is_accepted() {
  const binding = AcpTabTools.bind(fakeBoundBrowser(), fakeConversation());
  try {
    const res = await postMcp(binding.url, { token: binding.token });
    Assert.equal(res.status, 200, "a freshly bound token authenticates");
    Assert.deepEqual(JSON.parse(res.body).result, {}, "ping replies with an empty result");
  } finally {
    AcpTabTools.revoke(binding.token);
  }
});

add_task(async function test_missing_token_is_refused() {
  const binding = AcpTabTools.bind(fakeBoundBrowser(), fakeConversation());
  try {
    const res = await postMcp(binding.url, {});
    Assert.equal(res.status, 401, "a request with no bearer token is refused");
  } finally {
    AcpTabTools.revoke(binding.token);
  }
});

add_task(async function test_wrong_token_is_refused() {
  const binding = AcpTabTools.bind(fakeBoundBrowser(), fakeConversation());
  try {
    const res = await postMcp(binding.url, { token: `${binding.token}-not-it` });
    Assert.equal(res.status, 401, "a token that doesn't match any binding is refused");
  } finally {
    AcpTabTools.revoke(binding.token);
  }
});

add_task(async function test_web_origin_is_refused_even_with_a_valid_token() {
  const binding = AcpTabTools.bind(fakeBoundBrowser(), fakeConversation());
  try {
    const res = await postMcp(binding.url, { token: binding.token, origin: "https://evil.example" });
    Assert.equal(
      res.status,
      403,
      "a request carrying a web Origin is refused, even with the right token - only the agent is ever tokenless to the browser, a page is never tokenful"
    );
  } finally {
    AcpTabTools.revoke(binding.token);
  }
});

add_task(async function test_revoke_is_idempotent_and_final() {
  const binding = AcpTabTools.bind(fakeBoundBrowser(), fakeConversation());
  Assert.ok(AcpTabTools.isBound(binding.token), "a freshly bound token is bound");

  AcpTabTools.revoke(binding.token);
  Assert.ok(!AcpTabTools.isBound(binding.token), "revoke() un-binds the token");

  const res = await postMcp(binding.url, { token: binding.token });
  Assert.equal(res.status, 401, "a revoked token stops authenticating (401, not 200)");

  // Idempotent: revoking a second time, or a token that was never bound,
  // does nothing observable.
  AcpTabTools.revoke(binding.token);
  AcpTabTools.revoke("never-bound");
  Assert.ok(!AcpTabTools.isBound(binding.token), "revoking twice leaves the token un-bound");
});

add_task(async function test_live_browser_getter_reflects_the_current_binding() {
  // Exercises AcpTabTools.bind()'s returned `browser` as a live getter
  // (the gap askPermission depends on for a tab that's moved - see
  // test_AcpSharedServiceConnection.js and browser_acp_tab_scope.js for the
  // real-window cases this enables).
  const first = fakeBoundBrowser();
  const binding = AcpTabTools.bind(first, fakeConversation());
  try {
    Assert.equal(binding.browser, first, "the getter starts out naming the bound browser");
  } finally {
    AcpTabTools.revoke(binding.token);
  }
});

add_task(async function test_each_binding_gets_its_own_token() {
  const a = AcpTabTools.bind(fakeBoundBrowser(), fakeConversation());
  const b = AcpTabTools.bind(fakeBoundBrowser(), fakeConversation());
  try {
    Assert.notEqual(a.token, b.token, "two bindings never share a token");
    const resA = await postMcp(a.url, { token: a.token });
    Assert.equal(resA.status, 200, "the first binding's own token still works");
    AcpTabTools.revoke(a.token);
    const resAAfter = await postMcp(a.url, { token: a.token });
    Assert.equal(resAAfter.status, 401, "revoking one binding doesn't touch the other");
    const resB = await postMcp(b.url, { token: b.token });
    Assert.equal(resB.status, 200, "the second binding's token is unaffected by the first's revoke");
  } finally {
    AcpTabTools.revoke(a.token);
    AcpTabTools.revoke(b.token);
  }
});
