/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Skink spike: reports the user's own input on the page to SkinkAgent, so it
// can yield to a takeover. Page tool lookup and calls go through PageActions
// now (ui/actors/PageActionsParent.sys.mjs); this actor no longer carries them.

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  SkinkAgent: "resource:///actors/SkinkAgent.sys.mjs",
});

export class SkinkPageParent extends JSWindowActorParent {
  observe() {
    const enabled = !!this.browsingContext.top.embedderElement?.skinkChat?.owner?.localMemory &&
      JSON.parse(Services.prefs.getStringPref("skink.ui.skinkMemory", "null"))?.backend === "milamem";
    return this.sendQuery("Skink:Observe", {enabled});
  }

  receiveMessage({ name, data }) {
    const browser = this.browsingContext.top.embedderElement;
    if (!browser) {
      return;
    }
    if (name === "Skink:Observed") {
      const chat = browser.skinkChat;
      if (!chat?.owner?.localMemory || this.manager !== browser.browsingContext.currentWindowGlobal ||
          chat.documentId !== String(this.manager.innerWindowId) ||
          JSON.parse(Services.prefs.getStringPref("skink.ui.skinkMemory", "null"))?.backend !== "milamem") return;
      const url = new URL(browser.currentURI.spec);
      if (!["http:", "https:"].includes(url.protocol) || this.manager.documentPrincipal.originNoSuffix !== url.origin) return;
      const now = Date.now();
      if (!this.start || now - this.start >= 1000) {
        this.start = now;
        this.count = 0;
      }
      if (++this.count > 20) return;
      const { sanitizeIncomingPayload } = ChromeUtils.importESModule("resource:///actors/SkinkObserve.sys.mjs");
      const action = sanitizeIncomingPayload(data);
      if (!action) return;
      const title = url.search || url.hash || url.username || url.password ? "" : browser.contentTitle.slice(0, 256);
      chat.event("observed", {action:{...action, by:"user", at:now, url:url.origin + url.pathname, title}});
      return;
    }
    if (name === "Skink:Input") {
      lazy.SkinkAgent.userInput(browser, String(data?.kind));
    }
  }
}
