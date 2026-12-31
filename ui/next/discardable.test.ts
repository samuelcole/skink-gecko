/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { TaskView } from "../src/agent/task.ts";
import type { ListState } from "./list.ts";
import { discardable } from "./discardable.ts";

const state = { items: [{ identifier: "i", state: "open", sessionId: "s", status: "idle" }],
  next: {}, running: [], asking: {}, queued: [], removing: [], modelWaiting: [] } as unknown as ListState;
const idle: TaskView = { identifier: "s", status: "idle", turns: [] };

test("a conversation can stay while its idle page goes, but not an offer or a quotation", () => {
  assert.ok(discardable(state, "s", () => idle));
  assert.ok(!discardable(state, "s", () => undefined));
  for (const turn of [{ handBack: {}, toolCalls: [] }, { toolCalls: [{ passage: {} }] }]) {
    assert.ok(!discardable(state, "s", () => ({ ...idle, turns: [turn] } as TaskView)));
  }
});

test("the open task, work and unanswered questions keep the page", () => {
  for (const change of [{ open: "i" }, { running: ["other", "i"] }, { queued: ["i"] }, { modelWaiting: ["i"] },
    { asking: { i: { text: "why", before: undefined } } }]) {
    assert.ok(!discardable({ ...state, ...change }, "s", () => idle));
  }
  assert.ok(!discardable(state, "s", () => ({ ...idle, status: "waiting" })));
});
