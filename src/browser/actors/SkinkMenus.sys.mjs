/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The Mac's menu bar and Dock menu. Skink's window has no menu bar of its own,
// so macOS shows Firefox's, from its hidden window. The Library, About and Page
// Info windows each carry a copy too.

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  DownloadUIHelper: "resource://gre/modules/DownloadUIHelper.sys.mjs",
  PlacesUIUtils: "moz-src:///browser/components/places/PlacesUIUtils.sys.mjs",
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
  // The Library's right-click menu. Skink has one window, so Open is enough,
  // and several pages at once have nowhere to go.
  "placesContext_open:newtab",
  "placesContext_open:newcontainertab",
  "placesContext_open:newwindow",
  "placesContext_open:newprivatewindow",
  "placesContext_openBookmarkContainer:tabs",
  "placesContext_openBookmarkLinks:tabs",
  "placesContext_openContainer:tabs",
  "placesContext_openLinks:tabs",
  // Its Import and Backup menu: Firefox's settings, in a window of their own.
  "browserImport",
];

const isOff = command =>
  command?.parentNode?.id == "mainCommandSet" && !KEPT_COMMANDS.has(command.id);

function hideItems(document) {
  for (const id of HIDDEN_ITEMS) {
    // Some ids are in the menu bar twice.
    for (const item of document.querySelectorAll(`[id="${id}"]`)) {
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
  // Lines with nothing left on one side: the end of Import and Backup, and the
  // top of the right-click menu for a folder or several pages.
  const last = document.getElementById("browserImport")?.previousElementSibling;
  if (last?.localName == "menuseparator") {
    last.hidden = true;
  }
  const line = document.getElementById("placesContext_openSeparator");
  if (line) {
    const above = [...line.parentNode.children];
    line.hidden = above.slice(0, above.indexOf(line)).every(item => item.hidden || item.localName == "script");
  }
  // A bookmark folder's Open All in Tabs.
  for (const item of document.querySelectorAll("#main-menubar .openintabs-menuitem")) {
    item.hidden = true;
  }
}

function openInSkink(uri) {
  const url = new URL(uri);
  if (url.protocol != "http:" && url.protocol != "https:") {
    return;
  }
  // A name and password in an old address would be on show.
  url.username = url.password = "";
  const links = lazy.skinkLinks(lazy.openSkinkWindow());
  links.pending.push(url.href);
  links.ready?.();
}

function onCommand(event) {
  const { target } = event;
  if (target.id == "cmd_newNavigator") {
    event.stopImmediatePropagation();
    // A newly opened window already starts in the new task box.
    const win = lazy.openSkinkWindow();
    win.dispatchEvent(new win.Event("skink-new-task"));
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

// Firefox opens a page from the Library with one of these, in a window of its
// own when there's no tabbed one.
function openLibraryInSkink(window) {
  window.openTrustedLinkIn = openInSkink;
  window.openURL = url => openInSkink(url.spec ?? url);
}

// Whether the Mac's name for an app, with or without ".app", is this one's: the
// name people see, or its file's, which can differ. The app's name in its own
// settings is still Firefox.
export function isThisApp(name) {
  const bundle = Services.dirsvc.get("XREExeF", Ci.nsIFile).parent.parent.parent;
  const shown = Services.strings.createBundle("chrome://branding/locale/brand.properties").GetStringFromName("brandShortName");
  const plain = app => app.replace(/\.app$/, "");
  return [shown, plain(bundle.leafName)].includes(plain(name));
}

// A PDF or another downloaded file that Firefox would show itself goes to the
// Mac's own app for it. If that's Skink, it would come back as a Firefox
// window, so Finder shows where it is.
function openFile(file) {
  const dot = file.leafName.lastIndexOf(".");
  let app = "";
  try {
    app = Cc["@mozilla.org/mime;1"]
      .getService(Ci.nsIMIMEService)
      .getFromTypeAndExtension("", file.leafName.slice(dot + 1)).defaultDescription;
  } catch {
    // Not a kind of file the Mac knows.
  }
  if (dot < 1 || !app || isThisApp(app)) {
    file.reveal();
  } else {
    file.launch();
  }
}

// Firefox's own ways to open a file, or several pages at once, need a tabbed
// window and open one. They're shared by every window, so this is from the start.
function closeSharedWays() {
  lazy.PlacesUIUtils.openMultipleLinksInTabs = () => {};
  lazy.DownloadUIHelper.loadFileIn = openFile;
}

export function skinkMenus(window) {
  const { document } = window;
  closeSharedWays();
  const newTask = document.getElementById("menu_newNavigator");
  if (newTask && Services.prefs.getBoolPref("skink.ui.next", false)) {
    newTask.removeAttribute("data-l10n-id");
    newTask.setAttribute("label", "New task");
  }
  // Also turns off the keyboard shortcuts.
  for (const command of document.querySelectorAll("#mainCommandSet > command")) {
    if (isOff(command)) {
      command.setAttribute("disabled", "true");
    }
  }
  if (document.documentElement.getAttribute("windowtype") == "Places:Organizer") {
    openLibraryInSkink(window);
  }
  hideItems(document);
  // Firefox shows some items again as their menu opens. Its listeners are
  // further in, so this one runs after them.
  window.addEventListener("popupshowing", () => hideItems(document));
  // Capturing, to run before Firefox's own.
  window.addEventListener("command", onCommand, true);
}
