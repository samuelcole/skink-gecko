#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Keeps three things honest against each other: SkinkUIParent.sys.mjs (and
// the scripts/services/ modules it loads as SkinkServices.sys.mjs), the
// actions doc (src/browser/actors/SkinkUIActions.md) and the wire client
// (ui/src/wire/client.ts). Run with no arguments from anywhere; paths are
// resolved from this file's own location.
//
//   node scripts/check-ui-actions.mjs
//
// Exits 1 and prints every problem found (not just the first) if:
//  - an action SkinkUIParent handles by an exact literal (a `case "x":`
//    label, or an `action === "x"` check) is named in neither the doc
//    nor the client;
//  - an event SkinkUIParent or scripts/services/*.js pushes
//    (`sendAsyncMessage("Event", {pane:"x", ...})`, or the `this.send(
//    "x", ...)` shorthand for the same) is named in neither the doc nor
//    the client;
//  - the client calls `this.request("x", ...)` for an action that is
//    neither one of those exact literals nor under a prefix SkinkUIParent
//    tests with `action.startsWith("x.")` (its own namespacing, e.g.
//    "memory.", "otari.", "pane.", "pages.", "relay.");
//  - the client subscribes with `this.on("x", ...)` to an event name that
//    isn't one of the exact pushed names above. Pushed events have no
//    prefix-namespacing to allow for, unlike actions.

import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = relative => readFileSync(join(repoRoot, relative), "utf8");

const parentPath = "src/browser/actors/SkinkUIParent.sys.mjs";
const docPath = "src/browser/actors/SkinkUIActions.md";
const clientPath = "ui/src/wire/client.ts";
const parentSource = read(parentPath);

const servicesDir = join(repoRoot, "scripts/services");
const serviceSources = readdirSync(servicesDir)
  .filter(name => name.endsWith(".js") || name.endsWith(".mjs"))
  .map(name => ({ path: "scripts/services/" + name, text: readFileSync(join(servicesDir, name), "utf8") }));

function matchAll(text, regex) {
  return [...text.matchAll(regex)].map(m => m[1]);
}

// --- what SkinkUIParent (and its SkinkServices.sys.mjs dependency) actually does ---

const exactActions = new Set([
  ...matchAll(parentSource, /\bcase\s+"([^"]+)"\s*:/g),
  // `(?<!\.)` excludes a differently-scoped `params.action` (memoryRequest's
  // own retain/delete bookkeeping, not the SkinkRequest wire's `action`).
  ...matchAll(parentSource, /(?<!\.)\baction\s*===\s*"([^"]+)"/g),
]);

const actionPrefixes = matchAll(parentSource, /(?<!\.)\baction\.startsWith\("([^"]+)"\)/g);

const pushedEventPattern = /sendAsyncMessage\(\s*"Event"\s*,\s*\{\s*pane\s*:\s*"([^"]+)"/g;
const pushedEvents = new Set([
  ...matchAll(parentSource, pushedEventPattern),
  ...matchAll(parentSource, /\bthis\.send\(\s*"([^"]+)"/g),
  ...serviceSources.flatMap(({ text }) => matchAll(text, pushedEventPattern)),
]);

function isKnownAction(name) {
  return exactActions.has(name) || actionPrefixes.some(prefix => name.startsWith(prefix));
}

// --- what the doc and the client each name ---

function codeSpans(text) {
  return matchAll(text, /`([^`\s]+)`/g);
}

function section(markdown, heading, nextHeadingLevel = 2) {
  const start = markdown.indexOf(heading);
  if (start < 0) throw new Error("Doc is missing the " + JSON.stringify(heading) + " section");
  const afterHeading = start + heading.length;
  const nextHeadingPattern = new RegExp("\\n#{1," + nextHeadingLevel + "}\\s", "g");
  nextHeadingPattern.lastIndex = afterHeading;
  const next = nextHeadingPattern.exec(markdown);
  return markdown.slice(afterHeading, next ? next.index : markdown.length);
}

const docSource = read(docPath);
const docActionsSection = section(docSource, "## Actions");
const docEventsSection = section(docSource, "## Pushed events");
const docActions = new Set(codeSpans(docActionsSection));
const docEvents = new Set(codeSpans(docEventsSection));

const clientSource = read(clientPath);
const clientActions = new Set(matchAll(clientSource, /\bthis\.request(?:<[^>(]*>)?\(\s*"([^"]+)"/g));
const clientEvents = new Set(matchAll(clientSource, /\bthis\.on\(\s*"([^"]+)"/g));

// --- compare ---

const problems = [];

for (const action of exactActions) {
  if (!docActions.has(action)) problems.push(`doc (${docPath}) is missing action "${action}"`);
  if (!clientActions.has(action)) problems.push(`client (${clientPath}) is missing action "${action}"`);
}
for (const pane of pushedEvents) {
  if (!docEvents.has(pane)) problems.push(`doc (${docPath}) is missing pushed event "${pane}"`);
  if (!clientEvents.has(pane)) problems.push(`client (${clientPath}) is missing pushed event "${pane}"`);
}
for (const action of clientActions) {
  if (!isKnownAction(action)) {
    problems.push(`client (${clientPath}) requests action "${action}", which SkinkUIParent does not handle`);
  }
}
for (const pane of clientEvents) {
  if (!pushedEvents.has(pane)) {
    problems.push(`client (${clientPath}) subscribes to event "${pane}", which nothing pushes`);
  }
}

if (problems.length) {
  console.error("UI action/event drift found:\n");
  for (const problem of problems) console.error("  - " + problem);
  console.error(`\n${exactActions.size} exact action(s), ${actionPrefixes.length} prefix(es), ` +
    `${pushedEvents.size} pushed event(s) extracted from ${parentPath} and scripts/services/.`);
  process.exit(1);
}

console.log(`OK: ${exactActions.size} exact action(s) (plus prefixes: ${actionPrefixes.join(", ")}) and ` +
  `${pushedEvents.size} pushed event(s) all match between ${parentPath} (and scripts/services/), ${docPath} and ${clientPath}.`);
