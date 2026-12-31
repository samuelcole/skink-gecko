/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The one place the new UI's bundle touches a Gecko global. shell.tsx and
// everything under ui/src/ (the typed wire client, the in-process
// transport) stay plain web code with no notion of ChromeUtils, a window's
// chrome privileges, or resource:// URLs; only this adapter knows how to
// reach SkinkUIHost.sys.mjs (src/browser/actors/), which itself refuses any
// caller but this document's own window (see its own comment).

import type { InProcessHost } from "../src/wire/inProcessTransport.ts";
import type { LocalDictation } from "./dictationMic.ts";

declare const ChromeUtils: {
  importESModule(url: "resource:///actors/SkinkUIHost.sys.mjs"): { connect(win: Window): InProcessHost };
  importESModule(url: "chrome://browser/content/skink/next/parakeet.sys.mjs"): { localDictation(): Promise<LocalDictation | null> };
};

export function connectChromeHost(win: Window): InProcessHost {
  const { connect } = ChromeUtils.importESModule("resource:///actors/SkinkUIHost.sys.mjs");
  return connect(win);
}

// Same privileged document, not a wire method. There is no page, agent, or
// provider route that can open the recognizer or accept its raw audio.
export async function packagedDictation(): Promise<LocalDictation | null> {
  return ChromeUtils.importESModule("chrome://browser/content/skink/next/parakeet.sys.mjs").localDictation();
}
