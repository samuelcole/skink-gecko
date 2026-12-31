#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Keeps five things honest against each other: SkinkUIParent.sys.mjs (and
// the scripts/services/ modules it loads as SkinkServices.sys.mjs), the
// actions doc (src/browser/actors/SkinkUIActions.md), the wire client
// (ui/src/wire/client.ts), bridge.js for pushed events only
// (scripts/renderer/bridge.js), and the actions the new UI's in-process
// host serves (src/browser/actors/SkinkUIHost.sys.mjs). Run with no
// arguments from anywhere; paths are resolved from this file's location.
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
//    neither one of those exact literals nor under the "memory."/"otari."
//    prefix (the only two SkinkUIParent routes by `action.startsWith(…)`
//    to a handler that itself accepts any name under it; "pane."/"pages."/
//    "relay." are also tested with `action.startsWith(…)`, but only to
//    route to a switch with its own fixed set of cases, already covered
//    by the first bullet, so a name under one of those three that isn't
//    an exact literal too is rejected, not given the benefit of the doubt);
//  - under the "memory." or "otari." prefix specifically (the only two
//    whose individual names mostly aren't literal `case` labels already
//    covered by the first bullet), the doc or the client names one that
//    isn't a real handler: checked against scripts/services/memory.js's
//    and otari.js's own `action === "x"` checks, and, when this worktree
//    has run scripts/fetch-goose.sh, against goose's own registration
//    (memoryHost.ts's `ipcMain.handle("skink-memory:…")`, otariMain.ts's
//    `OTARI_IPC`). Without goose fetched this direction is skipped with a
//    warning, not a failure, so a fresh worktree still passes; it is not
//    checked the other way (every goose handler named here), since
//    goose's memory host in particular has channels this wire never uses;
//  - the client subscribes with `this.on("x", ...)` to an event name that
//    isn't one of the exact pushed names above. Pushed events have no
//    prefix-namespacing to allow for, unlike actions;
//  - scripts/renderer/bridge.js subscribes with `….on("x", ...)` or emits
//    with `….emit("x", ...)` an event name that isn't in the doc (bridge.js
//    is a thin layer over the client, not the client itself, so it isn't
//    held to naming every pushed event, only to not naming one that was
//    never documented — e.g. a typo, or one only it uses locally and
//    forgot to add to the doc).

import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = relative => readFileSync(join(repoRoot, relative), "utf8");

const parentPath = "src/browser/actors/SkinkUIParent.sys.mjs";
const docPath = "src/browser/actors/SkinkUIActions.md";
const clientPath = "ui/src/wire/client.ts";
const hostPath = "src/browser/actors/SkinkUIHost.sys.mjs";
const parentSource = read(parentPath);
const hostSource = read(hostPath);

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

// Only "memory." and "otari." actually let any name through once routed:
// a "pane."/"pages."/"relay." `action.startsWith(…)` (line ~1498) is a
// routing gate to ChatPages.request's own switch, not an "any name here
// is valid" check — an unmatched one falls through that switch with no
// case and isn't handled at all. Every real pane./pages./relay. action
// already appears as a literal above, so only these two prefixes get the
// benefit of the doubt below.
const actionPrefixes = matchAll(parentSource, /(?<!\.)\baction\.startsWith\("(memory\.|otari\.)"\)/g);

