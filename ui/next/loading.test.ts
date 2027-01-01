/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { test } from "node:test";

import type { ChoiceState } from "./choice.ts";
import { loadingOf, memoryState, NO_MEMORY, type MemoryState } from "./loading.ts";

const idle: ChoiceState = { asking: false, working: null, progress: null, percent: null, error: null };
const memory = (install: { state: string; reason?: string; step?: string; percent?: number }): MemoryState => memoryState({ enabled: true, install });

const words = (loading: ReturnType<typeof loadingOf>) => loading && [loading.words, loading.again].filter(Boolean).join(" ");

test("memory alone fills the bar, then starts, then is gone", () => {
  const at = (state: MemoryState) => loadingOf(idle, state, false);
  const filling = { of: "memory", kind: "filling", words: "Downloading memory engine" };
  // Without a size there's no percent, rather than one that stays at 0.
  assert.deepEqual(at(memory({ state: "installing", step: "python" })), { ...filling, percent: null });
  assert.deepEqual(at(memory({ state: "installing", step: "python", percent: 0 })), { ...filling, percent: 0 });
  assert.deepEqual(at(memory({ state: "installing", step: "python", percent: 37 })), { ...filling, percent: 37 });
  for (const state of [{ state: "installing", step: "packages" }, { state: "checking" }, { state: "waiting" }, { state: "not-installed" }])
    assert.deepEqual(at(memory(state)), { of: "memory", kind: "starting", percent: null, words: "Starting memory engine" }, state.state);
  assert.equal(at(memory({ state: "installed" })), null);
  assert.equal(at(NO_MEMORY), null);
});

test("the local AI and memory are one bar that only goes forward", () => {
  const follows = memoryState({ enabled: false, install: null, follows: true });
  const ai = (percent: number | null) => ({ ...idle, working: "local" as const, percent });
  const checking = loadingOf({ ...ai(null), progress: "Checking Skink’s AI…" }, follows, false);
  assert.deepEqual([checking?.kind, checking?.words], ["starting", "Checking Skink’s AI"], "a file that was here already");
  const steps = [
    loadingOf(ai(null), follows, false),
    loadingOf(ai(0), follows, true),
    loadingOf(ai(60), follows, true),
    loadingOf(ai(100), follows, true),
    loadingOf(idle, follows, true),
    loadingOf(idle, memoryState({ enabled: true, install: { state: "waiting" }, follows: true }), true),
    loadingOf(idle, memory({ state: "not-installed" }), true),
    loadingOf(idle, memory({ state: "installing", step: "python" }), true),
    loadingOf(idle, memory({ state: "installing", step: "python", percent: 50 }), true),
    loadingOf(idle, memory({ state: "installing", step: "python", percent: 100 }), true),
  ];
  assert.deepEqual(steps.map(step => step?.percent), [0, 0, 56, 93, 93, 93, 93, 93, 96, 100]);
  assert.deepEqual(steps.map(step => step?.words), [...Array(4).fill("Downloading Skink’s AI"), ...Array(6).fill("Downloading memory engine")]);
  assert.equal(loadingOf(idle, memory({ state: "installing", step: "packages" }), true)?.kind, "starting");
  assert.equal(loadingOf(idle, follows, false), null, "an AI that was never downloaded has no part in it");
  // With memory here already, there's only the AI to wait for. Then memory
  // starts with the next agent, and nothing says it downloads.
  assert.deepEqual(loadingOf(idle, memory({ state: "waiting" }), true), { of: "memory", kind: "starting", percent: null, words: "Starting memory engine" });
  assert.equal(loadingOf(ai(60), NO_MEMORY, false)?.percent, 60);
});

test("a failure says so in a few words, and the AI's comes before memory's", () => {
  const said = (install: { state: string; reason?: string }) => words(loadingOf(idle, memory(install), false));
  assert.equal(said({ state: "failed" }), "Skink can’t remember yet. Try again");
  assert.equal(said({ state: "failed", reason: "start" }), "Skink can’t remember right now. Try again");
  assert.equal(said({ state: "failed", reason: "room" }), "Skink needs 2 GB free. Try again");
  assert.equal(said({ state: "failed", reason: "unreadable" }), "Memory won’t open. Restart and try again");
  const failed = { ...idle, error: "The download stopped." };
  assert.equal(words(loadingOf(failed, memory({ state: "failed" }), false)), "Skink’s AI didn’t download. Try again");
  assert.equal(loadingOf({ ...failed, asking: true }, NO_MEMORY, false), null, "the question says why");
});

test("signing in to an online AI has no bar", () => {
  assert.equal(loadingOf({ ...idle, working: "chatgpt" }, memory({ state: "failed" }), false), null);
});
