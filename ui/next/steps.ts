/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { takingUp, type TaskView, type ToolCallView } from "../src/agent/task.ts";

const SEARCH = "pages__web_search";
const OPEN = "pages__webpane_open";
const SNAPSHOT = "pages__webpane_snapshot";
const ACT = "pages__webpane_act";
const READ = ["pages__webpane_read", SNAPSHOT];
const POINT = "pages__webpane_point";
const LOOK = "tasks__search";

const answered = (call: ToolCallView) => call.permission === undefined || call.permission === "allowed";
const worked = (call: ToolCallView) => call.status === "completed" && answered(call);

/** Whether a later step did what this one tried to: a search after a search,
 * and reading or pointing while the page stayed the same. Two addresses can be
 * two different pages, and nothing says what another tool was for, so those
 * failures are never made up for. */
function madeUpFor(call: ToolCallView, later: ToolCallView[]): boolean {
  if (!answered(call) || call.left || call.steps?.length) return false;
  if (call.title === SEARCH) return later.some(next => next.title === SEARCH && worked(next));
  const moved = later.findIndex(next => next.title === OPEN);
  const onPage = moved < 0 ? later : later.slice(0, moved);
  if (call.title === ACT) {
    // A stale button can fail before any action runs. Look for a fresh set
    // of controls and check the whole retry, not just its first step.
    let fresh = false;
    for (const next of onPage) {
      if (next.title === SNAPSHOT) fresh = worked(next) && !next.left;
      if (next.title !== ACT) continue;
      if (next.status === "failed" && answered(next) && !next.left && !next.steps?.length) {
        fresh = false;
        continue;
      }
      return fresh && worked(next) && !next.left && !!next.steps?.length && next.steps.every(part => part.status === "completed");
    }
    return false;
  }
  const same = READ.includes(call.title) ? READ : call.title === POINT ? [POINT] : [];
  return onPage.some(next => same.includes(next.title) && worked(next));
}

/** The calls to show. Looking in completed tasks is one line, however often it
 * looked, and a look that waits for a yes (`asking`) hasn't begun. */
export function oneLook(calls: ToolCallView[], asking?: string): ToolCallView[] {
  const begun = calls.filter(call => call.title !== LOOK || call.id !== asking);
  return begun.filter((call, index) => call.title !== LOOK || call.status === "failed" || !begun.slice(index + 1).some(next => next.title === LOOK && next.status !== "failed"));
}

/** Every step as a line of its own. A call that did several things is a line for
 * each, and one for itself while it's under way or when it failed and none of
 * them says so. */
export function eachStep(calls: ToolCallView[]): ToolCallView[] {
  return calls.flatMap(call => {
    if (!call.steps?.length) return [call];
    const { id, title, kind, steps } = call;
    const parts = steps.map(({ text, status }, index) => ({ id: `${id}/${index}`, title, kind, status, step: text }));
    const over = call.status === "completed" || call.status === "failed";
    const told = worked(call) || steps.some(part => part.status !== "completed");
    return over && told ? parts : [...parts, call];
  });
}

/** A turn's steps: the ones that fold into one line, which worked or were made
 * up for, and the ones that never do. That's the one under way, and any that
 * failed for good, was refused, got no answer or was left to the person. */
export function sortSteps(calls: ToolCallView[]): { folded: ToolCallView[]; shown: ToolCallView[] } {
  const folded: ToolCallView[] = [], shown: ToolCallView[] = [];
  calls.forEach((call, index) => {
    const recovered = call.status === "failed" && madeUpFor(call, calls.slice(index + 1));
    for (const step of eachStep([call])) {
      (worked(step) || recovered ? folded : shown).push(step);
    }
  });
  return { folded, shown };
}

/** What the folded steps got done, in one line. Reading goes unsaid beside a page that
 * was opened, and pointing beside anything else: they're in the list, and the
 * line stays short. */
export function summary(folded: ToolCallView[]): string {
  const done = folded.filter(worked);
  const of = (...titles: string[]) => done.filter(call => titles.includes(call.title));
  const parts: string[] = [];
  if (of(SEARCH).length) parts.push("searched the web");
  const opened = of(OPEN);
  if (opened.length > 1) parts.push(`opened ${opened.length} pages`);
  else if (opened.length) parts.push("opened a page");
  else if (of(...READ).length) parts.push("read the page");
  const rest = done.length - of(SEARCH, OPEN, ...READ, POINT).length;
  if (rest) parts.push(`${rest} ${parts.length ? "more " : ""}step${rest > 1 ? "s" : ""}`);
  if (!parts.length) parts.push("pointed out the passage");
  const line = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0];
  return line[0].toUpperCase() + line.slice(1);
}

/** Before there's anything to say about what Skink is doing. */
export const STARTING_WORD = "Starting…";
const ANSWERING_WORD = "Answering…";

/** What Skink is doing on the running task, in the words of its step. */
export function underWay(view: TaskView): string {
  const turn = view.status === "running" ? view.turns[view.turns.length - 1] : undefined;
  if (!turn) return STARTING_WORD;
  const steps = eachStep(turn.toolCalls).filter(call => call.step);
  const step = steps.filter(call => !["completed", "failed", "skipped"].includes(call.status)).pop() ?? steps.pop();
  return step?.step ?? takingUp(view) ?? (turn.text ? ANSWERING_WORD : STARTING_WORD);
}
