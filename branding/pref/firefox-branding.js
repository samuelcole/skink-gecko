/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// This file contains branding-specific prefs.

pref("startup.homepage_override_url", "");
pref("startup.homepage_welcome_url", "");
pref("startup.homepage_welcome_url.additional", "");
// The time interval between checks for a new version (in seconds)
pref("app.update.interval", 86400); // 24 hours
// Give the user x seconds to react before showing the big UI. default=24 hours
pref("app.update.promptWaitTime", 86400);
// URL user can browse to manually if for some reason all update installation
// attempts fail.
// A default value for the "More information about this update" link
// supplied in the "An update is available" page of the update wizard.

// The number of days a binary is permitted to be old
// without checking for an update.  This assumes that
// app.update.checkInstallTime is true.
pref("app.update.checkInstallTime.days", 2);

// Give the user x seconds to reboot before showing a badge on the hamburger
// button. default=immediately
pref("app.update.badgeWaitTime", 0);

// Number of usages of the web console.
// If this is less than 5, then pasting code into the web console is disabled
pref("devtools.selfxss.count", 5);

// Skink: open Skink's own window, and keep Firefox's first-run and default-browser prompts out of it.
pref("skink.app.enabled", true);
// The new UI's own bundle. Off shows the old UI. openSkinkWindow
// (browser/components/BrowserContentHandler.sys.mjs, patches/skink.patch)
// reads this to choose skink.xhtml (the old UI) or next/shell.xhtml.
pref("skink.ui.next", true);
// Let tasks run side by side. The local AI still takes one at a time.
pref("skink.tasks.several", true);
// Search notes are off outside the rendered checks.
pref("skink.ui.siteGuides", false);
// Skink can use a site's own search when the person names the site.
pref("skink.ui.siteSearch", true);
// Skink's updater (browser/actors/SkinkUpdate.sys.mjs). Every install follows
// the newest published build. The feed only says where to look: an update must
// carry Skink's own signature.
pref("skink.update.enabled", true);
pref("skink.update.feed", "https://api.github.com/repos/samuelcole/skink-gecko/releases?per_page=30");
// A page that asks to send notifications without a click gets a quiet icon in
// Firefox's address bar. Skink has no address bar: looking for the icon failed,
// and the page never got its answer. This tells the page no.
pref("permissions.desktop-notification.postPrompt.enabled", false);
// People can pop out a video with Firefox's control. Keep the separate
// video API a page can use to open that player off.
pref("dom.media-pip.enabled", false);
// Another profile would start a second copy of Skink, and the agent allows one.
pref("browser.profiles.enabled", false);
pref("browser.shell.checkDefaultBrowser", false);
pref("browser.aboutwelcome.enabled", false);
pref("browser.startup.homepage_override.mstone", "ignore");
pref("datareporting.policy.dataSubmissionEnabled", false);
// Firefox reports some downloads (disk images, installers, PDFs) to Google:
// address, name, size and hash. Without a Google key, which Skink doesn't
// have, nobody is protected by it. The checks against local lists stay on.
pref("browser.safebrowsing.downloads.remote.enabled", false);

// Ship feature changes in Skink updates, not through Mozilla experiments.
// Lock these so older profiles and incoming Firefox Sync prefs can't re-enable
// them. Leave Remote Settings itself and its security/compatibility lists on.
pref("nimbus.rollouts.enabled", false, locked);
pref("app.shield.optoutstudies.enabled", false, locked);
pref("app.normandy.enabled", false, locked);
// Firefox Labs is a separate Nimbus delivery kind (see ExperimentAPI).
pref("skink.nimbus.labs.enabled", false, locked);
pref("services.sync.prefs.sync.nimbus.rollouts.enabled", false, locked);
pref("services.sync.prefs.sync.app.shield.optoutstudies.enabled", false, locked);

// Disable remote messaging providers and replacement UI code in Firefox's
// new tab page. The local onboarding provider is unaffected.
pref("browser.newtabpage.activity-stream.asrouter.providers.message-groups", "{\"id\":\"message-groups\",\"enabled\":false}", locked);
pref("browser.newtabpage.activity-stream.asrouter.providers.cfr", "{\"id\":\"cfr\",\"enabled\":false}", locked);
pref("browser.newtabpage.activity-stream.asrouter.providers.messaging-experiments", "{\"id\":\"messaging-experiments\",\"enabled\":false}", locked);
pref("browser.newtabpage.activity-stream.remote-renderer.enabled", false, locked);
// Mozilla's feature add-on feed is distinct from regular extension updates,
// the add-on blocklist, and the built-in WebCompat extension's site fixes.
// This stops downloads; it does not remove feature add-ons already installed.
pref("extensions.systemAddon.update.enabled", false, locked);
