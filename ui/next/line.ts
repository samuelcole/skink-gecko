/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Skink's one line. While Skink works it's a small spiral inside the button
// that stops it: it grows out of a point, breathes, and goes back into the
// point. Plain functions of time, so the drawing can be tested without a
// window; WorkButton.tsx puts it on screen.

/** One round of the working movement, which starts and ends at rest. */
export const ROUND_MS = 4000;
/** The new UI's one timing: cubic-bezier(.3, .7, .2, 1), in 300 ms. */
export const MOVE_MS = 300;
/** How much of the inner end lets go at the far point of a round. */
const LOOSE = 0.34;
/** The button's drawing is this many units square. */
export const MARK = 18;

const STEPS = 240;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (v: number) => Math.min(1, Math.max(0, v));

/** The one timing as a function of how much of its time has passed, 0 to 1. */
export function eased(x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 24; i++) {
    const s = (low + high) / 2;
    const m = 1 - s;
    if (3 * m * m * s * 0.3 + 3 * m * s * s * 0.2 + s ** 3 < x) low = s;
    else high = s;
  }
  const m = 1 - low;
  return 3 * m * m * low * 0.7 + 3 * m * low * low + low ** 3;
}

/** How much of the line's inner end has let go, `ms` into the movement. */
export function looseAt(ms: number): number {
  return (LOOSE * (1 - Math.cos((2 * Math.PI * ms) / ROUND_MS))) / 2;
}

/** The part of the line to draw: 0 is its middle, 1 its outer end. */
export interface Part {
  from: number;
  to: number;
}
export const NOTHING: Part = { from: 0, to: 0 };
export const WHOLE: Part = { from: 0, to: 1 };

/** `ms` after Skink started: out of a point, and straight on into the
 * movement, which begins while the line is still growing. */
export function growing(ms: number, start: Part = NOTHING): Part {
  const grown = eased(ms / MOVE_MS);
  return {
    from: start.from * (1 - grown) + (ms > MOVE_MS / 2 ? looseAt(ms - MOVE_MS / 2) : 0),
    to: mix(start.to, 1, grown),
  };
}

/** `ms` after Skink stopped: back into the point, from wherever it was. */
export function leaving(ms: number, start: Part): Part {
  const left = 1 - eased(ms / MOVE_MS);
  return { from: start.from * left, to: start.to * left };
}

// The spiral's shape: points placed by eye on a 100 by 100 square, from the
// middle outward, then the turning evened out as a practiced hand would.
const SHAPE = (() => {
  const L = [-1, 0];
  const R = [1, 0];
  const U = [0, -1];
  const D = [0, 1];
  const nodes: [number, number, number[]][] = [
    [63, 47, D],
    [47, 64, L],
    [23, 43, U],
    [54, 13, R],
    [89, 52, D],
    [36, 89, L],
  ];
  const raw: number[][] = [];
  for (let i = 0; i < nodes.length - 1; i++) {
    const [x, y, d] = nodes[i];
    const [X, Y, e] = nodes[i + 1];
    const reach = (v: number[]) => Math.abs((X - x) * v[0] + (Y - y) * v[1]) * 0.58;
    const a = [x + d[0] * reach(d), y + d[1] * reach(d)];
    const b = [X - e[0] * reach(e), Y - e[1] * reach(e)];
    for (let j = 0; j < 40; j++) {
      const t = j / 40;
      const m = 1 - t;
      raw.push([0, 1].map(c => m ** 3 * [x, y][c] + 3 * m * m * t * a[c] + 3 * m * t * t * b[c] + t ** 3 * [X, Y][c]));
    }
  }
  raw.push([36, 89]);
  // Evenly spaced along the curve.
  const length = [0];
  for (let i = 1; i < raw.length; i++) length.push(length[i - 1] + Math.hypot(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1]));
  let k = 0;
  const even = Array.from({ length: STEPS + 1 }, (_, n) => {
    const at = (length[length.length - 1] * n) / STEPS;
    while (k < length.length - 2 && length[k + 1] < at) k++;
    const f = (at - length[k]) / (length[k + 1] - length[k]);
    return [0, 1].map(c => mix(raw[k][c], raw[k + 1][c], f));
  });
  // The turn at each point, smoothed.
  const first = Math.atan2(even[1][1] - even[0][1], even[1][0] - even[0][0]);
  const turns: number[] = [];
  let last = first;
  for (let i = 1; i < STEPS; i++) {
    const a = Math.atan2(even[i + 1][1] - even[i][1], even[i + 1][0] - even[i][0]);
    let d = a - last;
    d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
    turns.push(d);
    last = a;
  }
  let heading = first;
  const headings = [first];
  const points: [number, number][] = [
    [0, 0],
    [Math.cos(heading), Math.sin(heading)],
  ];
  for (let i = 0; i < turns.length; i++) {
    let sum = 0;
    let all = 0;
    for (let j = -40; j <= 40; j++) {
      const weight = Math.exp((-j * j) / 392);
      sum += turns[Math.min(turns.length - 1, Math.max(0, i + j))] * weight;
      all += weight;
    }
    heading += sum / all;
    headings.push(heading);
    const [x, y] = points[points.length - 1];
    points.push([x + Math.cos(heading), y + Math.sin(heading)]);
  }
  // Fitted to MARK, with a tenth of it left free on each side.
  const range = [0, 1].map(c => [Math.min(...points.map(p => p[c])), Math.max(...points.map(p => p[c]))]);
  const scale = Math.min(...range.map(([low, high]) => (MARK * 0.8) / (high - low)));
  return {
    points: points.map(p => [0, 1].map(c => MARK / 2 + (p[c] - (range[c][0] + range[c][1]) / 2) * scale) as [number, number]),
    /** Which way each step goes, and how long a step is. */
    headings,
    step: scale,
  };
})();
const POINTS = SHAPE.points;

