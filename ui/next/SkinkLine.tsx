/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Puts Skink's one line on screen (line.ts has the drawing): the spiral in the
// reply's button, the line round that button and the line around the page. All
// three read the same two numbers, so what leaves one is always at another.

import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { BUTTON_LOOK, chasing, eased, HAND_MS, Lap, MARK, matting, meeting, nearest, PAGE_LOOK, soft, unwound, wayAround, wayRound, type Box, type Look, type Piece, type Way } from "./line.ts";

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Where the line is. */
export class LinePlace {
  /** 0 at the button, 1 around the page. */
  at: number;
  /** At the button: 0 a spiral in it, 1 round it. */
  out: number;
  #draws = new Set<() => void>();
  constructor(at: number, out: number) {
    this.at = at;
    this.out = out;
  }
  move(to: { at?: number; out?: number }): void {
    this.at = to.at ?? this.at;
    this.out = to.out ?? this.out;
    for (const draw of this.#draws) draw();
  }
  onMove(draw: () => void): () => void {
    this.#draws.add(draw);
    return () => this.#draws.delete(draw);
  }
}

/** One of the two numbers, on its way to 0 or 1 from wherever it is. */
function useMove(place: LinePlace, name: "at" | "out", to: number): void {
  useEffect(() => {
    const from = place[name];
    if (from === to) return;
    // Around the page, nothing at the button is there to be seen changing.
    if (reduced() || (name === "out" && place.at === 1)) return place.move({ [name]: to });
    let began: number | undefined;
    let frame = requestAnimationFrame(function next(now) {
      began ??= now;
      const part = eased((now - began) / HAND_MS);
      place.move({ [name]: from + (to - from) * part });
      if (part < 1) frame = requestAnimationFrame(next);
    });
    return () => cancelAnimationFrame(frame);
  }, [name, to, place]);
}

export function usePlace(onPage: boolean, working: boolean): LinePlace {
  const ref = useRef<LinePlace | null>(null);
  const place = (ref.current ??= new LinePlace(Number(onPage), Number(working)));
  useMove(place, "out", Number(working)); // first: it looks at the other
  useMove(place, "at", Number(onPage));
  return place;
}

const panes = () => document.getElementById("panes");
const body = () => document.getElementById("shell-body");
/** Everything is measured from the box the line is drawn in. */
function boxOf(el: Element): Box {
  const from = body()!.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  return { left: r.left - from.left, top: r.top - from.top, right: r.right - from.left, bottom: r.bottom - from.top };
}
const middle = ({ left, top, right, bottom }: Box): [number, number] => [(left + right) / 2, (top + bottom) / 2];

/** The line gets up to speed, and slows to a rest, in this long. */
const SPEED_MS = 900;
const SVG = "http://www.w3.org/2000/svg";

/** Draws the line going round something, and keeps it going. */
class Chase {
  #group: Element;
  #look: Look;
  #amount: () => number;
  #way: { way: Way; door: () => number; rest: number } | null = null;
  #lap = new Lap();
  #drawn: Piece[] = [];
  #runs = false;
  #speed = 0;
  #frame = 0;
  #before: number | undefined;

