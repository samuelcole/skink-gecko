/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The one button at the end of the reply, and Skink's place in it. It sends
// what you wrote, stops Skink, gives Skink the page back, or has it look at the
// page. Its right end and
// the spiral never move; it opens to the left when there's a word (shell.css).

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Spiral, type LinePlace } from "./SkinkLine.tsx";

/** A press this soon after a change was meant for the button before it. */
export const PRESS_GUARD_MS = 500;

export function WorkButton({
  state,
  onPage,
  place,
  narrow,
  sendable,
  asking,
  testId,
  onStop,
  onHandBack,
  onLook,
  onGone,
}: {
  /** "waiting": started, but Skink isn't on it (it's queued, or it asked
   * something), so nothing moves. */
  state: "idle" | "waiting" | "working";
  /** Skink has the page. */
  onPage: boolean;
  /** Where Skink's line is. */
  place: LinePlace;
  narrow: boolean;
  /** There are words to send. While Skink works, they're answered next. */
  sendable: boolean;
  /** Skink waits for your answer. The question has its own buttons, so there's
   * nothing here to stop. */
  asking: boolean;
  testId: string;
  onStop: () => void;
  /** With nothing to send, and something Skink left when you took the page. */
  onHandBack?: () => void;
  /** With nothing to send or hand back, and a page open. */
  onLook?: () => void;
  /** It can't be pressed any more while it has the keyboard, which needs
   * another place. */
  onGone: () => void;
}) {
  const busy = state !== "idle";
  const now = sendable ? "send" : busy ? (asking ? "rest" : "stop") : onHandBack ? "back" : onLook ? "look" : "rest";
  // It doesn't change under a finger. Let go, and it's what it is by then.
  const [held, setHeld] = useState<typeof now | null>(null);
  const does = held ?? now;
  const thinks = state === "working" && !onPage;
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const changedRef = useRef(-Infinity);
  const wasRef = useRef(now);
  const pressedRef = useRef(now);
  if (wasRef.current !== now) {
    if (wasRef.current === "stop" || now === "stop") changedRef.current = performance.now();
    wasRef.current = now;
  }
  // Listening all along: a quick press can be over before it's drawn.
  useEffect(() => {
    const letGo = () => setHeld(null);
    const ends = ["pointerup", "pointercancel", "blur"];
    for (const end of ends) window.addEventListener(end, letGo, true);
    return () => {
      for (const end of ends) window.removeEventListener(end, letGo, true);
    };
  }, []);
  useLayoutEffect(() => {
    if (does === "rest" && document.activeElement === buttonRef.current) onGone();
  }, [does]);
  return (
    <>
    <button
      ref={buttonRef}
      type={does === "send" || does === "rest" ? "submit" : "button"}
      data-testid={{ stop: "item-stop", send: testId, back: "hand-back", look: "look", rest: testId }[does]}
      className="skink-work"
      data-does={does}
      data-thinks={thinks || undefined}
      data-asking={asking || undefined}
      disabled={does === "rest"}
      aria-label={{ stop: "Stop", send: "Send", back: "Hand back the page", look: "Look at this page", rest: "Send" }[does]}
      title={does === "back" ? "Hand back the page" : does === "look" ? "Look at this page" : does === "send" && busy ? "Skink answers this next. Escape stops Skink." : undefined}
      onPointerDown={() => {
        pressedRef.current = now;
        setHeld(now);
      }}
      onClick={event => {
        // Pressed as one thing and let go as another: neither was meant. A key
        // or a screen reader has no press before its click (detail is 0).
        const other = event.detail > 0 && pressedRef.current !== now;
        if (other || performance.now() - changedRef.current < PRESS_GUARD_MS) event.preventDefault();
        else if (does === "stop") onStop();
        else if (does === "back") onHandBack?.();
        else if (does === "look") onLook?.();
      }}
    >
      <span className="skink-work-words" aria-hidden="true">
        <span data-on={does === "send" || undefined}>Send</span>
        <span data-on={does === "stop" || undefined}>Stop</span>
      </span>
      <span className="skink-work-mark">
        <Spiral place={place} runs={thinks} narrow={narrow} />
      </span>
    </button>
    <svg className="skink-work-round" aria-hidden="true" />
    </>
  );
}
