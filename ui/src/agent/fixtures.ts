/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Loads the recorded-transcript fixtures under ./fixtures/*.jsonl for the
// reducer and connection tests. Test-only (uses Node's fs/path); nothing
// here ships in the UI bundle.
//
// allow.jsonl, deny.jsonl and cancel.jsonl are hand-made, not yet the real
// transcripts the agent side of this work is meant to record (exact
// JSON-RPC traffic for an allowed and a denied tool call). As of this
// writing those recordings don't exist yet. Each line still follows the
// agent wire format exactly (one JSON-RPC message per line, the exact
// `session/update`/`_skink/task`/`session/request_permission` shapes), so
// swapping them for the real recordings later should only mean: check the
// real files for tokens, paths and personal data, strip absolute temp
// paths, copy them in under these names (or a cancel-outcome one of their
// own, if the agent side records one), and rerun these tests unchanged.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

function fixturePath(name: string): string {
  return fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
}

/** Every line of a fixture, in order, already parsed from JSON and with
 * blank lines dropped. */
export function loadFixture(name: string): unknown[] {
  const text = readFileSync(fixturePath(name), "utf8");
  return text
    .split("\n")
    .map(line => line.trim())
    .filter(line => line.length > 0)
    .map(line => JSON.parse(line) as unknown);
}
