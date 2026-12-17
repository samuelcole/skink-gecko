/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

// askPermission's no-bound-tab refusal: when a chat has no tab beside it
// (the browsing context had no window, or the window had no selected tab,
// when the session started), there's nothing to show a tab-modal dialog on
// - a tool-call permission request must refuse, never answer "allow" on
// the user's behalf.

const { _askPermissionForTesting: askPermission } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/acp/AcpAgent.sys.mjs"
);

const OPTIONS = [
  { kind: "allow_once", optionId: "allow" },
  { kind: "reject_once", optionId: "reject" },
];

add_task(async function test_no_bound_tab_refuses_with_the_agents_own_reject_option() {
  const session = { cancelled: false, tools: null, permission: null };
  const result = await askPermission(session, { toolCall: { title: "write_note" }, options: OPTIONS });
  Assert.deepEqual(
    result,
    { outcome: "selected", optionId: "reject" },
    "with no bound tab, the request is refused with the agent's own reject option, never auto-approved"
  );
});

add_task(async function test_no_bound_tab_and_no_reject_option_cancels() {
  const session = { cancelled: false, tools: null, permission: null };
  const result = await askPermission(session, {
    toolCall: { title: "write_note" },
    options: [{ kind: "allow_once", optionId: "allow" }],
  });
  Assert.deepEqual(
    result,
    { outcome: "cancelled" },
    "with no bound tab and no reject option to select, the request is plainly cancelled, not approved"
  );
});

add_task(async function test_a_cancelled_session_refuses_even_with_a_bound_tab() {
  const session = { cancelled: true, tools: { browser: { browsingContext: {} } }, permission: null };
  const result = await askPermission(session, { toolCall: { title: "write_note" }, options: OPTIONS });
  Assert.deepEqual(
    result,
    { outcome: "cancelled" },
    "a session the user already cancelled refuses outright, without showing a dialog"
  );
});