/** Half the line's width at `u` along it: a slight taper to the inner tip. */
const radius = (u: number) => ((5.2 + 4.6 * u ** 0.85) * 1.12 * MARK) / 200;

const DOTS = 140;

/** The line as an SVG path, or "" when there's nothing to draw. Small
 * circles rather than a stroke, because the width changes along it. */
export function mark({ from, to }: Part): string {
  if (to - from < 0.012) return "";
  const n = (v: number) => v.toFixed(2);
  let d = "";
  for (let i = 0; i <= DOTS; i++) {
    const u = clamp(mix(from, to, i / DOTS));
    const [x, y] = POINTS[Math.round(u * STEPS)];
    const r = radius(u);
    d += `M${n(x - r)} ${n(y)}a${n(r)} ${n(r)} 0 1 0 ${n(2 * r)} 0a${n(r)} ${n(r)} 0 1 0 ${n(-2 * r)} 0Z`;
  }
  return d;
}

const soft = (v: number) => {
  const x = clamp(v);
  return x * x * (3 - 2 * x);
};

/** The reply box's corners, and the weight of its line. */
const CORNER = 12;
const THICK = 1.5;
/** How big the bar's spiral is, and how far its middle is from the corner. */
const SPIRAL = 32;
const INSET = 24;

/** The same line around a box `w` by `h`: at 0 it's the spiral in the bottom
 * right corner, at 1 the box's whole outline. In between, its two ends set
 * off around the box in opposite directions and meet on the top edge.
 * `loose` is how much of the inner end has let go, while Skink works. */
