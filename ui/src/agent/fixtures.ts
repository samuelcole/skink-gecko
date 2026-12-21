/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Loads the recorded-transcript fixtures under ./fixtures/*.jsonl for the
// reducer and connection tests. Test-only (uses Node's fs/path); nothing
// here ships in the UI bundle.
//
// allow.jsonl and deny.jsonl are the agent side's own recorded transcripts
// (`>` for a line the client sent, `<` for one the agent sent), copied in
// verbatim except for redacting the store's absolute temp path (to
// `/tmp/fixture-store/<name>`) and the test-only page-tools bearer value
// (to `Bearer FIXTURE-TOKEN`) — checked for any other token, path or
// personal data first. cancel.jsonl is still hand-made: nothing in the
// recordings exercises a cancelled permission, so until one does, it stays
// built by hand, following the wire format exactly (see task.test.ts for
// how it's used).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

function fixturePath(name: string): string {
  return fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
}

/** Every line of a fixture, in order, already parsed from JSON and with
 * blank lines dropped. A recorded transcript's own `>` (client sent) or
 * `<` (agent sent) marker, if present, is stripped before parsing; a
 * hand-made fixture with no marker parses as plain JSON. */
export function loadFixture(name: string): unknown[] {
  const text = readFileSync(fixturePath(name), "utf8");
  return text
    .split("\n")
    .map(line => line.trim())
    .filter(line => line.length > 0)
    .map(line => (line[0] === ">" || line[0] === "<" ? line.slice(1) : line))
    .map(line => JSON.parse(line) as unknown);
}

function methodOf(line: unknown): string | undefined {
  const method = (line as { method?: unknown }).method;
  return typeof method === "string" ? method : undefined;
}

/** A line with no `method` is a plain JSON-RPC response — to one of the
 * client's own requests, or (no `method`, but an `id` that names a still-open
 * `session/request_permission`) the client's answer to one. Either shape
 * has no `method` key at all, which is all `splitTranscript` below needs to
 * tell a response/answer apart from every push and request, which always
 * have one. */
function isPlainResponse(line: unknown): boolean {
  const msg = line as { method?: unknown; id?: unknown };
  return msg.method === undefined && "id" in msg;
}

/** One of the recorded transcripts' own four phases, split by content
 * (never a fixed line count, so extra bookkeeping traffic in a future
 * recording still splits correctly as long as its shape — one mid-turn
 * reload, one later reconnect — holds):
 *
 * - `liveBeforeReload`: the connection that sent the prompt, from
 *   `initialize` through the mid-turn `session/request_permission` it's
 *   left waiting on.
 * - `reloadReplay`: that same connection's own `session/load`, called
 *   while still busy — the agent's read-only replay of the turn so far,
 *   re-sending the pending permission request with the same id — through
 *   that call's own response.
 * - `liveAfterAnswer`: the rest of that live turn, from the permission's
 *   answer through the turn's end and the `session/prompt` call's result.
 * - `reconnectReplay`: a second, later connection's own `session/load`
 *   after the turn is done, through that connection's `session/list`.
 */
export interface TranscriptPhases {
  liveBeforeReload: unknown[];
  reloadReplay: unknown[];
  liveAfterAnswer: unknown[];
  reconnectReplay: unknown[];
}

export function splitTranscript(name: string): TranscriptPhases {
  const lines = loadFixture(name);
  const reload = lines.findIndex(line => methodOf(line) === "session/load");
  if (reload < 0) throw new Error(`${name}: expected a mid-turn session/load`);
  const reloadResponse = lines.findIndex((line, i) => i > reload && isPlainResponse(line));
  if (reloadResponse < 0) throw new Error(`${name}: expected the reload's own response`);
  const secondInitialize = lines.findIndex((line, i) => i > reloadResponse && methodOf(line) === "initialize");
  if (secondInitialize < 0) throw new Error(`${name}: expected a second connection's initialize`);
  const secondLoad = lines.findIndex((line, i) => i > secondInitialize && methodOf(line) === "session/load");
  if (secondLoad < 0) throw new Error(`${name}: expected that connection's own session/load`);
  return {
    liveBeforeReload: lines.slice(0, reload),
    reloadReplay: lines.slice(reload, reloadResponse + 1),
    liveAfterAnswer: lines.slice(reloadResponse + 1, secondInitialize),
    reconnectReplay: lines.slice(secondLoad),
  };
}
