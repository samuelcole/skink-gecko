/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Skink's one line. There's only ever one, it is Skink, and where it is says
// where Skink is: a small spiral in the reply's button at rest, round that
// button while Skink thinks, or around the page while Skink has it. On its way
// it's one length shared between the two: what has left one is at the other.
// Plain functions, so the drawing can be tested without a window; SkinkLine.tsx
// puts it on screen.

/** The new UI's one timing: cubic-bezier(.3, .7, .2, 1), in 300 ms. */
export const MOVE_MS = 300;
/** The line's move between the button and the page: slower than the rest, so
 * the two halves are seen as one. */
export const HAND_MS = 500;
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

export const soft = (v: number) => {
  const x = clamp(v);
  return x * x * (3 - 2 * x);
};

/** The spiral with `t` of it gone, outer end first. `turn`, in
 * degrees around its middle, keeps its outer end pointing the way of `aim`
 * (in radians), as a reel turns while it's unwound. */
export function unwound(t: number, aim: number): { d: string; turn: number } {
  const to = 1 - clamp(t);
  const { headings } = SHAPE;
  const last = headings[headings.length - 1];
  const off = Math.atan2(Math.sin(aim - last), Math.cos(aim - last));
  const turn = last - headings[Math.round(to * (headings.length - 1))] + off * soft(t / 0.3);
  return { d: mark({ from: 0, to }), turn: (turn * 180) / Math.PI };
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
export function meeting(page: Box, [x, y]: [number, number], narrow: boolean): [number, number] {
  if (!narrow) return [page.right + GAP, Math.min(page.bottom, Math.max(page.top + PAGE_CORNER, y))];
  const corner = MAT_CORNER + MAT / 2;
  return [Math.min(page.right - corner, Math.max(page.left + corner, x)), page.bottom - MAT / 2];
}

/** How the line looks where it goes round something. It never closes: it goes
 * round after its own tail. */
export interface Look {
  /** Once round, in ms. */
  lap: number;
  thick: number;
  /** The tail's far end. */
  thin: number;
  /** How long the tail is at most: pixels, or a part of the way when under 1. */
  tail: number;
  /** A small one's tail fades as well. */
  fades: boolean;
  /** It's drawn in fixed lengths, so only its two ends change as it goes. */
  fixed: number;
}
export const PAGE_LOOK: Look = { lap: 20000, thick: 2.4, thin: 0.5, tail: 170, fades: false, fixed: 40 };
/** The same gesture, small. The same time for a lap would look slower. */
export const BUTTON_LOOK: Look = { lap: 5200, thick: 2, thin: 0.7, tail: 0.45, fades: true, fixed: 6 };
/** The part of the way that's open between its head and its tail. */
const OPEN = 0.09;
const THINNING = 16;

/** A closed way with round corners, clockwise. */
export interface Way {
  points: [number, number][];
  /** How far along each point is, and all of it at the end. */
  at: number[];
}

export function wayRound({ left: l, top: u, right: r, bottom: b }: Box, q: number): Way {
  const points = [...arc(l + q, u + q, q, 180), ...arc(r - q, u + q, q, 270), ...arc(r - q, b - q, q, 0), ...arc(l + q, b - q, q, 90)];
  const at = [0];
  for (let i = 1; i <= points.length; i++) {
    const [p, n] = [points[i - 1], points[i % points.length]];
    at.push(at[i - 1] + Math.hypot(n[0] - p[0], n[1] - p[1]));
  }
  return { points, at };
}

/** A wide window's page runs off the bottom, and so does the line: `under` is
 * how far below the page it crosses, out of sight. */
export function wayAround({ left, top, right, bottom }: Box, narrow: boolean, under = 26): Way {
  const m = narrow ? MAT / 2 : -GAP;
  return wayRound({ left: left + m, top: top + m, right: right - m, bottom: narrow ? bottom - m : bottom + under }, narrow ? MAT_CORNER - m : PAGE_CORNER + GAP);
}

const whole = ({ at }: Way) => at[at.length - 1];
const round = (s: number, all: number) => ((s % all) + all) % all;

/** Which part of the way round the nearest place to a point is, 0 to 1. */
export function nearest(way: Way, [x, y]: [number, number]): number {
  const { points, at } = way;
  let best = 0;
  let far = Infinity;
  points.forEach(([a, b], i) => {
    const [c, d] = points[(i + 1) % points.length];
    const size = (c - a) ** 2 + (d - b) ** 2;
    const k = size === 0 ? 0 : clamp(((x - a) * (c - a) + (y - b) * (d - b)) / size);
    const off = Math.hypot(a + (c - a) * k - x, b + (d - b) * k - y);
    if (off < far) [far, best] = [off, at[i] + (at[i + 1] - at[i]) * k];
  });
  return round(best / whole(way), 1);
}

/** The way from `from` to `to`, which can be past the end of a turn. */
function part(way: Way, from: number, to: number): string {
  const { points, at } = way;
  const all = whole(way);
  const start = round(from, all);
  const end = start + to - from;
  let i = 0;
  while (i < points.length - 1 && at[i + 1] <= start) i++;
  let base = 0;
  const place = (s: number) => {
    const [p, n] = [points[i], points[(i + 1) % points.length]];
    const k = (s - base - at[i]) / (at[i + 1] - at[i] || 1);
    return [mix(p[0], n[0], k), mix(p[1], n[1], k)];
  };
  const line = [place(start)];
  while (base + at[i + 1] < end) {
    i++;
    if (i === points.length) [i, base] = [0, base + all];
    line.push(points[i]);
  }
  line.push(place(end));
  return `M${line.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join("L")}`;
}

/** Where the line's fixed lengths meet: on a straight side and a whole pixel,
 * so that nothing shows there. */
function joints(way: Way, count: number): number[] {
  const { points, at } = way;
  return Array.from({ length: count }, (_, n) => {
    const s = (whole(way) * n) / count;
    let i = 0;
    while (at[i + 1] <= s) i++;
    // The corners are many short steps; the next side begins after them.
    while (i < points.length && at[i + 1] - at[i] < 4) i++;
    if (i === points.length) return whole(way);
    const [p, q] = [points[i], points[(i + 1) % points.length]];
    const long = at[i + 1] - at[i];
    const axis = Math.abs(q[0] - p[0]) > Math.abs(q[1] - p[1]) ? 0 : 1;
    const k = clamp((s - at[i]) / long);
    const place = Math.round(mix(p[axis], q[axis], k));
    return at[i] + clamp((place - p[axis]) / (q[axis] - p[axis])) * long;
  });
}

/** An outline of the way from `from` to `to`, `wide` at each place, so that a
 * length that thins out is still one shape. Its ends are round where it ends. */
function ribbon(way: Way, from: number, to: number, bends: number[], wide: (s: number) => number, starts: boolean, ends: boolean): string {
  const { points, at } = way;
  const all = whole(way);
  const stops = [from, to, ...bends.filter(s => s > from && s < to)];
  for (let lap = Math.floor(from / all) * all; lap < to; lap += all) {
    for (let i = 0; i < points.length; i++) if (at[i] + lap > from && at[i] + lap < to) stops.push(at[i] + lap);
  }
  stops.sort((a, b) => a - b);
  const sides: [string[], string[]] = [[], []];
  const show = (x: number, y: number) => `${x.toFixed(2)} ${y.toFixed(2)}`;
  for (const s of stops) {
    const here = round(s, all);
    let i = 0;
    while (i < points.length - 1 && at[i + 1] <= here) i++;
    const [p, q] = [points[i], points[(i + 1) % points.length]];
    const long = at[i + 1] - at[i] || 1;
    const k = (here - at[i]) / long;
    const [dx, dy] = [(q[0] - p[0]) / long, (q[1] - p[1]) / long];
    const half = wide(s) / 2;
    const [x, y] = [mix(p[0], q[0], k), mix(p[1], q[1], k)];
    sides[0].push(show(x + dy * half, y - dx * half));
    sides[1].unshift(show(x - dy * half, y + dx * half));
  }
  const turn = (s: number, is: boolean) => (is ? `A${(wide(s) / 2).toFixed(2)} ${(wide(s) / 2).toFixed(2)} 0 0 1 ` : "L");
  return `M${sides[0].join("L")}${turn(to, ends)}${sides[1].join("L")}${turn(from, starts)}${sides[0][0]}Z`;
}

/** One length of the line, with how wide and how strong it is. A `shape` is
 * its outline, to fill. */
export interface Piece {
  d: string;
  /** How much of the way it covers. */
  long: number;
  width: number;
  strength: number;
  shape: boolean;
}

/** `t` of the line, on this way. What isn't here has left, or is still to
 * come, by `door`; the middle of the line is `off` further on. Both are parts
 * of a turn. Every piece has its own place in the list, so one that hasn't
 * changed needn't be drawn again. No two lie over each other: their soft edges
 * would show there as a dark mark. */
export function chasing(way: Way, door: number, off: number, t: number, look: Look): Piece[] {
  const { fixed, thick, thin, fades } = look;
  const pieces: Piece[] = Array.from({ length: fixed + 2 + (fades ? THINNING : 0) }, (_, i) => ({
    d: "", long: 0, width: thick, strength: 1, shape: i === fixed || i === fixed + 1,
  }));
  if (t <= 0) return pieces;
  const all = whole(way);
  const half = (1 - OPEN) / 2;
  const from = (door + (off - half) * t) * all;
  const to = (door + (off + half) * t) * all;
  const thins = from + Math.min(look.tail < 1 ? look.tail * all : look.tail, (to - from) * 0.45);
  if (fades) {
    for (let i = 0; i < THINNING; i++) {
      const [a, b] = [i, i + 1].map(k => mix(from, thins, k / THINNING));
      const far = (i + 0.5) / THINNING;
      Object.assign(pieces[fixed + 2 + i], { d: part(way, a, b), long: b - a, width: mix(thin, thick, far), strength: soft(far) });
    }
  }
  const wide = (s: number) => mix(thin, thick, clamp((s - from) / (thins - from)));
  const shape = (i: number, a: number, b: number, starts: boolean, ends: boolean) => {
    if (b > a) Object.assign(pieces[fixed + i], { d: ribbon(way, a, b, [thins], wide, starts, ends), long: b - a });
  };
  const places = joints(way, fixed);
  const place = (n: number) => places[round(n, fixed)] + Math.floor(n / fixed) * all;
  let n = Math.floor((thins / all) * fixed) - 2;
  while (place(n) < thins) n++;
  const start = fades ? thins : from;
  if (place(n) >= to) {
    shape(0, start, to, !fades, true);
    return pieces;
  }
  shape(0, start, place(n), !fades, false);
  for (; place(n + 1) <= to; n++) {
    // Whole ones are the same each time round, to the last digit.
    const lap = Math.floor(n / fixed) * all;
    const [a, b] = [place(n), place(n + 1)];
    if (b > a) Object.assign(pieces[round(n, fixed)], { d: part(way, a - lap, b - lap), long: b - a });
  }
  shape(1, place(n), to, false, true);
  return pieces;
}

/** Where a line that goes round is. All there, it can be anywhere on its way.
 * As it leaves or comes it has a door, chosen as it starts to and kept, even
 * when it turns back halfway, so it never jumps. It takes the shorter way. */
export class Lap {
  /** The middle of the line, as a part of a turn. */
  middle = 0;
  #door: number | null = null;
  #off = 0;
  #was = 0;
  at(t: number, choose: () => number): { door: number; off: number } {
    if (t >= 1 || t <= 0) this.#door = null;
    else if (this.#door === null) {
      const door = (this.#door = choose());
      this.#off = this.#was >= 1 ? round(this.middle - door + 0.5, 1) - 0.5 : 0;
      this.middle = door + this.#off;
    }
    this.#was = t;
    return this.#door === null ? { door: this.middle, off: 0 } : { door: this.#door, off: this.#off };
  }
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
