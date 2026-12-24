/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// In a narrow window with a page, the conversation is a bar under the page.
// The reply box opens around the button at its end, which stays where it is.
// The layout is in shell.css, under "Narrow windows".

import { useEffect, useLayoutEffect, useState, type RefObject } from "react";
import { MOVE_MS } from "./line.ts";

/** The same width as in shell.css and shell.mjs. */
const NARROW = "(max-width: 899px)";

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
