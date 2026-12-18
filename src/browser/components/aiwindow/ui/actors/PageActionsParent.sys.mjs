/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Checks what the page side sends and hands it to PageActions. The page's
// address comes from the parent's own record.
//
// PageActions is the only page-tool host. SkinkAgent tracks the reporting
// actor and its tools per browser. SkinkUIParent reads that record for the
// React pane and sends calls and cancellations to the same actor by call ID.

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
    if (name === "PageActions:TakeLive") {
      return lazy.PageActions.takeLiveTool(this, data?.id);
    }
    if (name === "PageActions:Ready") {
      lazy.PageActions.enableToolReview(browser);
    } else if (
      name === "PageActions:Tools" &&
      Array.isArray(data?.tools) &&
      data.tools.length <= 64
    ) {
      lazy.PageActions.pageTools(browser, this, data.tools);
      lazy.SkinkAgent.pageTools(browser, this, this.browsingContext.currentURI?.spec, data.tools, data.revision);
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