export function outline(t: number, w: number, h: number, loose = 0): string {
  const scale = SPIRAL / MARK;
  const n = (v: number) => v.toFixed(2);
  const half = THICK / 2;
  const [left, top, right, bottom] = [half, half, w - half, h - half];
  const c = CORNER - half;
  const corner = (c * Math.PI) / 2;
  const settle = soft(t / 0.35);
  const end = POINTS[STEPS];
  const x = w - INSET + (end[0] - MARK / 2) * scale;
  const y = mix(h - INSET + (end[1] - MARK / 2) * scale, bottom, settle);

  // Once around the box, from where the spiral's outer end meets its bottom.
  const arc = (cx: number, cy: number, from: number) =>
    Array.from({ length: 25 }, (_, i) => {
      const a = ((from + i * 3.75) * Math.PI) / 180;
      return [cx + c * Math.cos(a), cy + c * Math.sin(a)];
    });
  const way = [
    [x, bottom],
    ...arc(left + c, bottom - c, 90),
    ...arc(left + c, top + c, 180),
    ...arc(right - c, top + c, 270),
    ...arc(right - c, bottom - c, 0),
    [x, bottom],
  ];
  const s = (v: number[]) => `${n(v[0])} ${n(v[1])}`;
  if (t >= 1) {
    // Closed: two rings, so there's no beginning and no end.
    const loop = way.slice(1, -1);
    const ring = (side: number) =>
      loop.map((v, i) => {
        const a = loop[(i + loop.length - 1) % loop.length];
        const e = loop[(i + 1) % loop.length];
        const d = Math.hypot(e[0] - a[0], e[1] - a[1]);
        return s([v[0] - ((side * (e[1] - a[1])) / d) * half, v[1] + ((side * (e[0] - a[0])) / d) * half]);
      });
    return `M${ring(1).join("L")}ZM${ring(-1).reverse().join("L")}Z`;
  }
  const far = [0];
  for (let i = 1; i < way.length; i++) far.push(far[i - 1] + Math.hypot(way[i][0] - way[i - 1][0], way[i][1] - way[i - 1][1]));
  const all = far[far.length - 1];
  const flat = right - c - x;
  const side = bottom - top - 2 * c;
  const meet = flat + 2 * corner + side + 60; // where the ends touch, from the inner one's side
  const part = (from: number, to: number) => {
    const at = (v: number) => {
      let i = 1;
      while (i < far.length - 1 && far[i] < v) i++;
      const k = (v - far[i - 1]) / (far[i] - far[i - 1] || 1);
      return [0, 1].map(j => mix(way[i - 1][j], way[i][j], k));
    };
    return [at(from), ...way.filter((_, i) => far[i] > from + 0.01 && far[i] < to - 0.01), at(to)];
  };

  // The inner side: its curl opens while it runs up the box.
  const rest = SHAPE.step * scale * STEPS;
  const run = meet - 26;
  const short = (all - meet) * (1 - t);
  const long = t > 0 ? meet - run * Math.tanh(short / run) + (rest - 26) * (1 - soft(t / 0.7)) : rest;
  const open = soft(t / 0.85);
  const bend = (v: number) =>
    v < flat ? 0
    : v < flat + corner ? (v - flat) / c
    : v < flat + corner + side ? Math.PI / 2
    : Math.min(Math.PI, Math.PI / 2 + (v - flat - corner - side) / c);
  let line: number[][];
  let along: number[];
  if (open >= 1) {
    line = part(all - long, all);
    along = line.map(() => 1);
  } else {
    const last = SHAPE.headings[STEPS - 1];
    const lean = mix(last, 3 * Math.PI, settle);
    const first = Math.round(clamp(loose * (1 - soft(t / 0.5))) * STEPS);
    const step = long / STEPS;
    let p = [x, y];
    line = [p];
    for (let i = STEPS - 1; i >= first; i--) {
      const a = lean + (SHAPE.headings[i] - last) * (1 - open) - bend((STEPS - i - 0.5) * step) * open;
      p = [p[0] - step * Math.cos(a), p[1] - step * Math.sin(a)];
      line.unshift(p);
    }
    along = line.map((_, i) => (first + i) / STEPS);
  }
  // The outer side, already laid along the box.
  if (t > 0) {
    for (const v of part(0, (all - meet) * t).slice(1)) {
      line.push([v[0], v[1] + (v[1] > bottom - 0.01 ? y - bottom : 0)]);
      along.push(1);
    }
  }
  const even = soft(t / 0.6);
  const wide = (u: number) => mix(((5.2 + 4.6 * u ** 0.85) * 1.08 * SPIRAL) / 100, THICK, even) / 2;
  const one: string[] = [];
  const other: string[] = [];
  line.forEach((v, i) => {
    const a = line[Math.max(0, i - 1)];
    const e = line[Math.min(line.length - 1, i + 1)];
    const d = Math.hypot(e[0] - a[0], e[1] - a[1]) || 1;
    const r = wide(along[i]);
    const [nx, ny] = [(-(e[1] - a[1]) / d) * r, ((e[0] - a[0]) / d) * r];
    one.push(s([v[0] + nx, v[1] + ny]));
    other.push(s([v[0] - nx, v[1] - ny]));
  });
  const tip = (u: number) => `A${n(wide(u))} ${n(wide(u))} 0 0 0 `;
  other.reverse();
  return `M${one.join("L")}${tip(along[along.length - 1])}${other.join("L")}${tip(along[0])}${one[0]}Z`;
}
