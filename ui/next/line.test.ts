/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { BUTTON_LOOK, chasing, eased, Lap, MARK, mark, matting, meeting, nearest, PAGE_LOOK, unwound, wayAround, wayRound, type Look, type Way } from "./line.ts";

const circles = (d: string) =>
  [...d.matchAll(/M(\S+) (\S+)a(\S+)/g)].map(([, left, y, r]) => ({ x: Number(left) + Number(r), y: Number(y), r: Number(r) }));

test("the timing starts still, ends still, and never goes back", () => {
  assert.equal(eased(-1), 0);
  assert.equal(eased(0), 0);
  assert.equal(eased(1), 1);
  assert.equal(eased(2), 1);
  for (let x = 0; x < 1; x += 0.01) assert.ok(eased(x + 0.01) >= eased(x));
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

const total = (way: Way) => way.at[way.at.length - 1];
const drawn = (way: Way, door: number, off: number, t: number, look: Look) =>
  chasing(way, door, off, t, look).reduce((sum, { long }) => sum + long, 0);
const roundButton = wayRound({ left: 0, top: 0, right: 105, bottom: 39 }, 11.5);

test("what has left the button is around the page, at every moment", () => {
  for (const narrow of [false, true]) {
    const way = wayAround(page, narrow);
    for (const t of [0, 0.1, 0.4, 0.75, 1]) {
      assert.ok(Math.abs(drawn(way, 0.4, 0.2, t, PAGE_LOOK) / total(way) - 0.91 * t) < 0.01, `${t} on the page`);
      assert.equal(circles(unwound(t, 0).d).length > 0, t < 1, `${t} in the button`);
    }
  }
});

test("it never closes, wherever it is on its way, and its tail thins out", () => {
  for (const [way, look] of [[wayAround(page, false), PAGE_LOOK], [roundButton, BUTTON_LOOK]] as const) {
    for (let k = 0; k < 40; k++) {
      const pieces = chasing(way, k / 40, 0, 1, look);
      assert.equal(pieces.length, chasing(way, 0, 0, 0, look).length, "each piece keeps its place");
      const long = pieces.reduce((sum, piece) => sum + piece.long, 0);
      assert.ok(Math.abs(long / total(way) - 0.91) < 0.01, `${k}: ${long / total(way)}`);
      for (const { d, long, shape } of pieces) if (d && !shape) assert.ok(Math.abs(length(d) - long) < 0.2);
      const tail = pieces.slice(look.fixed + 2);
      for (let i = 1; i < tail.length; i++) assert.ok(tail[i].width > tail[i - 1].width);
      assert.ok(look.fades ? tail.every(({ strength }) => strength < 1) : tail.length === 0);
    }
  }
});

test("its lengths meet on a straight side, at a whole pixel", () => {
  const way = wayAround(page, false);
  const ends = chasing(way, 0.3, 0, 1, PAGE_LOOK).slice(0, PAGE_LOOK.fixed).filter(({ d }) => d).map(({ d }) => points(d)[0]);
  assert.ok(ends.length > 20);
  for (const [x, y] of ends) {
    const side = [196, 904].includes(x) ? y : x;
    assert.ok([196, 904].includes(x) || [52, 846].includes(y), `${x} ${y}`);
    assert.equal(side, Math.round(side));
  }
});

test("a step along the way changes only its two ends", () => {
  const way = wayAround(page, false);
  const step = 1 / 60 / (PAGE_LOOK.lap / 1000);
  const ends = chasing(way, 0, 0, 0, PAGE_LOOK).length - PAGE_LOOK.fixed + 4;
  let most = 0;
  for (let k = 0; k < 200; k++) {
    const [a, b] = [chasing(way, k * step * 7, 0, 1, PAGE_LOOK), chasing(way, k * step * 7 + step, 0, 1, PAGE_LOOK)];
    most = Math.max(most, a.filter(({ d }, i) => d !== b[i].d).length);
  }
  assert.ok(most <= ends, `${most} pieces`);
});

test("it comes and goes without a jump, even turning back halfway", () => {
  const lap = new Lap();
  const way = wayAround(page, false);
  const ends = (t: number, door = 0.42) => {
    const at = lap.at(t, () => door);
    const half = 0.455;
    return [at.door + (at.off - half) * t, at.door + (at.off + half) * t];
  };
  const moves = [0, 0.02, 0.5, 0.98, 1];
  let before = ends(0);
  const near = (now: number[], most: number, what: string) => {
    // The same place, however many turns apart.
    for (const [a, b] of now.map((v, i) => [v, before[i]])) {
      const off = Math.abs(((a - b + 0.5) % 1 + 1) % 1 - 0.5);
      assert.ok(off <= most, `${what}: ${off}`);
    }
    before = now;
  };
  for (const t of moves.slice(1, 3)) before = ends(t);
  for (const t of [0.52, 0.5, 0.48]) near(ends(t), 0.02, `turning back at ${t}`);
  before = ends(1);
  for (const trip of [0.2, 0.61, 0.97, 1.4]) {
    lap.middle = trip;
    before = ends(1);
    near(ends(0.99), 0.012, `leaving after ${trip}`);
    near(ends(0.98), 0.012, `leaving after ${trip}`);
    near(ends(0.99, 0.1), 0.012, "Skink takes it again at once");
    near(ends(1), 0.012, "there again");
  }
  assert.ok(total(way) > 0);
});

test("it leaves by the shorter way", () => {
  const lap = new Lap();
  for (const [middle, door] of [[0.9, 0.1], [3.2, 0.9], [0.5, 0.4]]) {
    lap.at(1, () => 0);
    lap.middle = middle;
    assert.ok(Math.abs(lap.at(0.9, () => door).off) <= 0.5);
    lap.at(0, () => 0);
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
  const way = wayAround(page, false);
  assert.deepEqual(meeting(page, button, false), [904, 790]);
  const [first] = points(chasing(way, nearest(way, [904, 790]), 0, 0.001, PAGE_LOOK).map(({ d }) => d).join(""));
  assert.ok(Math.hypot(first[0] - 904, first[1] - 790) < 3, `${first}`);
  // Four pixels off it all the way, around its rounded corners too.
  for (const [x, y] of way.points.filter(([, y]) => y < 820)) {
    const [dx, dy] = [Math.max(210 - x, x - 890, 0), Math.max(66 - y, 0)];
    assert.ok(Math.abs(Math.hypot(dx, dy) - 14) < 0.02, `${x} ${y}`);
  }
  const phone = { left: 0, top: 0, right: 390, bottom: 700 };
  assert.deepEqual(meeting(phone, [360, 730], true), [360, 697]);
  for (const [x, y] of wayAround(phone, true).points) assert.ok(x >= 2.99 && x <= 387.01 && y >= 2.99 && y <= 697.01, `${x} ${y}`);
  assert.equal(matting(0, phone), "", "the page is edge to edge while it's yours");
});
