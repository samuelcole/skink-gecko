/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Puts Skink's one line on screen (line.ts has the drawing): the spiral in the
// reply's button, and the line around the page. Both read one number, so what
// leaves one is always what's in the other.

import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { around, eased, HAND_MS, looseAt, MARK, matting, meeting, ROUND_MS, unwound, type Box } from "./line.ts";

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Where the line is: 0 in the button, 1 around the page. */
export class LinePlace {
  at: number;
  #draws = new Set<() => void>();
  constructor(at: number) {
    this.at = at;
  }
  move(at: number): void {
    this.at = at;
    for (const draw of this.#draws) draw();
  }
  onMove(draw: () => void): () => void {
    this.#draws.add(draw);
    return () => this.#draws.delete(draw);
  }
}

export function usePlace(onPage: boolean): LinePlace {
  const ref = useRef<LinePlace | null>(null);
  const place = (ref.current ??= new LinePlace(onPage ? 1 : 0));
  useEffect(() => {
    const from = place.at;
    const to = onPage ? 1 : 0;
    if (from === to) return;
    if (reduced()) return place.move(to);
    let began: number | undefined;
    let frame = requestAnimationFrame(function next(now) {
      began ??= now;
      const part = eased((now - began) / HAND_MS);
      place.move(from + (to - from) * part);
      if (part < 1) frame = requestAnimationFrame(next);
    });
    return () => cancelAnimationFrame(frame);
  }, [onPage, place]);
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

/** The spiral. While Skink is busy beside it, its inner end lets go and winds
 * back in. It always finishes its round, so it rests where it began. */
export function Spiral({ place, winding, narrow }: { place: LinePlace; winding: boolean; narrow: boolean }) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const beganRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    const svg = svgRef.current!;
    const path = svg.firstElementChild!;
    let loose = 0;
    const draw = () => {
      let aim = 0;
      const page = panes();
      if (place.at > 0 && page) {
        const from = middle(boxOf(svg));
        const to = meeting(boxOf(page), from, narrow);
        aim = Math.atan2(to[1] - from[1], to[0] - from[0]);
      }
      const { d, turn } = unwound(place.at, aim, loose);
      path.setAttribute("d", d);
      path.setAttribute("transform", `rotate(${place.at > 0 ? turn.toFixed(2) : 0} ${MARK / 2} ${MARK / 2})`);
      // The square for Stop is there as the last of the line leaves.
      svg.closest<HTMLElement>(".skink-work")!.style.setProperty("--gone", String(Math.max(0, (place.at - 0.7) / 0.3)));
    };
    draw();
    const stop = place.onMove(draw);
    let frame = 0;
    if (reduced()) beganRef.current = null;
    else if (winding || beganRef.current !== null) {
      const already = beganRef.current === null ? 0 : performance.now() - beganRef.current;
      const last = (Math.floor(already / ROUND_MS) + 1) * ROUND_MS;
      frame = requestAnimationFrame(function next(now) {
        beganRef.current ??= now;
        const ms = now - beganRef.current;
        if (!winding && ms >= last) beganRef.current = null;
        loose = beganRef.current === null ? 0 : looseAt(ms);
        draw();
        if (beganRef.current !== null) frame = requestAnimationFrame(next);
      });
    }
    return () => {
      stop();
      cancelAnimationFrame(frame);
    };
  }, [place, winding, narrow]);
  return (
    <svg ref={svgRef} className="skink-line" viewBox={`0 0 ${MARK} ${MARK}`} aria-hidden="true">
      <path />
    </svg>
  );
}

/** The line around the page. It's outside the conversation, which in a narrow
 * window opens over the page and so over this too. */
export function PageLine({ place, narrow }: { place: LinePlace; narrow: boolean }) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  useLayoutEffect(() => {
    const svg = svgRef.current;
    const page = panes();
    if (!svg || !page) return;
    const [mat, line] = svg.children;
    const draw = () => {
      const spiral = document.querySelector(".skink-work .skink-line");
      const box = boxOf(page);
      const on = place.at > 0 && spiral !== null && box.right > box.left;
      svg.toggleAttribute("data-on", on);
      if (!on) return;
      mat.setAttribute("d", narrow ? matting(place.at, box) : "");
      line.setAttribute("d", around(place.at, box, middle(boxOf(spiral)), narrow));
    };
    draw();
    const stop = place.onMove(draw);
    const sized = new ResizeObserver(draw);
    sized.observe(page);
    return () => {
      stop();
      sized.disconnect();
    };
  }, [place, narrow]);
  const at = body();
  return at && createPortal(
    <svg ref={svgRef} className="skink-page-line" data-testid="page-line" aria-hidden="true">
      <path className="skink-page-mat" fillRule="evenodd" />
      <path />
    </svg>,
    at,
  );
}
