/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { around, eased, looseAt, MARK, mark, matting, meeting, ROUND_MS, unwound } from "./line.ts";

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

test("it stays inside its square, thinner toward the middle", () => {
  const all = circles(mark({ from: 0, to: 1 }));
  assert.ok(all.length > 50);
  for (const { x, y, r } of all) {
    for (const v of [x, y]) assert.ok(v - r >= 0 && v + r <= MARK, `${x} ${y} ${r}`);
  }
  assert.ok(all[0].r < all[all.length - 1].r);
  assert.equal(mark({ from: 0, to: 0 }), "");
});


const page = { left: 200, top: 56, right: 900, bottom: 820 };
const button: [number, number] = [1150, 790];
const points = (d: string) => [...d.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map(m => [Number(m[1]), Number(m[2])]);
const length = (d: string) =>
  d.split("M").slice(1).reduce((sum, one) => {
    const at = points(`M${one}`);
    return sum + at.slice(1).reduce((n, p, i) => n + Math.hypot(p[0] - at[i][0], p[1] - at[i][1]), 0);
  }, 0);

test("what has left the button is around the page, at every moment", () => {
  for (const narrow of [false, true]) {
    const all = length(around(1, page, button, narrow));
    for (const t of [0, 0.1, 0.4, 0.75, 1]) {
      assert.ok(Math.abs(length(around(t, page, button, narrow)) / all - t) < 0.02, `${t} on the page`);
      const left = circles(unwound(t, 0).d);
      assert.equal(left.length > 0, t < 1, `${t} in the button`);
    }
  }
});

test("some of the spiral is left until the last of it has gone, however loose it was", () => {
  for (const loose of [0.3, 0.6, 0.8]) {
    for (const t of [0.3, 0.6, 0.9]) assert.ok(circles(unwound(t, 0, loose).d).length > 0, `${loose} loose at ${t}`);
    assert.equal(unwound(1, 0, loose).d, "");
  }
});

test("the spiral's outer end turns toward where the line begins", () => {
  const whole = circles(mark({ from: 0, to: 1 }));
  assert.equal(unwound(0, 2).turn, 0, "at rest it's upright");
  assert.equal(unwound(0, 2).d, mark({ from: 0, to: 1 }));
  for (const aim of [Math.PI, -Math.PI / 2]) {
    for (const t of [0.35, 0.6]) {
      const { d, turn } = unwound(t, aim);
      const [a, b] = circles(d).slice(-6).filter((_, i) => i === 0 || i === 5);
      const way = Math.atan2(b.y - a.y, b.x - a.x) + (turn * Math.PI) / 180 - aim;
      assert.ok(Math.cos(way) > 0.95, `${aim} at ${t}: off by ${way}`);
    }
  }
  assert.ok(whole.length > 0);
});

test("the line begins at the nearest place on the page's edge, and stays off the page", () => {
  assert.deepEqual(meeting(page, button, false), [904, 790]);
  assert.deepEqual(points(around(0.2, page, button, false))[0], [904, 790]);
  // Four pixels off it all the way, around its rounded corners too.
  for (const [x, y] of points(around(1, page, button, false)).filter(([, y]) => y < 820)) {
    const [dx, dy] = [Math.max(210 - x, x - 890, 0), Math.max(66 - y, 0)];
    assert.ok(Math.abs(Math.hypot(dx, dy) - 14) < 0.02, `${x} ${y}`);
  }
  const phone = { left: 0, top: 0, right: 390, bottom: 700 };
  assert.deepEqual(meeting(phone, [360, 730], true), [360, 697]);
  for (const [x, y] of points(around(1, phone, [360, 730], true))) assert.ok(x >= 2.99 && x <= 387.01 && y >= 2.99 && y <= 697.01, `${x} ${y}`);
  assert.equal(matting(0, phone), "", "the page is edge to edge while it's yours");
});
