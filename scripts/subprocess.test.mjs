/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../src/browser/actors/SkinkSubprocess.sys.mjs", import.meta.url), "utf8")
  .replace('import { Subprocess } from "resource://gre/modules/Subprocess.sys.mjs";', "")
  .replace("export async function", "async function");
const withSubprocess = (OS, call) => runInNewContext(`${source}\nstartWithDiscardedStderr`, {
  Services: { appinfo: { OS } }, Subprocess: { call },
});
const nextTurn = () => new Promise(resolve => setImmediate(resolve));

test("Windows supplies and drains a separate stderr pipe without touching stdout", async () => {
  const options = { command: "skink-agent.exe", arguments: ["gecko"] };
  let reads = 0;
  const proc = {
    get stdout() { assert.fail("stdout must be left to the caller"); },
    stderr: { async read() { return new Uint8Array(++reads <= 1024 ? 4096 : 0); } },
  };
  const start = withSubprocess("WINNT", sent => {
    assert.deepEqual({ ...sent }, { ...options, stderr: "pipe" });
    assert.equal(sent.arguments, options.arguments);
    return proc;
  });
  assert.equal(await start(options), proc);
  assert.equal(options.stderr, undefined);
  await nextTurn();
  assert.equal(reads, 1025);
});

test("Windows returns the child before stderr closes and consumes pipe errors", { timeout: 5000 }, async () => {
  let failRead;
  const reading = new Promise((resolve, reject) => { failRead = reject; });
  const proc = { stderr: { read: () => reading } };
  assert.equal(await withSubprocess("WINNT", () => proc)({}), proc);
  failRead(new Error("pipe closed"));
  await nextTurn(); // An unhandled rejection fails the Node test.
});

test("spawn errors reach the caller", async () => {
  const error = new Error("spawn failed");
  const start = withSubprocess("WINNT", async () => { throw error; });
  await assert.rejects(start({}), failure => failure === error);
});

test("Mac and Linux keep the original options and do not read stderr", async () => {
  for (const OS of ["Darwin", "Linux"]) {
    const options = { command: "skink-agent" };
    const proc = { get stderr() { assert.fail("no stderr pipe was requested"); } };
    const start = withSubprocess(OS, sent => {
      assert.equal(sent, options);
      return proc;
    });
    assert.equal(await start(options), proc);
  }
});
