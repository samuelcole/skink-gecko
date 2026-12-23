/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Send, which becomes Working, then Stop, while Skink works. One button of
// one size in one place, so nothing beside it moves; only its color, word
// and line change, on the window's one timing (shell.css).

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { growing, leaving, mark, MARK, MOVE_MS, NOTHING, WHOLE, type Part } from "./line.ts";

/** How long it says "Working" before it says what a press does. */
export const STOP_WORD_MS = 2000;
/** A press this soon after a change was meant for the button before it. */
export const PRESS_GUARD_MS = 500;

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Out of a point while Skink works, and back into it afterwards. */
function Line({ working }: { working: boolean }) {
  const pathRef = useRef<SVGPathElement | null>(null);
  const partRef = useRef<Part>(NOTHING);
  useEffect(() => {
    const path = pathRef.current;
    if (!path) return;
    const draw = (part: Part) => {
      partRef.current = part;
      path.setAttribute("d", mark(part));
    };
    if (reduced()) {
      draw(working ? WHOLE : NOTHING);
      return;
    }
    const start = partRef.current;
    if (!working && start.to === 0) return;
    let began: number | undefined;
    let frame = requestAnimationFrame(function next(now) {
      began ??= now;
      const ms = now - began;
      draw(working ? growing(ms, start) : leaving(ms, start));
      if (working || ms < MOVE_MS) frame = requestAnimationFrame(next);
    });
    return () => cancelAnimationFrame(frame);
  }, [working]);
  return (
    <svg className="skink-line" viewBox={`0 0 ${MARK} ${MARK}`} aria-hidden="true">
      <path ref={pathRef} />
    </svg>
  );
}

export function WorkButton({
  action,
  state,
  sendable,
  testId,
  stopLabel,
  onStop,
  onGone,
}: {
  action: string;
  /** "waiting": started, but Skink isn't on it (it's queued, or it asked
   * something), so there's something to stop and nothing moves. */
  state: "idle" | "waiting" | "working";
  /** Whether there's something to send. Its place is held either way. */
  sendable: boolean;
  testId: string;
  stopLabel: string;
  onStop: () => void;
  /** It's going while it has the keyboard, which needs another place. */
  onGone: () => void;
}) {
  const busy = state !== "idle";
  const working = state === "working";
  const shown = busy || sendable;
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const [saysStop, setSaysStop] = useState(false);
  const changedRef = useRef(-Infinity);
  const wasRef = useRef(busy);
  if (wasRef.current !== busy) {
    wasRef.current = busy;
    changedRef.current = performance.now();
  }
  useEffect(() => {
    if (!working) return;
    const timer = setTimeout(() => setSaysStop(true), STOP_WORD_MS);
    return () => {
      clearTimeout(timer);
      setSaysStop(false);
    };
  }, [working]);
  useLayoutEffect(() => {
    if (!shown && document.activeElement === buttonRef.current) onGone();
  }, [shown]);
  const word = !busy ? action : working && !saysStop ? "Working" : "Stop";
  return (
    <button
      ref={buttonRef}
      type={busy ? "button" : "submit"}
      data-testid={busy ? "item-stop" : testId}
      className="skink-work"
      data-working={busy || undefined}
      data-line={working || undefined}
      data-shown={shown || undefined}
      disabled={!shown}
      aria-label={busy ? stopLabel : action}
      onClick={event => {
        if (performance.now() - changedRef.current < PRESS_GUARD_MS) event.preventDefault();
        else if (busy) onStop();
      }}
    >
      <Line working={working} />
      <span className="skink-work-words" aria-hidden="true">
        {[action, "Working", "Stop"].map(each => (
          <span key={each} data-on={each === word || undefined}>
            {each}
          </span>
        ))}
      </span>
    </button>
  );
}
