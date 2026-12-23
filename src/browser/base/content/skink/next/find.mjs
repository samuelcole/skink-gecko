/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Find in page: Firefox's own find bar, over the top of the page on show. It
// always belongs to that page: another one coming to the front closes it.

const { AppConstants } = ChromeUtils.importESModule("resource://gre/modules/AppConstants.sys.mjs");

export function createFind() {
  const style = document.createElementNS("http://www.w3.org/1999/xhtml", "link");
  style.rel = "stylesheet";
  style.href = "chrome://browser/content/skink/next/find.css";
  const bar = document.createXULElement("findbar");
  bar.id = "find";
  bar.hidden = true;
  document.documentElement.append(style, bar);

  // Command-Enter in the field turns on "highlight all", which find.css leaves
  // out: it would stay on with nothing to turn it off.
  bar.addEventListener("keypress", e => {
    if (e.keyCode === e.DOM_VK_RETURN && e.getModifierState("Accel")) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);

  function attach(page) {
    bar.browser = page;
    // The count and "not found" were about the page before.
    bar.onMatchesCountResult({ total: 0 });
    if (page) bar.onFindResult({ result: Ci.nsITypeAheadFind.FIND_FOUND });
  }

  // The page goes somewhere else: the bar and what's typed in it stay, as in Firefox.
  const moves = {
    QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
    onLocationChange(webProgress, request, uri, flags) {
      if (webProgress.isTopLevel && !(flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT)) {
        attach(bar.browser);
      }
    },
  };

  // Keys, not a listener for them, so a page with its own find keeps Command-F.
  const keys = document.createXULElement("keyset");
  const again = back => bar.onFindAgainCommand(back);
  for (const [attributes, run] of [
    [{ key: "f", modifiers: "accel" }, () => bar.onFindCommand()],
    [{ key: "g", modifiers: "accel" }, () => again(false)],
    [{ key: "g", modifiers: "accel,shift" }, () => again(true)],
    ...(AppConstants.platform === "macosx" ? [] : [
      [{ keycode: "VK_F3" }, () => again(false)],
      [{ keycode: "VK_F3", modifiers: "shift" }, () => again(true)],
    ]),
  ]) {
    const key = document.createXULElement("key");
    for (const [name, value] of Object.entries(attributes)) key.setAttribute(name, value);
    key.addEventListener("command", () => {
      if (bar.browser) run();
    });
    keys.append(key);
  }
  document.documentElement.append(keys);

  return {
    /** Find works on this page from now on, or on none. Call it before the page before is removed. */
    follow(page) {
      const before = bar.browser;
      if (page === before) return;
      if (before) {
        // First: closing gives the page being left the keyboard if it's in the bar.
        if (this.typing()) document.activeElement.blur();
        bar.close(true);
        before.removeProgressListener(moves);
      }
      attach(page);
      page?.addProgressListener(moves, Ci.nsIWebProgress.NOTIFY_LOCATION);
    },
    typing: () => bar.contains(document.activeElement),
    /** This page is about to be removed. */
    leave(page) {
      if (page === bar.browser) this.follow(null);
    },
  };
}
