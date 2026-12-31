/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// In a narrow window with a page, the conversation is a bar under the page.
// The reply box opens around the button at its end, which stays where it is.
// The layout is in shell.css, under "Narrow windows".

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { PutAside } from "./PageEdges.tsx";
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

/** How much of the page a pull on the open reply leaves (less in a very short
 * window), and the reply's own
 * smallest height, below which it folds into the bar. */
const PAGE_LEFT = 200;
const REPLY_LEAST = 240;

/** The top edge of the open reply. Up past the limit, the page goes aside and
 * the reply has the window. Down, it folds into the bar. */
export function ReplyEdge({ section, about, aside, putAside, fold }: {
  section: RefObject<HTMLElement | null>;
  /** The task, and whether it asks something: a change calls a drag off. */
  about: string;
  aside: boolean;
  putAside: PutAside;
  fold: () => void;
}) {
  // What the person made of it. Null: as high as the answer needs.
  const [high, setHigh] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ pointer: number; start: number; size: number; now: number; by: number; moved: boolean; began: boolean; put: PutAside } | null>(null);
  const [tall, setTall] = useState(window.innerHeight);
  const [announcement, announce] = useState("");
  const highRef = useRef(high);
  const live = useRef(drag); // the drag as events see it, between renders
  const returned = useRef(-Infinity);
  const most = Math.max(REPLY_LEAST, tall - PAGE_LEFT);
  const now = () => section.current?.offsetHeight ?? 0;
  const set = (next: number | null) => setHigh((highRef.current = next));
  function put(on: boolean, was = aside, by = putAside) {
    if (by(on) && on !== was) announce(on ? "Page hidden" : "Page shown");
  }
  function hold(next: typeof drag) {
    live.current = next;
    setDrag(next);
  }
  /** Everything goes back to how it was when the drag began. */
  function cancel() {
    const now = live.current;
    if (!now) return;
    hold(null);
    now.put(now.began);
  }
  useLayoutEffect(cancel, [about]);
  useEffect(() => () => cancel(), []);
  useEffect(() => {
    const resized = () => {
      setTall(window.innerHeight);
      cancel();
    };
    window.addEventListener("resize", resized);
    return () => window.removeEventListener("resize", resized);
  }, []);
  useEffect(() => {
    if (!drag) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    // Another finger's is nothing to do with it.
    const ended = (event: Event) => {
      if ((event as PointerEvent).pointerId === live.current?.pointer) cancel();
    };
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancel);
    // A button pressed from the keyboard: the drag is over before it acts.
    window.addEventListener("click", cancel, true);
    // Let go where the edge no longer is. On the edge itself, it's over by now.
    for (const end of ["pointerup", "pointercancel"]) window.addEventListener(end, ended);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("click", cancel, true);
      for (const end of ["pointerup", "pointercancel"]) window.removeEventListener(end, ended);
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
          hold({ pointer: event.pointerId, start: event.clientY, size: now(), now: now(), by: 0, moved: false, began: aside, put: putAside });
        }}
        onPointerMove={event => {
          const drag = live.current;
          if (drag?.pointer !== event.pointerId) return;
          const by = event.clientY - drag.start;
          if (!drag.moved && Math.abs(by) < 3) return;
          const next = follow(drag, by);
          drag.put(next.aside, true);
          hold({ ...drag, moved: true, by, now: next.size });
        }}
        onLostPointerCapture={event => { if (event.pointerId === live.current?.pointer) cancel(); }}
        onPointerUp={event => {
          const drag = live.current;
          if (drag?.pointer !== event.pointerId) return;
          hold(null);
          if (!drag.moved) {
            if (!aside) {
              // Where only a finger can take it, a tap is a press on the page.
              if (event.clientY < (section.current?.getBoundingClientRect().top ?? 0) - 12) fold();
              return;
            }
            returned.current = performance.now();
            put(false);
            return;
          }
          const by = event.clientY - drag.start;
          const next = follow(drag, by);
          put(next.aside, drag.began, drag.put);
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
