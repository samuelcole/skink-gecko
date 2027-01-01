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
  return { word: "installing", percent: install?.step === "python" ? install.percent ?? 0 : null, follows };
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
  /** Percent of each piece: the local AI, then the memory that follows it. */
  parts: number[];
  /** Beside a failure: the words, and the button's. */
  words?: [string, string];
}

const FAILED: Partial<Record<MemoryWord, [string, string]>> = {
  failed: ["Skink can’t remember yet.", "Try again"],
  start: ["Skink can’t remember right now.", "Try again"],
  room: ["Skink needs 2 GB free.", "Try again"],
  unreadable: ["Memory won’t open. Restart and", "try again"],
};

/** `afterAI`: the local AI was downloaded just before, so its piece stays, full. */
export function loadingOf({ working, error, asking, progress, percent }: ChoiceState, memory: MemoryState, afterAI: boolean): Loading | null {
  // A file that was here already is only checked.
  if (working === "local" && progress && percent === null) return { of: "ai", kind: "starting", parts: [] };
  // Empty until the first of it is here: a full line would drop back to nothing.
  if (working === "local") return { of: "ai", kind: "filling", parts: memory.follows ? [percent ?? 0, 0] : [percent ?? 0] };
  if (working) return null;
  if (error && !asking) return { of: "ai", kind: "failed", parts: [], words: ["Skink’s AI didn’t download.", "Try again"] };
  const words = FAILED[memory.word];
  if (words) return { of: "memory", kind: "failed", parts: [], words };
  // Between the two, until the host says how memory is doing.
  if (memory.word === "" && afterAI && memory.follows) return { of: "memory", kind: "filling", parts: [100, 0] };
  if (memory.word === "" || memory.word === "installed") return null;
  if (memory.percent === null) return { of: "memory", kind: "starting", parts: [] };
  return { of: "memory", kind: "filling", parts: afterAI ? [100, memory.percent] : [memory.percent] };
}
