/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Skink spike: checks what the page side sends and hands it to SkinkAgent.
// The page's address comes from the parent's own record, never the child.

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
    if (name === "Skink:Tools" && Array.isArray(data?.tools) && data.tools.length <= 64) {
      lazy.SkinkAgent.pageTools(browser, this, this.browsingContext.currentURI?.spec, data.tools);
    } else if (name === "Skink:Input") {
      lazy.SkinkAgent.userInput(browser, String(data?.kind));
    }
  }

  didDestroy() {
    const browser = this.browsingContext.top?.embedderElement;
    if (browser) {
      lazy.SkinkAgent.pageGone(browser, this);
    }
  }
}
