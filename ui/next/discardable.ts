/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Decides which of a task's pages next/shell.mjs may put away (SKK-658), apart
// from how long it's been since the task was viewed. shell.mjs owns the idle
// clock and the Gecko calls that fill in a PageState; this file is the pure
// decision so it can be tested without a browser. Not wired into shell.mjs
// yet: discard() there still only runs on task completion/deletion/close.

export interface PageState {
  /** Its task is the one on screen right now (shell.mjs's `viewing`). A page
   * never goes away while its task is open, whether or not this page is the
   * one in front of the others. */
  viewing: boolean;
  /** Who has the page (shell.mjs's `holder()`/`host.holderOf`): "skink" while
   * Skink is reading or acting on it, "person" or null otherwise. Only
   * "skink" blocks putting it away: Skink mid-use of a page it isn't
   * currently viewing (a background task's turn) must not be interrupted. */
  holder: "skink" | "person" | null;
  /** The page itself is making sound (what a tab's speaker icon shows; find
   * the bare <browser> equivalent, not gBrowser's tab-level bookkeeping,
   * before wiring this up). */
  audible: boolean;
  /** The page has form input, or similar page-owned state, that going away
   * and back would lose. Read with the page's own unload check (Gecko's
   * permitUnload machinery), not guessed from heuristics: confirm the exact
   * call before wiring this up, per AGENTS.md's pitfalls on unverified APIs. */
  hasUnsavedInput: boolean;
  /** milliseconds since this page was last the one in front (Date.now()-based). */
  idleMs: number;
}

/** How long a page sits unviewed before it's a candidate to put away. Not
 * measured yet: a placeholder until SKK-658's memory measurement (10 and 50
 * open tasks) picks a real number. */
export const IDLE_MS = 5 * 60 * 1000;

/** Whether shell.mjs may put this page away right now. False for any reason
 * above is final for that moment: becoming true later (the sound stops, the
 * form is submitted, idleMs grows past IDLE_MS) can make it true. */
export function discardable(page: PageState): boolean {
  if (page.viewing) return false;
  if (page.holder === "skink") return false;
  if (page.audible) return false;
  if (page.hasUnsavedInput) return false;
  return page.idleMs >= IDLE_MS;
}
