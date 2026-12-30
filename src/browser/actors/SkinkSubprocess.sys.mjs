/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Subprocess } from "resource://gre/modules/Subprocess.sys.mjs";

export async function startWithDiscardedStderr(options) {
  if (Services.appinfo.OS !== "WINNT") {
    return Subprocess.call(options);
  }
  // Gecko's default "ignore" forwards the browser's stderr handle on Windows.
  // Launches from the Start menu may have no such handle. Own the pipe instead.
  const proc = await Subprocess.call({ ...options, stderr: "pipe" });
  // Drain until EOF so the child never blocks on a full pipe. Do not decode or
  // log it, and keep stdout separate for processes that use it as a protocol.
  void (async () => {
    while ((await proc.stderr.read()).byteLength) {}
  })().catch(() => {}); // The pipe may close during shutdown.
  return proc;
}
