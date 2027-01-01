/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { test } from "node:test";

import type { ChoiceState } from "./choice.ts";
import { loadingOf, memoryState, NO_MEMORY, type MemoryState } from "./loading.ts";

const idle: ChoiceState = { asking: false, working: null, progress: null, percent: null, error: null };
const memory = (install: { state: string; reason?: string; step?: string; percent?: number }): MemoryState => memoryState({ enabled: true, install });

test("memory alone fills one piece, then starts, then is gone", () => {
  const at = (state: MemoryState) => loadingOf(idle, state, false);
  assert.deepEqual(at(memory({ state: "installing", step: "python" })), { of: "memory", kind: "filling", parts: [0] });
  assert.deepEqual(at(memory({ state: "installing", step: "python", percent: 37 })), { of: "memory", kind: "filling", parts: [37] });
  for (const state of [{ state: "installing", step: "packages" }, { state: "checking" }, { state: "waiting" }, { state: "not-installed" }])
    assert.deepEqual(at(memory(state)), { of: "memory", kind: "starting", parts: [] }, state.state);
  assert.equal(at(memory({ state: "installed" })), null);
  assert.equal(at(NO_MEMORY), null);
});

test("the local AI comes first, and the bar never goes back", () => {
  const follows = memoryState({ enabled: false, install: null, follows: true });
  const ai = (percent: number | null) => ({ ...idle, working: "local" as const, percent });
  assert.equal(loadingOf({ ...ai(null), progress: "Checking Skink’s AI…" }, follows, false)?.kind, "starting", "a file that was here already");
  const steps = [
    loadingOf(ai(null), follows, false),
    loadingOf(ai(0), follows, true),
    loadingOf(ai(60), follows, true),
    loadingOf(ai(100), follows, true),
    loadingOf(idle, follows, true),
    loadingOf(idle, memory({ state: "installing", step: "python" }), true),
    loadingOf(idle, memory({ state: "installing", step: "python", percent: 50 }), true),
  ];
  assert.deepEqual(steps.map(step => step?.parts), [[0, 0], [0, 0], [60, 0], [100, 0], [100, 0], [100, 0], [100, 50]]);
  assert.equal(loadingOf(idle, follows, false), null, "an AI that was never downloaded has no piece");
  // With memory here already, there's only the AI to wait for.
  assert.deepEqual(loadingOf(ai(60), NO_MEMORY, false)?.parts, [60]);
});

test("a failure says so in a few words, and the AI's comes before memory's", () => {
  const words = (install: { state: string; reason?: string }) => loadingOf(idle, memory(install), false)?.words?.join(" ");
  assert.equal(words({ state: "failed" }), "Skink can’t remember yet. Try again");
  assert.equal(words({ state: "failed", reason: "start" }), "Skink can’t remember right now. Try again");
  assert.equal(words({ state: "failed", reason: "room" }), "Skink needs 2 GB free. Try again");
  assert.equal(words({ state: "failed", reason: "unreadable" }), "Memory won’t open. Restart and try again");
  const failed = { ...idle, error: "The download stopped." };
  assert.equal(loadingOf(failed, memory({ state: "failed" }), false)?.words?.join(" "), "Skink’s AI didn’t download. Try again");
  assert.equal(loadingOf({ ...failed, asking: true }, NO_MEMORY, false), null, "the question says why");
});

test("signing in to an online AI has no bar", () => {
  assert.equal(loadingOf({ ...idle, working: "chatgpt" }, memory({ state: "failed" }), false), null);
});