  constructor(group: Element, look: Look, amount: () => number) {
    this.#group = group;
    this.#look = look;
    this.#amount = amount;
    document.addEventListener("visibilitychange", this.#go);
  }

  /** What it goes round, where it comes from and leaves by, and where it's
   * open when nothing may move. */
  around(way: Way | null, door: () => number = () => 0, rest = 0): void {
    this.#way = way && { way, door, rest };
    this.draw();
  }

  run(runs: boolean): void {
    this.#runs = runs;
    this.#go();
  }

  end(): void {
    this.#runs = false;
    cancelAnimationFrame(this.#frame);
    document.removeEventListener("visibilitychange", this.#go);
  }

  draw(): void {
    const t = this.#way ? this.#amount() : 0;
    const { door, off } = this.#lap.at(t, () => this.#way!.door());
    if (!this.#way || t <= 0) {
      if (this.#drawn.length) this.#group.replaceChildren();
      this.#drawn = [];
      return;
    }
    const still = reduced();
    const pieces = chasing(this.#way.way, still ? this.#way.rest + 0.5 : door, still ? 0 : off, t, this.#look);
    pieces.forEach((piece, i) => {
      const was = this.#drawn[i];
      const path = this.#group.children[i] ?? this.#group.appendChild(document.createElementNS(SVG, "path"));
      if (was?.d !== piece.d) path.setAttribute("d", piece.d);
      if (was) return;
      // How wide and strong a piece is never changes, only where it is.
      if (piece.shape) path.setAttribute("class", "skink-line-end");
      else path.setAttribute("stroke-width", piece.width.toFixed(2));
      if (piece.strength < 1) path.setAttribute("opacity", piece.strength.toFixed(3));
    });
    this.#drawn = pieces;
  }

  // Nothing is drawn for a window nobody can see.
  #go = () => {
    cancelAnimationFrame(this.#frame);
    this.#before = undefined;
    if (!document.hidden && !reduced() && (this.#runs || this.#speed > 0)) this.#frame = requestAnimationFrame(this.#next);
  };

  #next = (now: number) => {
    if (reduced()) return this.draw();
    // Never a leap: after a while out of sight it goes on from where it was.
    const passed = Math.min(100, now - (this.#before ?? now));
    this.#before = now;
    const here = this.#amount() >= 1;
    this.#speed = here ? Math.min(1, Math.max(0, this.#speed + ((this.#runs ? 1 : -1) * passed) / SPEED_MS)) : 0;
    if (here) {
      this.#lap.middle += (soft(this.#speed) * passed) / this.#look.lap;
      this.draw();
    }
    if (this.#runs || this.#speed > 0) this.#frame = requestAnimationFrame(this.#next);
  };
}

/** The spiral in the button, and the line round it while Skink thinks. */
export function Spiral({ place, runs, narrow }: {
  place: LinePlace;
  /** Whether the line round the button is going. */
  runs: boolean;
  narrow: boolean;
}) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const chaseRef = useRef<Chase | null>(null);
  useLayoutEffect(() => {
    const svg = svgRef.current!;
    const path = svg.firstElementChild!;
    const button = svg.closest<HTMLElement>(".skink-work")!;
    // Outside the button, which cuts off what's past its edge. Not a ref: the
    // button is mounted first, so there wouldn't be one yet.
    const round = button.parentElement!.querySelector(".skink-work-round")!;
    const chase = (chaseRef.current = new Chase(round, BUTTON_LOOK, () => place.out * (1 - place.at)));
    const draw = () => {
      const gone = Math.max(place.out, place.at);
      let aim = Math.PI;
      const page = panes();
      if (place.out === 0 && place.at > 0 && page) {
        const from = middle(boxOf(svg));
        const to = meeting(boxOf(page), from, narrow);
        aim = Math.atan2(to[1] - from[1], to[0] - from[0]);
      }
      const { d, turn } = unwound(gone, aim);
      path.setAttribute("d", d);
      path.setAttribute("transform", `rotate(${gone > 0 ? turn.toFixed(2) : 0} ${MARK / 2} ${MARK / 2})`);
      // The square for Stop is there as the last of the line leaves.
      button.style.setProperty("--gone", String(Math.max(0, (gone - 0.7) / 0.3)));
      chase.draw();
    };
    const measure = () => {
      const [w, h, m] = [button.offsetWidth, button.offsetHeight, 3.5];
      if (!w || !h) return chase.around(null);
      const corner = parseFloat(getComputedStyle(button).borderTopLeftRadius) || 0;
      const box = { left: button.offsetLeft - m, top: button.offsetTop - m, right: button.offsetLeft + w + m, bottom: button.offsetTop + h + m };
      const way = wayRound(box, corner + m);
      const [x, y] = middle(box);
      // From the spiral, at its right, and to the page by the side nearest it.
      const [spiral, page, top] = [nearest(way, [box.right, y]), nearest(way, narrow ? [x, box.top] : [box.left, y]), nearest(way, [x, box.top])];
      chase.around(way, () => (place.at > 0 ? page : spiral), top);
    };
    measure();
    draw();
    const stop = place.onMove(draw);
    // It opens for its word, and moves when the row it's in changes size. The
    // row is there from the start, also while the conversation is hidden.
    const sized = new ResizeObserver(measure);
    sized.observe(button);
    sized.observe(button.parentElement!);
    return () => {
      stop();
      sized.disconnect();
      chase.end();
    };
  }, [place, narrow]);
  useEffect(() => chaseRef.current?.run(runs), [place, runs, narrow]);
  return (
    <svg ref={svgRef} className="skink-line" viewBox={`0 0 ${MARK} ${MARK}`} aria-hidden="true">
      <path />
    </svg>
  );
}

/** The line around the page. While Skink works there it goes round after its
 * own tail; while it waits for you it rests where it is. It's outside the
 * conversation, which in a narrow window opens over the page and so over this
 * too. */
export function PageLine({ place, narrow, runs }: { place: LinePlace; narrow: boolean; runs: boolean }) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const chaseRef = useRef<Chase | null>(null);
  useLayoutEffect(() => {
    const svg = svgRef.current;
    const page = panes();
    if (!svg || !page) return;
    const [mat, line] = svg.children;
    const chase = (chaseRef.current = new Chase(line, PAGE_LOOK, () => place.at));
    let box: Box | null = null;
    const draw = () => {
      svg.toggleAttribute("data-on", place.at > 0 && box !== null);
      mat.setAttribute("d", narrow && box ? matting(place.at, box) : "");
      chase.draw();
    };
    // Only when the page's place can have changed, not each time it's drawn.
    const measure = () => {
      const now = boxOf(page);
      box = now.right > now.left ? now : null;
      if (!box) chase.around(null);
      else {
        const at = box;
        const way = wayAround(at, narrow);
        // The button moves too: the box beside the page grows.
        const door = () => {
          const spiral = document.querySelector(".skink-work .skink-line");
          return nearest(way, spiral ? meeting(at, middle(boxOf(spiral)), narrow) : [at.right, at.bottom]);
        };
        chase.around(way, door, nearest(way, [(at.left + at.right) / 2, at.top]));
      }
      draw();
    };
    measure();
    const stop = place.onMove(draw);
    const sized = new ResizeObserver(measure);
    sized.observe(page);
    return () => {
      stop();
      sized.disconnect();
      chase.end();
    };
  }, [place, narrow]);
  useEffect(() => chaseRef.current?.run(runs), [place, runs, narrow]);
  const at = body();
  return at && createPortal(
    <svg ref={svgRef} className="skink-page-line" data-testid="page-line" aria-hidden="true">
      <path className="skink-page-mat" fillRule="evenodd" />
      <g />
    </svg>,
    at,
  );
}
