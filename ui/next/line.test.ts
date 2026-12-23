/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { eased, growing, leaving, looseAt, MARK, mark, MOVE_MS, NOTHING, ROUND_MS, WHOLE, outline } from "./line.ts";

const circles = (d: string) =>
  [...d.matchAll(/M(\S+) (\S+)a(\S+)/g)].map(([, left, y, r]) => ({ x: Number(left) + Number(r), y: Number(y), r: Number(r) }));

test("the timing starts still, ends still, and never goes back", () => {
  assert.equal(eased(-1), 0);
  assert.equal(eased(0), 0);
  assert.equal(eased(1), 1);
  assert.equal(eased(2), 1);
  for (let x = 0; x < 1; x += 0.01) assert.ok(eased(x + 0.01) >= eased(x));
});

test("a round of the movement starts and ends at rest", () => {
  assert.equal(looseAt(0), 0);
  assert.ok(Math.abs(looseAt(ROUND_MS)) < 1e-9);
  assert.ok(looseAt(ROUND_MS / 2) > 0.3);
});

test("it grows out of nothing", () => {
  assert.equal(mark(growing(0)), "");
  assert.notEqual(mark(growing(MOVE_MS / 3)), "");
  assert.equal(growing(MOVE_MS).to, 1);
});

test("it goes on into the working movement with no pause and no jump", () => {
  for (let ms = 0; ms < 3000; ms += 16) {
    const now = growing(ms);
    const next = growing(ms + 16);
    const moved = Math.abs(next.from - now.from) + Math.abs(next.to - now.to);
    assert.ok(moved > 0 || (ms > 0 && Math.abs(looseAt(ms) - 0.34) < 0.001), `still at ${ms} ms`);
    if (ms > MOVE_MS / 2) assert.ok(moved < 0.1, `jumps at ${ms} ms`);
  }
});

test("stopped at any moment, it leaves from where it was and ends as nothing", () => {
  for (const ms of [20, 100, 250, 1000, 2000, 3999]) {
    const at = growing(ms);
    assert.deepEqual(leaving(0, at), at);
    assert.equal(mark(leaving(MOVE_MS, at)), "");
  }
});

test("started again while leaving, it carries on from where it was", () => {
  const at = leaving(60, growing(1500));
  assert.deepEqual(growing(0, at), at);
});

test("it stays inside its square, thinner toward the middle", () => {
  const all = circles(mark(WHOLE));
  assert.ok(all.length > 50);
  for (const { x, y, r } of all) {
    for (const v of [x, y]) assert.ok(v - r >= 0 && v + r <= MARK, `${x} ${y} ${r}`);
  }
  assert.ok(all[0].r < all[all.length - 1].r);
  assert.equal(mark(NOTHING), "");
});

test("it's one line: the circles always overlap", () => {
  for (const ms of [120, 300, 2150]) {
    const all = circles(mark(growing(ms)));
    for (let i = 1; i < all.length; i++) {
      assert.ok(Math.hypot(all[i].x - all[i - 1].x, all[i].y - all[i - 1].y) < all[i].r, `gap at ${ms} ms`);
    }
  }
});

test("the box's line starts as a small spiral in the corner and ends as the whole outline", () => {
  const span = (d: string) => {
    const at = [...d.replace(/A[\d.]+ [\d.]+ 0 0 0 /g, "L").matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(m => [Number(m[1]), Number(m[2])]);
    assert.ok(at.flat().every(Number.isFinite));
    return [0, 1].flatMap(c => [Math.min(...at.map(p => p[c])), Math.max(...at.map(p => p[c]))].map(Math.round));
  };
  const [left, right, top, bottom] = span(outline(0, 358, 48));
  assert.ok(left > 315 && right <= 358 && top >= 0 && bottom <= 48, `the spiral is at ${[left, right, top, bottom]}`);
  assert.deepEqual(span(outline(1, 358, 56)), [0, 358, 0, 56]);
  for (let t = 0; t <= 1; t += 0.05) {
    const [l, r, a, b] = span(outline(t, 358, 56));
    assert.ok(l >= -1 && r <= 359 && a >= -1 && b <= 57, `inside the box at ${t}: ${[l, r, a, b]}`);
  }
});
