/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { TaskView, ToolCallView, TurnView } from "../src/agent/task.ts";
import { eachStep, oneLook, sortSteps, summary, underWay } from "./steps.ts";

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
  assert.deepEqual(sortSteps([others[0], search, ...others.slice(1, 4), allowed, ...others.slice(4)]), { folded: [search, allowed], shown: others });
});

const failed = (title: string, over: Partial<ToolCallView> = {}) => call(title, { status: "failed", ...over });
const shown = (...calls: ToolCallView[]) => sortSteps(calls).shown;

test("a failed try folds once a later one did the same thing", () => {
  for (const [first, then] of [["web_search", "web_search"], ["webpane_read", "webpane_read"], ["webpane_read", "webpane_snapshot"], ["webpane_point", "webpane_point"]]) {
    const calls = [failed(first), call(then)];
    assert.deepEqual(sortSteps(calls), { folded: calls, shown: [] }, `${first}, ${then}`);
  }
  const tries = [failed("webpane_read"), failed("webpane_read"), call("webpane_read")];
  assert.deepEqual(shown(...tries), []);
  assert.equal(summary(tries), "Read the page", "a failed try is never counted as done");
});

test("a failure stays when nothing made up for it, or that isn't clear", () => {
  const stays = (first: ToolCallView, ...later: ToolCallView[]) => assert.deepEqual(shown(first, ...later), [first, ...later.filter(next => next.status !== "completed")]);
  stays(failed("webpane_open"), call("webpane_open"));
  stays(failed("webpane_read"), call("webpane_open"), call("webpane_read"));
  stays(failed("webpane_read"), failed("webpane_open"), call("webpane_read"));
  stays(failed("webpane_read"), call("webpane_point"));
  stays(failed("webpane_act"), call("webpane_act"));
  stays(failed("web_search"), call("webpane_open"));
  const last = failed("webpane_read");
  assert.deepEqual(shown(call("webpane_read"), last), [last], "an earlier try doesn't make up for a later one");
});

test("a refused, unanswered or left step stays, whatever worked later", () => {
  for (const over of [{ permission: "denied" }, { permission: "expired" }, { left: true }] as Partial<ToolCallView>[]) {
    for (const title of ["webpane_point", "webpane_open"]) {
      const first = failed(title, over);
      assert.deepEqual(shown(first, call(title)), [first], `${title} ${JSON.stringify(over)}`);
    }
  }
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

test("looking in completed tasks is one line, and none while its question is open", () => {
  const look = (over: Partial<ToolCallView> = {}) => call("", { title: "tasks__search", ...over });
  const first = look(), open = call("webpane_open"), pending = look({ status: "pending" });
  assert.deepEqual(oneLook([first, open, pending], pending.id), [first, open], "asking");
  assert.deepEqual(oneLook([pending], pending.id), []);
  assert.deepEqual(oneLook([first, open, pending]), [open, pending], "after a yes");
  const refused = look({ permission: "denied" });
  assert.deepEqual(oneLook([first, refused]), [refused]);
  const failed = look({ status: "failed" });
  assert.deepEqual(oneLook([first, failed]), [first, failed], "a failure is still said");
  assert.deepEqual(oneLook([open, call("webpane_act", { status: "pending", id: "act" })], "act").length, 2, "other questions keep their step");
});

const act = (statuses: string[], over: Partial<ToolCallView> = {}) =>
  call("webpane_act", { step: "Clicking “Pay”", steps: statuses.map((status, index) => ({ text: `Step ${index + 1}`, status })), ...over });
const lines = (one: ToolCallView) => eachStep([one]).map(({ step }) => step);

test("a failed page action folds after a fresh snapshot and a successful retry", () => {
  const first = failed("webpane_act", { step: "Couldn't use the page" });
  const snapshot = call("webpane_snapshot");
  const retry = act(["completed"], { permission: "allowed" });
  const calls = [first, snapshot, retry];
  const { folded, shown } = sortSteps(calls);
  assert.deepEqual(shown, []);
  assert.deepEqual(folded, eachStep(calls));
  assert.equal(summary(folded), "Read the page and 1 more step");
  const again = failed("webpane_act");
  assert.deepEqual(sortSteps([first, snapshot, again, snapshot, retry]).shown, []);
});

test("a page action stays when the retry is uncertain or only partly worked", () => {
  const first = failed("webpane_act");
  const snapshot = call("webpane_snapshot");
  const retry = act(["completed"]);
  for (const later of [
    [snapshot], [retry], [retry, snapshot], [failed("webpane_snapshot"), retry],
    [call("webpane_open"), snapshot, retry], [snapshot, failed("webpane_open"), retry],
    [snapshot, act(["completed", "failed"], { status: "failed" })],
    [snapshot, act(["completed"], { status: "in_progress" })],
    [snapshot, act(["completed"], { permission: "denied" })],
    [snapshot, act(["skipped"])], [snapshot, call("webpane_act")],
    [snapshot, failed("webpane_snapshot"), retry], [snapshot, failed("webpane_act"), retry],
  ]) assert.ok(shown(first, ...later).includes(first));
  for (const over of [{ permission: "denied" }, { permission: "expired" }, { left: true }] as Partial<ToolCallView>[]) {
    const refused = failed("webpane_act", over);
    assert.deepEqual(shown(refused, snapshot, retry), [refused]);
  }
  const partial = act(["completed", "failed"], { status: "failed" });
  assert.deepEqual(shown(partial, snapshot, retry), [eachStep([partial])[1]]);
});

test("a call that did several things is a line for each", () => {
  const { folded, shown } = sortSteps([call("webpane_open"), act(["completed", "completed", "failed", "skipped"], { status: "failed" })]);
  assert.equal(summary(folded), "Opened a page and 2 more steps");
  assert.deepEqual(shown.map(({ step }) => step), ["Step 3", "Step 4"]);
  const ids = [...folded, ...shown].map(each => each.id);
  assert.equal(new Set(ids).size, ids.length);
});

test("the call has its own line while it's under way, or when nothing else says it failed", () => {
  assert.deepEqual(lines(act(["completed"], { status: "in_progress" })), ["Step 1", "Clicking “Pay”"]);
  assert.deepEqual(lines(act(["completed"], { status: "failed" })), ["Step 1", "Clicking “Pay”"]);
  assert.deepEqual(lines(act(["completed"], { permission: "denied" })), ["Step 1", "Clicking “Pay”"]);
  assert.deepEqual(lines(act(["completed"])), ["Step 1"]);
  assert.deepEqual(lines(act(["completed", "skipped"], { status: "failed", permission: "denied" })), ["Step 1", "Step 2"]);
  assert.deepEqual(lines(act([])), ["Clicking “Pay”"]);
});

test("what's under way is said in the words of its step", () => {
  const view = (over: Partial<TurnView>, status: TaskView["status"] = "running"): TaskView => ({ identifier: "i1", status, turns: [{ question: "q", text: "", toolCalls: [], ...over }] });
  assert.equal(underWay({ identifier: "i1", status: "idle", turns: [] }), "Starting…");
  assert.equal(underWay(view({})), "Starting…");
  const search = call("web_search", { step: "Searched the web" });
  assert.equal(underWay(view({ toolCalls: [search] }, "idle")), "Starting…", "a turn that's over isn't this one");
  assert.equal(underWay(view({ toolCalls: [search] })), "Searched the web");
  const opening = call("webpane_open", { status: "pending", step: "Opening oakhill.example" });
  assert.equal(underWay(view({ toolCalls: [opening, search] })), "Opening oakhill.example");
  assert.equal(underWay(view({ text: "Oak Hill" })), "Answering…");
});
