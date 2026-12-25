/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { discardable, IDLE_MS, type PageState } from "./discardable.ts";

const page = (over: Partial<PageState> = {}): PageState => ({
  viewing: false, holder: null, audible: false, hasUnsavedInput: false, idleMs: IDLE_MS, ...over,
});

test("an idle, silent, unheld page with nothing unsaved may go", () => {
  assert.equal(discardable(page()), true);
});

test("its own task being viewed keeps it, whichever page is in front", () => {
  assert.equal(discardable(page({ viewing: true })), false);
});

test("Skink mid-use of a background task's page keeps it", () => {
  assert.equal(discardable(page({ holder: "skink" })), false);
});

test("the person holding it, with nothing else against it, doesn't keep it", () => {
  assert.equal(discardable(page({ holder: "person" })), true);
});

test("sound keeps it", () => {
  assert.equal(discardable(page({ audible: true })), false);
});

test("unsaved input on the page keeps it", () => {
  assert.equal(discardable(page({ hasUnsavedInput: true })), false);
});

test("not idle long enough keeps it", () => {
  assert.equal(discardable(page({ idleMs: IDLE_MS - 1 })), false);
});
