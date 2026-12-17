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
  receiveMessage({ name, data }) {
    const browser = this.browsingContext.top.embedderElement;
    if (!browser) {
      return;
    }
    if (name === "Skink:Input") {
      lazy.SkinkAgent.userInput(browser, String(data?.kind));
    }
  }
}
