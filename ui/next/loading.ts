/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What the bar in the box shows while Skink's AI or its memory arrives, with no
// DOM dependency (loading.test.ts). Loading.tsx draws it.

import type { ChoiceState } from "./choice.ts";

export type MemoryWord = "" | "installing" | "installed" | "waiting" | "checking" | "failed" | "room" | "start" | "unreadable";

export interface MemoryState {
  word: MemoryWord;
  /** How much of it is here, while it downloads. Null when that isn't known. */
  percent: number | null;
  /** Downloading, rather than unpacking what came. Not there before either. */
  downloading?: boolean;
  /** It will download once the local AI has. */
  follows: boolean;
}

export const NO_MEMORY: MemoryState = { word: "", percent: null, follows: false };

/** What the host says, as one word. */
export function memoryState(said: { enabled: boolean; follows?: boolean; install: { state: string; reason?: string; step?: string; percent?: number } | null }): MemoryState {
  const { enabled, install } = said;
  const follows = said.follows === true;
  if (!enabled) return { ...NO_MEMORY, follows };
  const reason = install?.reason;
  if (reason === "room" || reason === "start" || reason === "unreadable") return { word: reason, percent: null, follows };
  const state = install?.state;
  if (state === "installed" || state === "failed" || state === "waiting" || state === "checking") return { word: state, percent: null, follows };
  // Between two tries it's neither, for a moment.
  const downloading = install?.step === "python";
  return { word: "installing", percent: downloading ? install.percent ?? null : null, ...(install?.step && { downloading }), follows };
}

/** What a screen reader says once, as each begins. */
export const MEMORY_WORDS: Record<MemoryWord, string> = {
  "": "",
  installing: "Skink is downloading its memory. It can’t remember new things yet.",
  installed: "Skink can remember now.",
  waiting: "Skink’s memory starts once it has answered.",
  checking: "Skink’s memory is starting.",
  failed: "Skink can’t remember yet. Its memory didn’t download.",
  start: "Skink can’t remember right now. Its memory didn’t start.",
  room: "Skink needs 2 GB free to remember things.",
  unreadable: "Skink can’t open its memories. They’re still on your computer, unchanged. Restart your computer, then try again.",
};

export interface Loading {
  of: "ai" | "memory";
  kind: "filling" | "starting" | "failed";
  /** How much of everything is here. Null when that isn't known. */
  percent: number | null;
  words: string;
  /** For a failure, the button's. */
  again?: string;
}

const FAILED: Partial<Record<MemoryWord, [string, string]>> = {
  failed: ["Skink can’t remember yet.", "Try again"],
  start: ["Skink can’t remember right now.", "Try again"],
  room: ["Skink needs 2 GB free.", "Try again"],
  unreadable: ["Memory won’t open. Restart and", "try again"],
};

// Both downloads are one bar, to scale: 5.06 GB, then 357 MB.
const AI_SHARE = 5060 / (5060 + 357);
const ofBoth = (ai: number, memory: number) => Math.floor(ai * AI_SHARE + memory * (1 - AI_SHARE));

/** `afterAI`: the local AI was downloaded just before, so memory is the rest of that bar. */
export function loadingOf({ working, error, asking, progress, percent }: ChoiceState, memory: MemoryState, afterAI: boolean): Loading | null {
  // A file that was here already is only checked.
  if (working === "local" && progress && percent === null) return { of: "ai", kind: "starting", percent: null, words: "Checking Skink’s AI" };
  // Empty until the first of it is here: a full bar would drop back to nothing.
  if (working === "local") return { of: "ai", kind: "filling", percent: memory.follows ? ofBoth(percent ?? 0, 0) : percent ?? 0, words: "Downloading Skink’s AI" };
  if (working) return null;
  if (error && !asking) return { of: "ai", kind: "failed", percent: null, words: "Skink’s AI didn’t download.", again: "Try again" };
  const failed = FAILED[memory.word];
  if (failed) return { of: "memory", kind: "failed", percent: null, words: failed[0], again: failed[1] };
  const filling = { of: "memory", kind: "filling", words: "Downloading memory engine" } as const;
  // Between the two, until the host says how memory is doing.
  if (memory.word === "" && afterAI && memory.follows) return { ...filling, percent: ofBoth(100, 0) };
  if (memory.word === "" || memory.word === "installed") return null;
  // Nor is the bar full, and then not, while the download has yet to begin.
  if (afterAI && memory.downloading === undefined && memory.word !== "checking" && (memory.word !== "waiting" || memory.follows)) return { ...filling, percent: ofBoth(100, 0) };
  if (!memory.downloading) return { of: "memory", kind: "starting", percent: null, words: "Starting memory engine" };
  return { ...filling, percent: afterAI ? ofBoth(100, memory.percent ?? 0) : memory.percent };
}
