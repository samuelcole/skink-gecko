/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { moreBelow } from "./pageAsk.ts";

/** A long text or list keeps this much of itself on show, about three lines. */
const LEAST = 66;

/** What a question says, above its buttons. It can scroll, and so can a long
 * text or a list of steps in it (`data-scrolls`). Whenever some of it is still
 * below, a note says so. The note is outside all that scrolls, so scrolling
 * and small windows don't hide it. */
export function QuestionScroll({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  // Null when all of it fits, "" at its end.
  const [more, setMore] = useState<string | null>(null);
  // The keyboard needs a stop here to scroll it. Once there it stays, so a
  // larger window doesn't take the keyboard's place away.
  const [scrolls, setScrolls] = useState(false);
  useLayoutEffect(() => {
    const box = ref.current!;
    const inner = box.querySelector<HTMLElement>("[data-scrolls]");
    const scrollers = inner ? [box, inner] : [box];
    const steps = Array.from(box.querySelectorAll("[data-scrolls] > li"));
    const wordsIn = (part: HTMLElement) => {
      const words = document.createRange();
      words.selectNodeContents(part);
      return words.getBoundingClientRect();
    };
    const over = (part: HTMLElement) => part.scrollHeight > part.clientHeight + 1;
    const look = () => {
      if (!box.getClientRects().length) return; // behind the bar of a narrow window
      if (inner) {
        // A short one is only as tall as its words.
        inner.style.minHeight = `${Math.min(LEAST, Math.ceil(wordsIn(inner).height))}px`;
      }
      if (over(box)) setScrolls(true);
      if (!scrollers.some(over)) return setMore(null);
      const shownTo = Math.min(...scrollers.map(part => part.getBoundingClientRect().bottom));
      const count = moreBelow(steps.map(step => step.getBoundingClientRect().bottom), shownTo);
      // Where the words end: the room under the last line's letters isn't more.
      const rest = scrollers.some(part => wordsIn(part).bottom > part.getBoundingClientRect().bottom + 1);
      setMore(count ? `${count} more below` : rest ? "More below" : "");
    };
    look(); // the note is there from the first moment
    const sized = new ResizeObserver(look);
    // Larger text makes what's inside taller without changing the boxes.
    for (const part of new Set([box, ...box.querySelectorAll("*")])) sized.observe(part);
    for (const part of scrollers) part.addEventListener("scroll", look, { passive: true });
    return () => {
      sized.disconnect();
      for (const part of scrollers) part.removeEventListener("scroll", look);
    };
  }, []);
  return (
    <>
      <div ref={ref} className="skink-permission-scroll" {...(scrolls && { tabIndex: 0, role: "group", "aria-label": "All of the question" })}>
        {children}
      </div>
      {/* It keeps its line at the end, so the buttons don't move. */}
      {more !== null && (
        <p className="skink-ask-more" data-testid="page-question-more" data-none={!more || undefined}>
          {more || "\u00a0"}
        </p>
      )}
    </>
  );
}
