/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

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
