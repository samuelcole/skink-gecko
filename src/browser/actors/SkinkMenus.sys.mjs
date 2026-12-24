/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The Mac's menu bar and Dock menu. Skink's window has no menu bar of its own,
// so macOS shows Firefox's, from its hidden window. The Library, About and Page
// Info windows each carry a copy too.

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  openSkinkWindow: "moz-src:///browser/components/BrowserContentHandler.sys.mjs",
  skinkLinks: "moz-src:///browser/components/BrowserContentHandler.sys.mjs",
});

// Firefox's other commands need a tabbed window, and most open one. This lists
// what works without one, so a command Firefox adds later starts out off.
const KEPT_COMMANDS = new Set([
  "cmd_newNavigator",
  "cmd_close",
  "cmd_closeWindow",
  "cmd_minimizeWindow",
  "cmd_maximizeWindow",
  "cmd_restoreWindow",
  "zoomWindow",
  "cmd_toggleOfflineStatus",
  "cmd_quitApplication",
  "Tools:Downloads",
  "Tools:Sanitize",
]);

// The same, for items that act without a command, in the menus that need it.
const KEPT_ITEMS = new Set(["aboutName", "helpSafeMode", "menu_preferences"]);
const FIREFOX_MENUS =
  "#file-menu, #history-menu, #bookmarksMenu, #profiles-menu, #tools-menu, #helpMenu";

// These have no command of their own.
const HIDDEN_ITEMS = [
  "menu_newUserContext",
  "macDockMenuNewWindow",
  "macDockMenuNewPrivateWindow",
  "profiles-menu",
  "historyUndoMenu",
  "historyUndoWindowMenu",
  "historyRemoteTabsPromo",
  "sync-tabs-menuitem",
  "bookmarksRemoteTabsPromo",
  "sync-setup",
  "sync-enable",
  "sync-unverifieditem",
  "sync-syncnowitem",
  "sync-reauthitem",
  "menu_openFirefoxView",
  "menu_openHelp",
  "feedbackPage",
  "troubleShooting",
  "helpSwitchDevice",
  "menu_referralsPage",
  "menu_HelpPopup_reportPhishingtoolmenu",
  "menu_HelpPopup_reportPhishingErrortoolmenu",
  "helpPolicySupport",
];

const isOff = command =>
  command?.parentNode?.id == "mainCommandSet" && !KEPT_COMMANDS.has(command.id);

function hideItems(document) {
  for (const id of HIDDEN_ITEMS) {
    // Some ids are in the menu bar twice.
    for (const item of document.querySelectorAll(`#${id}`)) {
      item.hidden = true;
    }
  }
  for (const item of document.querySelectorAll(
    "#main-menubar menuitem[command]"
  )) {
    if (isOff(document.getElementById(item.getAttribute("command")))) {
      item.hidden = true;
    }
  }
  // A bookmark folder's Open All in Tabs.
  for (const item of document.querySelectorAll("#main-menubar .openintabs-menuitem")) {
    item.hidden = true;
  }
}

function openInSkink(uri) {
  const { protocol } = new URL(uri);
  if (protocol != "http:" && protocol != "https:") {
    return;
  }
  const links = lazy.skinkLinks(lazy.openSkinkWindow());
  links.pending.push(uri);
  links.ready?.();
}

function onCommand(event) {
  const { target } = event;
  if (target.id == "cmd_newNavigator") {
    event.stopImmediatePropagation();
    lazy.openSkinkWindow();
  } else if (isOff(target) || HIDDEN_ITEMS.includes(target.id)) {
    event.stopImmediatePropagation();
  } else if (target.closest("#mainKeyset")) {
    // A shortcut without a command: home, the sidebars, tabs by number.
    event.stopImmediatePropagation();
  } else if (target.closest(FIREFOX_MENUS) && !KEPT_ITEMS.has(target.id)) {
    event.stopImmediatePropagation();
    if (target.localName == "menuitem" && target._placesNode) {
      openInSkink(target._placesNode.uri);
    }
  }
}

export function skinkMenus(window) {
  const { document } = window;
  // Also turns off the keyboard shortcuts.
  for (const command of document.querySelectorAll("#mainCommandSet > command")) {
    if (isOff(command)) {
      command.setAttribute("disabled", "true");
    }
  }
  hideItems(document);
  // Firefox shows some items again as their menu opens. Its listeners are
  // further in, so this one runs after them.
  window.addEventListener("popupshowing", () => hideItems(document));
  // Capturing, to run before Firefox's own.
  window.addEventListener("command", onCommand, true);
}
