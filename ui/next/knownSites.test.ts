/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { KnownSites, siteDescription } from "./knownSites.ts";

const first = { origin: "https://books.example", search: true };
const second = { origin: "https://www.books.example", search: false };

test("describe a saved search only when the agent confirms one", () => {
  assert.equal(siteDescription(first), "Skink can search this site.");
  assert.equal(siteDescription(second), "");
});

test("the overview distinguishes starting, empty and saved, without retaining the sites", async () => {
  const pages = [null, { sites: [], more: false }, { sites: [first], more: false }];
  const list = new KnownSites({ sites: async () => pages.shift()!, removeSite: async () => {} });
  for (const expected of [null, false, true]) {
    await list.read();
    assert.equal(list.getSnapshot().available, expected);
    assert.deepEqual(list.getSnapshot().rows, []);
  }
});

test("read more after the last origin and remove only one, even with repeated presses", async () => {
  const calls: string[] = [];
  const list = new KnownSites({
    sites: async after => {
      if (after === null) return { sites: [first], more: true };
      assert.equal(after, first.origin);
      return { sites: [second], more: false };
    },
    removeSite: async origin => { calls.push(origin); },
  });
  await list.open();
  await list.read(true);
  assert.deepEqual(list.getSnapshot().rows, [first, second]);
  await list.remove("https://other.example");
  await Promise.all([list.remove(first.origin), list.remove(first.origin)]);
  assert.deepEqual(calls, [first.origin]);
  assert.deepEqual(list.getSnapshot().rows, [second]);
  list.close();
  assert.deepEqual(list.getSnapshot().rows, []);
});

test("failed removal keeps the row, and a late result cannot change a reopened list", async () => {
  const late = Promise.withResolvers<void>();
  let attempts = 0;
  const list = new KnownSites({
    sites: async () => ({ sites: [first], more: false }),
    removeSite: async () => { if (!attempts++) throw Error(); await late.promise; },
  });
  await list.open();
  await list.remove(first.origin);
  assert.deepEqual(list.getSnapshot().rows, [first]);
  assert.ok(list.getSnapshot().error);
  const pending = list.remove(first.origin);
  list.close();
  await list.open();
  late.resolve();
  await pending;
  assert.deepEqual(list.getSnapshot().rows, [first]);
  assert.equal(list.getSnapshot().error, "");
});
