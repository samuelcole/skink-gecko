/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// In a narrow window with a page, the conversation is a bar under the page.
// The reply box opens around the button at its end, which stays where it is.
// The layout is in shell.css, under "Narrow windows".

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { pulledOut, resist } from "./edges.ts";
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
    const sized = new ResizeObserver(function changed() {
      clearTimeout(timer);
      // Under a hand, the page waits until it lets go.
      if (root.hasAttribute("dragging-edge")) {
        timer = setTimeout(changed, 50);
        return;
      }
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

/** How much of the page the open reply always leaves, and the reply's own
 * smallest height, below which it folds into the bar. */
const PAGE_LEFT = 200;
const REPLY_LEAST = 240;

/** The top edge of the open reply. Up past the limit, the page goes aside and
 * the reply has the window. Down, it folds into the bar. */
export function ReplyEdge({ section, aside, putAside, fold }: {
  section: RefObject<HTMLElement | null>;
  aside: boolean;
  putAside: (on: boolean) => void;
  fold: () => void;
}) {
  // What the person made of it. Null: as high as the answer needs.
  const [high, setHigh] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ pointer: number; start: number; size: number; now: number; by: number; moved: boolean; began: boolean } | null>(null);
  const [tall, setTall] = useState(window.innerHeight);
  const [announcement, announce] = useState("");
  const highRef = useRef(high);
  const returned = useRef(-Infinity);
  const most = Math.max(REPLY_LEAST, tall - PAGE_LEFT);
  const now = () => section.current?.offsetHeight ?? 0;
  const set = (next: number | null) => setHigh((highRef.current = next));
  function put(on: boolean) {
    if (document.documentElement.hasAttribute("page-aside") === on) return;
    putAside(on);
    announce(on ? "Page hidden" : "Page shown");
  }
  useEffect(() => {
    const resized = () => {
      setTall(window.innerHeight);
      setDrag(null);
    };
    window.addEventListener("resize", resized);
    return () => window.removeEventListener("resize", resized);
  }, []);
  useEffect(() => {
    if (!drag) return;
    const cancel = () => {
      setDrag(null);
      put(drag.began);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", cancel);
    };
  }, [!!drag]);
  const height = aside ? null : drag?.moved ? drag.now : high === null ? null : Math.min(high, most);
  useLayoutEffect(() => {
    const el = section.current;
    if (!el) return;
    el.toggleAttribute("data-sized", height !== null);
    if (height !== null) el.style.setProperty("--reply-high", `${height}px`);
    el.style.setProperty("--edge-pull", `${aside && drag?.moved ? resist(Math.max(0, drag.by)) * 0.6 : 0}px`);
    document.documentElement.toggleAttribute("dragging-edge", !!drag);
    return () => {
      el.removeAttribute("data-sized");
      el.style.removeProperty("--reply-high");
      el.style.removeProperty("--edge-pull");
      document.documentElement.removeAttribute("dragging-edge");
    };
  }, [height, drag, aside]);

  /** Where a hand that went down `by` has the edge. */
  const follow = (at: NonNullable<typeof drag>, by: number) => {
    if (at.began) return { aside: !pulledOut(by, aside), size: at.size };
    const hand = at.size - by;
    if (tall - hand < PAGE_LEFT / 2 + (aside ? 40 : 0)) return { aside: true, size: most };
    return { aside: false, size: hand > most ? most + resist(hand - most) * 0.8 : Math.max(0, hand) };
  };
  const shown = Math.round(height ?? now());
  return (
    <div className="skink-fold">
      <span role="status" className="skink-visually-hidden">{announcement}</span>
      <div
        role="separator"
        tabIndex={0}
        aria-orientation="horizontal"
        aria-label="Conversation height"
        aria-valuemin={0}
        aria-valuemax={tall}
        aria-valuenow={aside ? tall : shown}
        aria-valuetext={aside ? "page hidden" : `${shown} pixels${high === null ? ", automatic" : ""}`}
        onDoubleClick={() => {
          if (!aside && performance.now() - returned.current > 600) set(null);
        }}
        onKeyDown={event => {
          const step = event.key === "ArrowUp" ? 16 : event.key === "ArrowDown" ? -16 : 0;
          if (drag || (!step && event.key !== "Enter")) return;
          event.preventDefault();
          if (aside) {
            if (step <= 0) put(false);
            return;
          }
          if (event.key === "Enter") return set(null);
          const from = Math.min(highRef.current ?? now(), most);
          // At its limit one more press goes past it. A key held down stops there.
          if (step > 0 && from >= most) {
            if (!event.repeat) put(true);
          } else if (step < 0 && from <= REPLY_LEAST) {
            if (!event.repeat) fold();
          } else set(Math.max(Math.min(REPLY_LEAST, from), Math.min(most, from + step)));
        }}
        onPointerDown={event => {
          if (event.button !== 0 || drag) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          setDrag({ pointer: event.pointerId, start: event.clientY, size: now(), now: now(), by: 0, moved: false, began: aside });
        }}
        onPointerMove={event => {
          if (drag?.pointer !== event.pointerId) return;
          const by = event.clientY - drag.start;
          if (!drag.moved && Math.abs(by) < 3) return;
          const next = follow(drag, by);
          put(next.aside);
          setDrag({ ...drag, moved: true, by, now: next.size });
        }}
        onLostPointerCapture={() => setDrag(null)}
        onPointerUp={event => {
          if (drag?.pointer !== event.pointerId) return;
          setDrag(null);
          if (!drag.moved) {
            if (!aside) return;
            returned.current = performance.now();
            put(false);
            return;
          }
          const by = event.clientY - drag.start;
          const next = follow(drag, by);
          put(next.aside);
          // The height from before stays the one to come back to.
          if (next.aside || drag.began) return;
          if (by > 40 && next.size < REPLY_LEAST * 0.75) fold();
          else set(Math.min(most, Math.max(Math.min(REPLY_LEAST, drag.size), next.size)));
        }}
      />
    </div>
  );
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
