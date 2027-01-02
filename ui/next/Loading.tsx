/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useContext, createContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";

import type { SkinkWireClient } from "../src/wire/client.ts";
import type { ModelChoice, ChoiceState } from "./choice.ts";
import { loadingOf, memoryState, NO_MEMORY, type Loading, type MemoryState } from "./loading.ts";

export interface LoadingNow {
  loading: Loading | null;
  /** The question where the AI should run is open, with the keyboard. */
  asking: boolean;
  tryAgain: () => void;
}

/** What's on its way, for whichever box is there to type in. */
export const LoadingContext = createContext<LoadingNow>({ loading: null, asking: false, tryAgain: () => {} });

/** Asks the host how memory is doing, again whenever `about` changes, and each
 * second while that can change by itself. */
export function useLoading(wire: SkinkWireClient, choice: ModelChoice, choosing: ChoiceState, about: string, replaceAgent: () => Promise<void>) {
  const [memory, setMemory] = useState<MemoryState>(NO_MEMORY);
  const [saveFailed, setSaveFailed] = useState(false);
  useEffect(() => wire.memory.onSaveFailed(() => setSaveFailed(true)), [wire]);
  const [tries, setTries] = useState(0);
  // The AI's piece stays until memory has come, or hasn't. Only for an AI that
  // works now: the choice forgets the percent of a download that's stopped.
  const settled = useRef(false);
  const afterAI = useRef(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let over = false;
    const look = async (again: boolean) => {
      let next: MemoryState = NO_MEMORY;
      let asking = false;
      try {
        const said = (await wire.memory.getState(again)) as Parameters<typeof memoryState>[0] & { asking?: boolean; memorySaveFailed?: boolean };
        asking = said.asking === true;
        if (!over && said.memorySaveFailed) setSaveFailed(true);
        next = memoryState(said);
      } catch {
        next = { ...NO_MEMORY, word: "failed" };
      }
      if (over) return;
      setMemory(was => (was.word === next.word && was.percent === next.percent && was.downloading === next.downloading && was.follows === next.follows ? was : next));
      const between = next.follows && afterAI.current;
      if (next.word === "installing" || next.word === "checking" || asking || between) timer = setTimeout(() => void look(false), 1000);
      if (next.word === "waiting") void replaceAgent().catch(() => {});
    };
    void look(true);
    return () => {
      over = true;
      clearTimeout(timer);
    };
  }, [wire, about, tries]);

  if (choosing.working) settled.current = false;
  else if (memory.word !== "" && memory.word !== "installing" && memory.word !== "waiting") settled.current = true;
  afterAI.current = !choosing.working && choosing.percent === 100 && !settled.current;
  const nextLoading = loadingOf(choosing, memory, afterAI.current);
  // Leave the bar the way it was behind the question, not just the task list.
  const behindQuestion = useRef<Loading | null>(null);
  if (!choosing.asking) behindQuestion.current = nextLoading;
  const loading = choosing.asking ? behindQuestion.current : nextLoading;
  const tryAgain = () => {
    if (loading?.of === "ai") choice.change();
    else void wire.memory.retryInstall().catch(() => {}).then(() => setTries(count => count + 1));
  };
  return { memory, saveFailed, now: { loading, asking: choosing.asking, tryAgain } };
}

/** The bar along the bottom of a box: Skink speaking, apart from the person's
 * own words. It's there before and after, so that it can come and go softly.
 * The window makes room for it with --loading-room (shell.css). */
export function LoadingBar() {
  const { loading, asking, tryAgain } = useContext(LoadingContext);
  const last = useRef(loading);
  if (loading) last.current = loading;
  const shown = last.current;
  const rowRef = useRef<HTMLDivElement | null>(null);
  const on = loading !== null;
  const failed = loading?.kind === "failed";
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!on || !row) return;
    const root = document.documentElement;
    const fit = () => root.style.setProperty("--loading-room", `${row.parentElement!.offsetHeight}px`);
    fit();
    root.setAttribute("loading", "");
    const sized = new ResizeObserver(fit); // larger text can take two lines
    sized.observe(row);
    return () => {
      sized.disconnect();
      root.removeAttribute("loading");
      root.style.removeProperty("--loading-room");
    };
  }, [on, failed]); // a failure has a row of its own
  useLayoutEffect(() => {
    if (!asking) return;
    // The question opens over the window as it is, including a box which was
    // still making room for the bar. Finish that move only when it closes.
    const room = document.documentElement.getAnimations().find(animation =>
      animation instanceof CSSTransition && animation.transitionProperty === "--loading-room");
    if (!room || room.playState !== "running") return;
    room.pause();
    return () => { if (room.playState === "paused") room.play(); };
  }, [asking]);
  // The button goes with the failure. If it had the keyboard, or the question
  // it opened gives the keyboard back to it, the box gets it instead.
  const pressed = useRef(false);
  useEffect(() => {
    if (failed || asking || !pressed.current) return;
    pressed.current = false;
    const timer = setTimeout(() => {
      const now = document.activeElement;
      // A dialog that has just closed can still be the active element.
      if (now && now !== document.body && now !== document.documentElement && now.getClientRects().length) return;
      ["composer-input", "add-input"].map(name => document.querySelector<HTMLElement>(`[data-testid=${name}]`)).find(el => el?.getClientRects().length)?.focus();
    });
    return () => clearTimeout(timer);
  }, [failed, asking]);
  if (!shown) return null;
  const { of, kind, percent, words, again } = shown;
  const ai = of === "ai";
  const line = <>
    <span>{words}</span>
    {percent !== null && <span className="skink-loading-percent">{percent}%</span>}
  </>;
  return (
    <div className="skink-loading" data-testid="loading" data-kind={loading ? kind : undefined} data-drawn={kind}
      {...(!loading ? { "aria-hidden": true } : failed ? {} : {
        role: "progressbar", "aria-label": ai ? "Skink’s AI" : "Skink’s memory",
        "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": percent ?? undefined,
        "aria-valuetext": percent === null ? words : `${words}, ${percent} percent`,
      })}>
      {kind === "failed" ? (
        // A screen reader hears memory's from the line in the list.
        <div ref={rowRef} className="skink-loading-row" data-testid="loading-failed" data-together={again === "try again" || undefined}>
          <span {...(ai ? { role: "alert", "data-testid": "model-error" } : { "aria-hidden": true })}>{words}</span>{" "}
          <button type="button" disabled={!loading} data-testid={ai ? "model-retry" : "memory-retry"} aria-label="Try again" aria-describedby={ai ? undefined : "skink-memory-state"} onClick={() => {
            pressed.current = true;
            tryAgain();
          }}>
            {again}
          </button>
        </div>
      ) : (
        <>
          <div ref={rowRef} className="skink-loading-row">{line}</div>
          {/* The same words in the fill's own color, cut exactly where it ends.
              Each kind has its own: a full one never shrinks into a download. */}
          <div key={kind} className="skink-loading-row skink-loading-fill" aria-hidden="true"
            style={{ "--done": `${kind === "starting" ? 100 : percent ?? 0}%` } as CSSProperties}>{line}</div>
        </>
      )}
    </div>
  );
}
