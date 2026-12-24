/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Skink's one line. There's only ever one, it is Skink, and where it is says
// where Skink is: a small spiral in the reply's button, or around the page
// while Skink has it. On its way it's one length shared between the two: what
// has left the button is around the page. Plain functions, so the drawing can
// be tested without a window; SkinkLine.tsx puts it on screen.

/** One round of the working movement, which starts and ends at rest. */
export const ROUND_MS = 4000;
/** The new UI's one timing: cubic-bezier(.3, .7, .2, 1), in 300 ms. */
export const MOVE_MS = 300;
/** The line's move between the button and the page: slower than the rest, so
 * the two halves are seen as one. */
export const HAND_MS = 500;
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

/** The spiral with `t` of it gone to the page, outer end first. `turn`, in
 * degrees around its middle, keeps its outer end pointing the way of `aim`
 * (in radians), as a reel turns while it's unwound. */
export function unwound(t: number, aim: number, loose = 0): { d: string; turn: number } {
  const to = 1 - clamp(t);
  const { headings } = SHAPE;
  const last = headings[headings.length - 1];
  const off = Math.atan2(Math.sin(aim - last), Math.cos(aim - last));
  const turn = last - headings[Math.round(to * (headings.length - 1))] + off * soft(t / 0.3);
  return { d: mark({ from: Math.min(loose, to), to }), turn: (turn * 180) / Math.PI };
}

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
type Point = [number, number];

/** In a narrow window the page's outer edge is covered this far while Skink
 * has it, so there's room for the line. */
const MAT = 6;
const MAT_CORNER = 16;
/** In a wide window there's room beside the page already. */
const GAP = 4;
const PAGE_CORNER = 10;

const arc = (x: number, y: number, r: number, from: number): Point[] =>
  Array.from({ length: 17 }, (_, i) => {
    const a = ((from + (i * 90) / 16) * Math.PI) / 180;
    return [x + r * Math.cos(a), y + r * Math.sin(a)];
  });

/** Where on the page's edge the line begins: the nearest place to the button. */
export function meeting(page: Box, [x, y]: Point, narrow: boolean): Point {
  if (!narrow) return [page.right + GAP, Math.min(page.bottom, Math.max(page.top + PAGE_CORNER, y))];
  const corner = MAT_CORNER + MAT / 2;
  return [Math.min(page.right - corner, Math.max(page.left + corner, x)), page.bottom - MAT / 2];
}

/** The line around the page, `t` of the way: both ways from where it begins.
 * A wide window's page runs off the bottom, and so does the line. In a narrow
 * one its ends meet. */
export function around(t: number, page: Box, button: Point, narrow: boolean): string {
  if (t <= 0) return "";
  const m = narrow ? MAT / 2 : -GAP;
  const [l, u, r, b] = [page.left + m, page.top + m, page.right - m, page.bottom - (narrow ? m : 0)];
  const q = narrow ? MAT_CORNER - m : PAGE_CORNER + GAP;
  const start = meeting(page, button, narrow);
  const over = [...arc(r - q, u + q, q, 270).reverse(), ...arc(l + q, u + q, q, 180).reverse()];
  if (!narrow) return cut([start, ...over, [l, b]], t) + cut([start, [r, b]], t);
  const loop: Point[] = [start, ...arc(r - q, b - q, q, 0).reverse(), ...over, ...arc(l + q, b - q, q, 90).reverse(), start];
  return t >= 1 ? `${cut(loop, 1)}Z` : cut(loop, t / 2) + cut([...loop].reverse(), t / 2);
}

/** The first `part` of the way along these points. */
function cut(points: Point[], part: number): string {
  const steps = points.slice(1).map((p, i) => Math.hypot(p[0] - points[i][0], p[1] - points[i][1]));
  let left = steps.reduce((sum, step) => sum + step, 0) * part;
  const line = [points[0]];
  for (let i = 0; i < steps.length && left > 0; i++) {
    const k = Math.min(1, left / (steps[i] || 1));
    line.push([mix(points[i][0], points[i + 1][0], k), mix(points[i][1], points[i + 1][1], k)]);
    left -= steps[i];
  }
  return `M${line.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join("L")}`;
}

/** What covers the page's outer edge in a narrow window, like the mat around a
 * print. The page itself doesn't move or change size. Drawn even-odd. */
export function matting(t: number, { left, top, right, bottom }: Box): string {
  if (t <= 0) return "";
  const m = MAT * t;
  const q = MAT_CORNER * t;
  const inner = [
    ...arc(right - m - q, top + m + q, q, 270), ...arc(right - m - q, bottom - m - q, q, 0),
    ...arc(left + m + q, bottom - m - q, q, 90), ...arc(left + m + q, top + m + q, q, 180),
  ];
  return `M${left} ${top}H${right}V${bottom}H${left}ZM${inner.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join("L")}Z`;
}
