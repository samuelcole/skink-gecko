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
import type { UsageControl } from "./UsageCount.tsx";

type ChromeHost = InProcessHost & { usage(): Promise<UsageControl | null> };

declare const ChromeUtils: {
  importESModule(url: string): { connect(win: Window): ChromeHost };
};

export function connectChromeHost(win: Window): ChromeHost {
  const { connect } = ChromeUtils.importESModule("resource:///actors/SkinkUIHost.sys.mjs");
  return connect(win);
}