const pushedEventPattern = /sendAsyncMessage\(\s*"Event"\s*,\s*\{\s*pane\s*:\s*"([^"]+)"/g;
const pushedEvents = new Set([
  ...matchAll(parentSource, pushedEventPattern),
  ...matchAll(parentSource, /\bthis\.send\(\s*"([^"]+)"/g),
  ...serviceSources.flatMap(({ text }) => matchAll(text, pushedEventPattern)),
  ...matchAll(hostSource, /\bemit\(\{\s*pane\s*:\s*"([^"]+)"/g),
]);

function isKnownAction(name) {
  return exactActions.has(name) || actionPrefixes.some(prefix => name.startsWith(prefix));
}

// --- the "pane.", "pages." and "relay." prefixes need no separate check: ---
// every action under them (other than "relay.active", already an exact
// `action === "relay.active"` literal) appears above as a literal
// `case "x":` label too, so exactActions already requires the doc and the
// client to name each one and rejects an invented one. Only "memory." and
// "otari." route most of their names purely by prefix, to a handler this
// file can't see directly: verify those against where they really are.

const memorySource = read("scripts/services/memory.js");
const memoryLocalActions = new Set(matchAll(memorySource, /\baction\s*===\s*"(memory\.[A-Za-z]+)"/g));

const otariSource = read("scripts/services/otari.js");
const otariDirectActions = new Set(matchAll(otariSource, /\baction\s*===\s*"(otari\.[A-Za-z]+)"/g));
// otari.js's own text names only the few OTARI_IPC keys it dot-accesses
// directly (in signIn()); the rest reach it only by iterating
// `Object.entries(OTARI_IPC)` generically, so this file can't enumerate
// them without goose/otariMain.ts's own definition of OTARI_IPC.

// Nothing here is special about this one being in `memory.` rather than
// another prefix: it is the one name every layer (this check included)
// agrees is a documented gap, not a real handler. See the "memory.model"/
// "memory.modelResult" note in the doc.
const MEMORY_KNOWN_GAPS = new Set(["memory.modelResult"]);

// goose (../skink-gecko-wt's separate goose/ checkout, fetched by
// scripts/fetch-goose.sh) is where "memory."/"otari." are actually
// registered (memoryHost.ts's `ipcMain.handle("skink-memory:…")`,
// otariMain.ts's `OTARI_IPC`). Read it for a real second direction when
// it's there; skip that direction (with a warning, not a failure) when
// it isn't, so this still runs in a fresh worktree before the first fetch.
function readGoose(relative) {
  try {
    return readFileSync(join(repoRoot, "goose/ui/desktop/src/skink", relative), "utf8");
  } catch {
    return null;
  }
}
const gooseMemoryHost = readGoose("memory/memoryHost.ts");
const gooseOtariMain = readGoose("otari/otariMain.ts");
const memoryGooseChannels = gooseMemoryHost
  ? new Set(matchAll(gooseMemoryHost, /ipcMain\.handle\(\s*'skink-memory:([a-z-]+)'/g))
  : null;
const otariGooseIpcKeys = gooseOtariMain
  ? new Set(matchAll(gooseOtariMain, /^\s{2}([a-zA-Z]+):\s*'skink-otari:/gm))
  : null;
const gooseAvailable = Boolean(gooseMemoryHost && gooseOtariMain);

function kebabToCamel(name) {
  return name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

/** `true`/`false` once verifiable; `null` while goose/ isn't fetched and
 * the name isn't one this file can already confirm locally. */
function isRealMemoryAction(name) {
  if (exactActions.has(name) || memoryLocalActions.has(name) || MEMORY_KNOWN_GAPS.has(name)) return true;
  if (!memoryGooseChannels) return null;
  const wanted = name.slice("memory.".length);
  for (const channelName of memoryGooseChannels) {
    if (kebabToCamel(channelName) === wanted) return true;
  }
  return false;
}

function isRealOtariAction(name) {
  if (otariDirectActions.has(name)) return true;
  if (!otariGooseIpcKeys) return null;
  return otariGooseIpcKeys.has(name.slice("otari.".length));
}

function isVerifiablyReal(name) {
  if (name.startsWith("memory.")) return isRealMemoryAction(name);
  if (name.startsWith("otari.")) return isRealOtariAction(name);
  return true; // not one of the two purely-prefixed namespaces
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

const bridgePath = "scripts/renderer/bridge.js";
const bridgeSource = read(bridgePath);
const bridgeEvents = new Set(matchAll(bridgeSource, /\.(?:on|emit)\(\s*"([^"]+)"/g));

// --- compare ---

const problems = [];
// For the new UI's settings page and its questions. The old UI has none of these.
const hostOnly = new Set(["answerShare", "answerChoices", "unsureServer", "settings.accounts", "settings.signOut", "settings.memories", "settings.forgetMemory", "settings.sites", "settings.removeSite", "settings.isDefaultBrowser", "settings.makeDefaultBrowser"]);

for (const action of exactActions) {
  if (!docActions.has(action)) problems.push(`doc (${docPath}) is missing action "${action}"`);
  if (!clientActions.has(action)) problems.push(`client (${clientPath}) is missing action "${action}"`);
}
for (const pane of pushedEvents) {
  if (!docEvents.has(pane)) problems.push(`doc (${docPath}) is missing pushed event "${pane}"`);
  if (!clientEvents.has(pane)) problems.push(`client (${clientPath}) is missing pushed event "${pane}"`);
}
for (const action of clientActions) {
  if (hostOnly.has(action)) continue; // checked with the host's own, below
  if (!isKnownAction(action)) {
    problems.push(`client (${clientPath}) requests action "${action}", which SkinkUIParent does not handle`);
    continue;
  }
  if (isVerifiablyReal(action) === false) {
    problems.push(`client (${clientPath}) requests action "${action}", under a known prefix but not a ` +
      `real handler (checked against scripts/services/ and, when fetched, goose)`);
  }
}
// "memory.model" is a pushed event, not an action; the Actions section's
// `memory.modelResult` row mentions it only in prose (it answers that
// push), as a plain code span `codeSpans()` can't tell from an action name.
const DOC_ACTION_SECTION_MENTIONS_NOT_ACTIONS = new Set(["memory.model"]);
for (const action of docActions) {
  if (DOC_ACTION_SECTION_MENTIONS_NOT_ACTIONS.has(action)) continue;
  if ((action.startsWith("memory.") || action.startsWith("otari.")) && isVerifiablyReal(action) === false) {
    problems.push(`doc (${docPath}) names action "${action}", which is not a real handler`);
  }
}
for (const pane of clientEvents) {
  if (!pushedEvents.has(pane)) {
    problems.push(`client (${clientPath}) subscribes to event "${pane}", which nothing pushes`);
  }
}
for (const pane of bridgeEvents) {
  if (!docEvents.has(pane)) {
    problems.push(`bridge (${bridgePath}) subscribes to or emits event "${pane}", which isn't in the doc`);
  }
}

// SkinkUIHost.sys.mjs (the new UI's in-process host, behind skink.ui.next)
// serves an action only by an exact `action === "x"` literal; any name it
// answers must be one SkinkUIParent handles too, so the new UI's host can't
// grow an action the old wire never had by accident. The ones it's meant to
// have alone are listed here, and must be in the doc. Other dispatch forms would hide
// actions from this check, so they fail it.
const hostActions = new Set(matchAll(hostSource, /(?<![.\w])action\s*===\s*"([^"]+)"/g));
if (!hostActions.size) problems.push(`host (${hostPath}) serves no action this check can see`);
if (/\bcase\s*["'`]|\.includes\(\s*action\b|\bswitch\s*\(\s*action\b/.test(hostSource)) {
  problems.push(`host (${hostPath}) dispatches actions some way other than \`action === "x"\``);
}
for (const action of hostOnly) {
  if (!hostActions.has(action)) problems.push(`"${action}" is listed as the host's own, but ${hostPath} doesn't serve it`);
  if (!read(docPath).includes("`" + action + "`")) problems.push(`host (${hostPath}) serves "${action}", which isn't in ${docPath}`);
}
for (const action of hostActions) {
  if (!hostOnly.has(action) && !isKnownAction(action)) {
    problems.push(`host (${hostPath}) serves action "${action}", which SkinkUIParent does not handle`);
  }
}

const warnings = [];
if (!gooseAvailable) {
  warnings.push("goose/ isn't fetched (run scripts/fetch-goose.sh): \"memory.\"/\"otari.\" actions not " +
    "confirmed real beyond what scripts/services/ checks by itself, only that none was proven unreal.");
}

if (problems.length) {
  console.error("UI action/event drift found:\n");
  for (const problem of problems) console.error("  - " + problem);
  console.error(`\n${exactActions.size} exact action(s), ${actionPrefixes.length} prefix(es), ` +
    `${pushedEvents.size} pushed event(s) extracted from ${parentPath} and scripts/services/.`);
  process.exit(1);
}

for (const warning of warnings) console.error("warning: " + warning);
console.log(`OK: ${exactActions.size} exact action(s) (plus prefixes: ${actionPrefixes.join(", ")}) and ` +
  `${pushedEvents.size} pushed event(s), and the host's ${hostActions.size} served action(s), all match between ${parentPath} (and scripts/services/), ${docPath} and ${clientPath}.`);
