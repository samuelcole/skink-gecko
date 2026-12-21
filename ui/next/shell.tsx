/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The entry point of the new UI's own bundle (behind skink.ui.next; see
// SKK-428). Loaded only from src/browser/base/content/skink/next/
// shell.xhtml, as a external `<script type="module">` (no inline script, no
// eval: the chrome CSP blocks both). No page <browser>s or layout yet
// (SKK-438); this is the shell alone — an empty React root that proves the
// wire to Gecko works in-process.

import { createRoot } from "react-dom/client";
import { SkinkWireClient } from "../src/wire/client.ts";
import { createInProcessTransport } from "../src/wire/inProcessTransport.ts";
import { connectChromeHost } from "./chromeHost.ts";

function Shell({ version }: { version: string }) {
  return <div id="skink-next-shell">Skink {version}</div>;
}

async function main() {
  const host = connectChromeHost(window);
  const client = new SkinkWireClient(createInProcessTransport(host));
  const config = await client.settings.config();
  const container = document.getElementById("root");
  if (!container) throw new Error("shell.xhtml is missing #root");
  createRoot(container).render(<Shell version={config.GOOSE_VERSION} />);
  // A Marionette check reads these, rather than guessing from the DOM
  // whether the in-process config round trip actually completed.
  document.documentElement.dataset.gooseVersion = config.GOOSE_VERSION;
  document.documentElement.dataset.localMemory = String(config.localMemory);
  document.documentElement.dataset.ready = "true";
}

main().catch(error => {
  document.documentElement.dataset.readyError = typeof error?.message === "string" ? error.message : String(error);
});
