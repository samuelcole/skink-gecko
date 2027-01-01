/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  SafeBrowsing: "resource://gre/modules/SafeBrowsing.sys.mjs",
  RemoteSecuritySettings: "moz-src:///security/manager/ssl/RemoteSecuritySettings.sys.mjs",
  Blocklist: "resource://gre/modules/Blocklist.sys.mjs",
});

let scheduled = false;

// Both Skink shells call this after load. A tabbed window still uses Firefox's
// own startup path; each of these services guards its own initialization.
export function startBrowserProtections() {
  if (scheduled) return;
  scheduled = true;
  for (const start of [
    () => lazy.SafeBrowsing.init(),
    () => lazy.RemoteSecuritySettings.init(),
    () => lazy.Blocklist.loadBlocklistAsync(),
  ]) {
    // Keep each outside window load but don't wait indefinitely for idle.
    Services.tm.idleDispatchToMainThread(() => {
      if (Services.startup.shuttingDown) return;
      try {
        start();
      } catch (error) {
        console.error("Starting Skink browser protections", error);
      }
    }, 5000);
  }
}
