/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PictureInPicture: "moz-src:///toolkit/components/pictureinpicture/PictureInPicture.sys.mjs",
});

export const hasVideoPopOut = browser => lazy.PictureInPicture.isOriginatingBrowser(browser);

// Installing FullScreen also exposes gBrowser to Firefox's other page
// actors. Both windows need tabs for their icons and sharing indicators,
// even though neither has Firefox's tab strip.
export function paneTabs(window, { panes, tabContainer, selected, anchor, sharingChanged, isShown, returnToVideo }) {
  const { document } = window;
  // AboutReaderParent updates these on navigation once gBrowser exists.
  // It unhides the button on articles, so keep its parent hidden, as in skink.xhtml.
  if (!document.getElementById("reader-mode-button")) {
    const controls = document.createXULElement("box");
    controls.hidden = true;
    for (const [name, id] of [
      ["box", "reader-mode-button"],
      ["menuitem", "menu_readerModeItem"],
      ["key", "key_toggleReaderMode"],
    ]) {
      const control = document.createXULElement(name);
      control.id = id;
      controls.append(control);
    }
    document.documentElement.append(controls);
  }
  // Firefox's right-click menu on the video's own pop-out control.
  const menu = document.createXULElement("menupopup");
  menu.id = "pictureInPictureToggleContextMenu";
  for (const [name, label, run] of [
    ["Hide", "hide-toggle", () => lazy.PictureInPicture.hideToggle()],
    ["Move", "move-toggle-left", () => lazy.PictureInPicture.moveToggle()],
  ]) {
    const item = document.createXULElement("menuitem");
    item.id = `context_${name}PictureInPictureToggle`;
    item.setAttribute("data-l10n-id", `picture-in-picture-${label}`);
    item.addEventListener("command", run);
    menu.append(item);
  }
  document.getElementById("mainPopupSet").append(menu);
  const tabs = new WeakMap();
  return {
    documentGlobal: window,
    tabContainer,
    tabpanels: panes,
    addEventListener: (...args) => panes.addEventListener(...args),
    removeEventListener: (...args) => panes.removeEventListener(...args),
    get selectedBrowser() {
      return selected();
    },
    get currentURI() {
      return selected().currentURI;
    },
    get selectedTab() {
      anchor.linkedBrowser = selected();
      return anchor;
    },
    // Firefox's sharing indicator focuses the stream's browser in a
    // window without tabs. Leave the choice of task to the shell.
    set selectedTab(tab) {
      tab?.linkedBrowser?.focus();
    },
    getTabForBrowser(b) {
      if (!b || (b !== document.getElementById("chat") && !panes.contains(b))) return null;
      let tab = tabs.get(b);
      if (!tab) {
        tab = document.createXULElement("box");
        tab.linkedBrowser = b;
        tabs.set(b, tab);
      }
      return tab;
    },
    getBrowserForTab: tab => tab.linkedBrowser,
    // PiP has an explicit return button, unlike the sharing indicator.
    selectPictureInPictureTab: tab => returnToVideo(tab.linkedBrowser),
    shouldActivateDocShell: b => isShown(b) || hasVideoPopOut(b),
    updateBrowserSharing(b, state) {
      b.sharingState = Object.assign(b.sharingState ?? {}, state);
      sharingChanged?.();
    },
    getCachedFindBar: () => document.getElementById("findbar"),
    setIcon(tab, iconURL) {
      tab.setAttribute("image", iconURL ?? "");
    },
  };
}

// A page's requestFullscreen(). Firefox's DOMFullscreenParent calls
// window.FullScreen, which lives in browser-fullScreenAndPointerLock.js along
// with the warning and the nested-frame protocol. Skink loads that script as is,
// and stands in for the parts of Firefox's window it reaches for.
export function installFullScreen(window, { tabs }) {
  const stubs = {
    XPCOMUtils: ChromeUtils.importESModule("resource://gre/modules/XPCOMUtils.sys.mjs").XPCOMUtils,
    AppConstants: ChromeUtils.importESModule("resource://gre/modules/AppConstants.sys.mjs").AppConstants,
    BrowserUtils: ChromeUtils.importESModule("resource://gre/modules/BrowserUtils.sys.mjs").BrowserUtils,
    gBrowser: tabs,
    gBrowserBundle: Services.strings.createBundle("chrome://browser/locale/browser.properties"),
    gMultiProcessBrowser: true,
    gNavToolbox: window.document.createXULElement("toolbox"),
    gURLBar: { controller: { addListener() {}, removeListener() {} }, panel: null },
    gXPInstallObserver: { removeAllNotifications: () => false },
    gIdentityHandler: { pointerlockFsWarningClassName: "" },
    gFindBarInitialized: false,
    gBrowserInit: { kioskLockdown: 0 },
    BrowserHandler: { kiosk: false },
    ToolbarIconColor: { inferFromText() {} },
    XULBrowserWindow: { onEnterDOMFullscreen() {}, onExitDOMFullscreen() {} },
    // Reveals Firefox's toolbars when the mouse reaches the top of a full-screen window; Skink has none.
    MousePosTracker: { addListener() {}, removeListener() {} },
  };
  for (const [name, value] of Object.entries(stubs)) {
    if (!(name in window)) {
      window[name] = value;
    }
  }
  Services.scriptloader.loadSubScript("chrome://browser/content/browser-fullScreenAndPointerLock.js", window);
  window.FullScreen.init();
}
