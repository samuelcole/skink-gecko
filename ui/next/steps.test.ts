/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ToolCallView } from "../src/agent/task.ts";
import { sortSteps, summary } from "./steps.ts";

let id = 0;
const call = (title: string, over: Partial<ToolCallView> = {}): ToolCallView => ({ id: `tool-${id++}`, title: `pages__${title}`, kind: "other", status: "completed", ...over });
const line = (...titles: string[]) => summary(titles.map(title => call(title)));

test("only steps that worked fold, and the rest stay in order", () => {
  const search = call("web_search");
  const allowed = call("webpane_act", { permission: "allowed" });
  const others = [
    call("webpane_open", { status: "failed", step: "Couldn't open that page" }),
    call("webpane_open", { status: "failed", step: "Left the page to you" }),
    call("webpane_act", { status: "failed", permission: "denied" }),
    call("webpane_act", { status: "completed", permission: "denied" }),
    call("webpane_act", { status: "failed", permission: "expired" }),
    call("webpane_read", { status: "pending" }),
    call("webpane_read", { status: "something new" }),
  ];
  assert.deepEqual(sortSteps([others[0], search, ...others.slice(1, 4), allowed, ...others.slice(4)]), { worked: [search, allowed], shown: others });
});

test("a step that failed stays, even when a later try worked", () => {
  const failed = call("webpane_open", { status: "failed" });
  const worked = call("webpane_open");
  assert.deepEqual(sortSteps([failed, worked]), { worked: [worked], shown: [failed] });
});

test("the line says what was done, and never more than was", () => {
  assert.equal(line("web_search", "webpane_open", "webpane_read", "webpane_open", "webpane_read", "webpane_open", "webpane_point"), "Searched the web and opened 3 pages");
  assert.equal(line("webpane_open", "webpane_read"), "Opened a page");
  assert.equal(line("webpane_snapshot", "webpane_point"), "Read the page");
  assert.equal(line("web_search", "web_search"), "Searched the web");
  assert.equal(line("webpane_point", "webpane_point"), "Pointed out the passage");
});

test("steps it has no words for are counted", () => {
  assert.equal(line("web_search", "webpane_open", "webpane_act", "webpane_act"), "Searched the web, opened a page and 2 more steps");
  assert.equal(line("webpane_read", "webpane_act"), "Read the page and 1 more step");
  assert.equal(line("webpane_act", "webpane_act"), "2 steps");
});
