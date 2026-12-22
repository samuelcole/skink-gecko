/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// First missing step on the "learn a site" trace (SKK-364): new UI ->
// skink-agent -> skink-memory -> a second chat. SkinkUIHost.sys.mjs is
// chrome-privileged (ChromeUtils, Services, resource:// imports) with no
// xpcshell or browser-chrome harness in this repo yet, so this reads its
// real source and checks the one call that spawns the live agent process,
// per the workflow's "scripted reproduction" fallback for a boundary no
// harness reaches yet (docs/agent-workflow.md, Evidence).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const HOST_PATH = fileURLToPath(
  new URL("../../src/browser/actors/SkinkUIHost.sys.mjs", import.meta.url)
);

function liveAgentStartAgentOptions(source: string): string {
  const calls = [...source.matchAll(/startAgent\(model, undefined, (\{[^}]*\})\)/g)];
  assert.equal(calls.length, 1, "expected exactly one call starting the live agent process");
  return calls[0][1];
}

test("the new UI's agent host asks skink-agent for memory", () => {
  const source = readFileSync(HOST_PATH, "utf8");
  const options = liveAgentStartAgentOptions(source);
  assert.doesNotMatch(
    options,
    /\bmemory\s*:\s*false\b/,
    "SkinkUIHost starts skink-agent with memory disabled, so a new-UI session never " +
      "reaches skink-memory: a learned guide can never be saved or read back in a second chat."
  );
});
