/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The one button at the end of the reply, and Skink's place in it. It sends
// what you wrote, stops Skink, or gives Skink the page back. Its right end and
// the spiral never move; it opens to the left when there's a word (shell.css).

import { useLayoutEffect, useRef } from "react";
import { Spiral, type LinePlace } from "./SkinkLine.tsx";

/** A press this soon after a change was meant for the button before it. */
export const PRESS_GUARD_MS = 500;

export function WorkButton({
  state,
  place,
  narrow,
  sendable,
  testId,
  onStop,
  onHandBack,
  onGone,
}: {
  /** "waiting": started, but Skink isn't on it (it's queued, or it asked
   * something), so there's something to stop and nothing moves. */
  state: "idle" | "waiting" | "working";
  /** Whether Skink's line is here or around the page. */
  place: LinePlace;
  narrow: boolean;
  sendable: boolean;
  testId: string;
  onStop: () => void;
  /** With nothing to send, and something Skink left when you took the page. */
  onHandBack?: () => void;
  /** It can't be pressed any more while it has the keyboard, which needs
   * another place. */
  onGone: () => void;
}) {
  const busy = state !== "idle";
  const does = busy ? "stop" : sendable ? "send" : onHandBack ? "back" : "rest";
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const changedRef = useRef(-Infinity);
  const wasRef = useRef(busy);
  if (wasRef.current !== busy) {
    wasRef.current = busy;
    changedRef.current = performance.now();
  }
  useLayoutEffect(() => {
    if (does === "rest" && document.activeElement === buttonRef.current) onGone();
  }, [does]);
  return (
    <button
      ref={buttonRef}
      type={does === "send" || does === "rest" ? "submit" : "button"}
      data-testid={{ stop: "item-stop", send: testId, back: "hand-back", rest: testId }[does]}
      className="skink-work"
      data-does={does}
      disabled={does === "rest"}
      aria-label={{ stop: "Stop", send: "Send", back: "Hand back the page", rest: "Send" }[does]}
      title={does === "back" ? "Hand back the page" : undefined}
      onClick={event => {
        if (performance.now() - changedRef.current < PRESS_GUARD_MS) event.preventDefault();
        else if (does === "stop") onStop();
        else if (does === "back") onHandBack?.();
      }}
    >
      <span className="skink-work-words" aria-hidden="true">
        <span data-on={does === "send" || undefined}>Send</span>
        <span data-on={does === "stop" || undefined}>Stop</span>
      </span>
      <span className="skink-work-mark">
        <Spiral place={place} winding={state === "working"} narrow={narrow} />
      </span>
    </button>
  );
}
