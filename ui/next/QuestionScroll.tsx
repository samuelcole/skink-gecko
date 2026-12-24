/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { moreBelow } from "./pageAsk.ts";

/** What a question says, above its buttons. It can scroll, and so can a long
 * text or a list of steps in it (`data-scrolls`). Whenever some of it is still
 * below, a note says so. The note is outside all that scrolls, so nothing can
 * hide it. */
export function QuestionScroll({ children, role }: { children: ReactNode; role?: "alert" }) {
  const ref = useRef<HTMLDivElement | null>(null);
  // Null when all of it fits, "" at its end.
  const [more, setMore] = useState<string | null>(null);
  useLayoutEffect(() => {
    const box = ref.current!;
    const inner = box.querySelector<HTMLElement>("[data-scrolls]");
    const scrollers = inner ? [box, inner] : [box];
    const steps = Array.from(box.querySelectorAll("[data-scrolls] > li"));
    const look = () => {
      if (!box.clientHeight) return; // behind the bar of a narrow window
      if (!scrollers.some(part => part.scrollHeight > part.clientHeight + 1)) return setMore(null);
      const shownTo = Math.min(...scrollers.map(part => part.getBoundingClientRect().bottom));
      const count = moreBelow(steps.map(step => step.getBoundingClientRect().bottom), shownTo);
      const rest = scrollers.some(part => part.scrollTop + part.clientHeight < part.scrollHeight - 2);
      setMore(count ? `${count} more below` : rest ? "More below" : "");
    };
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
      <div ref={ref} className="skink-permission-scroll" role={role}>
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
