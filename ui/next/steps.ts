/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { ToolCallView } from "../src/agent/task.ts";

/** A turn's steps: the ones that worked, which fold into one line, and the
 * ones that never do. That's the one under way, and any that failed, was
 * refused, got no answer or was left to the person: they show how it went. */
export function sortSteps(calls: ToolCallView[]): { worked: ToolCallView[]; shown: ToolCallView[] } {
  const didWork = (call: ToolCallView) => call.status === "completed" && (call.permission === undefined || call.permission === "allowed");
  return { worked: calls.filter(didWork), shown: calls.filter(call => !didWork(call)) };
}

const SEARCH = "pages__web_search";
const OPEN = "pages__webpane_open";
const READ = ["pages__webpane_read", "pages__webpane_snapshot"];
const POINT = "pages__webpane_point";

/** The steps that worked, in one line. Reading goes unsaid beside a page that
 * was opened, and pointing beside anything else: they're in the list, and the
 * line stays short. */
export function summary(worked: ToolCallView[]): string {
  const of = (...titles: string[]) => worked.filter(call => titles.includes(call.title));
  const parts: string[] = [];
  if (of(SEARCH).length) parts.push("searched the web");
  const opened = of(OPEN);
  if (opened.length > 1) parts.push(`opened ${opened.length} pages`);
  else if (opened.length) parts.push("opened a page");
  else if (of(...READ).length) parts.push("read the page");
  const rest = worked.length - of(SEARCH, OPEN, ...READ, POINT).length;
  if (rest) parts.push(`${rest} ${parts.length ? "more " : ""}step${rest > 1 ? "s" : ""}`);
  if (!parts.length) parts.push("pointed out the passage");
  const line = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0];
  return line[0].toUpperCase() + line.slice(1);
}
