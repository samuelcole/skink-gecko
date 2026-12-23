/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// In a narrow window with a page, the conversation is a bar under the page.
// Its spiral unfurls into the outline of the reply box, and winds back when
// Skink is put away. The layout is in shell.css, under "Narrow windows".

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { eased, looseAt, MOVE_MS, outline, ROUND_MS } from "./line.ts";

/** The same width as in shell.css and shell.mjs. */
const NARROW = "(max-width: 899px)";

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => matchMedia(NARROW).matches);
  useEffect(() => {
    const query = matchMedia(NARROW);
    const changed = () => setNarrow(query.matches);
    changed();
    query.addEventListener("change", changed);
    return () => query.removeEventListener("change", changed);
  }, []);
  return narrow;
}

/** The line, drawn over its parent: `up` is the box, otherwise the spiral. */
export function Outline({ up, working }: { up: boolean; working: boolean }) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const atRef = useRef(up ? 1 : 0);
  const looseRef = useRef(0);
  const beganRef = useRef<number | null>(null);
  useEffect(() => {
    const box = svgRef.current?.parentElement;
    const path = svgRef.current?.firstElementChild;
    if (!box || !path) return;
    const draw = () => path.setAttribute("d", outline(atRef.current, box.clientWidth, box.clientHeight, looseRef.current));
    const to = up ? 1 : 0;
    const from = atRef.current;
    const still = reduced();
    if (still) atRef.current = to;
    if (up || still) {
      beganRef.current = null;
      looseRef.current = 0;
    }
    draw();
    const sized = new ResizeObserver(draw);
    sized.observe(box);
    let start: number | undefined;
    let round = 0;
    let frame = 0;
    const next = (now: number) => {
      start ??= now;
      atRef.current = from + (to - from) * eased((now - start) / MOVE_MS);
      const there = now - start >= MOVE_MS;
      // It always finishes its round, so it comes to rest where it began.
      if (there && !up && (working || beganRef.current !== null)) {
        beganRef.current ??= now;
        const turned = Math.floor((now - beganRef.current) / ROUND_MS);
        if (!working && turned > round) beganRef.current = null;
        round = turned;
        looseRef.current = beganRef.current === null ? 0 : looseAt(now - beganRef.current);
      }
      draw();
      if (!there || beganRef.current !== null) frame = requestAnimationFrame(next);
    };
    if (!still && (from !== to || (!up && (working || beganRef.current !== null)))) {
      if (beganRef.current !== null) round = Math.floor((performance.now() - beganRef.current) / ROUND_MS);
      frame = requestAnimationFrame(next);
    }
    return () => {
      sized.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [up, working]);
  return (
    <svg ref={svgRef} className="skink-outline" aria-hidden="true">
      <path />
    </svg>
  );
}

/** Where the page ends: at the bar, or at the open panel once it has finished
 * moving, so the page is laid out again only once. */
export function usePageEnd(ref: RefObject<HTMLElement | null>, bar: boolean, up: boolean): void {
  useLayoutEffect(() => {
    const el = ref.current;
    const root = document.documentElement;
    if (!bar || !el) return;
    const set = (height: number) => root.style.setProperty("--page-end", `${height}px`);
    if (!up) {
      root.style.removeProperty("--page-end"); // shell.css has the bar's own height
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let end = 0;
    const sized = new ResizeObserver(() => {
      clearTimeout(timer);
      const height = el.offsetHeight;
      // Getting shorter, the page fills the room at once: nothing shows through.
      if (height < end) set((end = height));
      else timer = setTimeout(() => set((end = el.offsetHeight)), MOVE_MS);
    });
    sized.observe(el);
    return () => {
      clearTimeout(timer);
      sized.disconnect();
      root.style.removeProperty("--page-end");
    };
  }, [bar, up]);
}

/** A press on the page puts Skink away and does nothing else. Scrolling and
 * the pointer's movement still reach the page. */
export function usePagePress(on: boolean, away: () => void): void {
  useEffect(() => {
    if (!on) return;
    const pressed = (event: MouseEvent) => {
      if (event.button !== 0 || !(event.target as Element | null)?.closest?.("#panes")) return;
      event.preventDefault();
      event.stopPropagation();
      away();
    };
    window.addEventListener("mousedown", pressed, true);
    return () => window.removeEventListener("mousedown", pressed, true);
  }, [on, away]);
}
