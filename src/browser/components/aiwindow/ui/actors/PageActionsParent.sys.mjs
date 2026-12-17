/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Checks what the page side sends and hands it to PageActions. The page's
// address comes from the parent's own record.
//
// PageActions is the one page-tool host. Every "PageActions:Tools" report
// and teardown also reaches SkinkAgent, which keeps its own per-browser
// record (for browser_page_tools/browser_call_page_tool) rather than acting
// on it directly: Skink's own window doesn't yet call through that record to
// read or call a page's tools, so this is only ever wired up at this
// reporting end for now, and another issue connects the other.

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PageActions:
    "moz-src:///browser/components/aiwindow/models/PageActions.sys.mjs",
  SkinkAgent: "resource:///actors/SkinkAgent.sys.mjs",
});

export class PageActionsParent extends JSWindowActorParent {
  receiveMessage({ name, data }) {
    const browser = this.browsingContext.top.embedderElement;
    if (!browser || this.browsingContext.parent) {
      return;
    }
    if (
      name === "PageActions:Tools" &&
      Array.isArray(data?.tools) &&
      data.tools.length <= 64
    ) {
      lazy.PageActions.pageTools(browser, this, data.tools);
      lazy.SkinkAgent.pageTools(browser, this, this.browsingContext.currentURI?.spec, data.tools);
    } else if (name === "PageActions:Input") {
      lazy.PageActions.userInput(browser);
    }
  }

  didDestroy() {
    const browser = this.browsingContext.top?.embedderElement;
    if (browser) {
      lazy.PageActions.pageGone(browser, this);
      lazy.SkinkAgent.pageGone(browser, this);
    }
  }
}
