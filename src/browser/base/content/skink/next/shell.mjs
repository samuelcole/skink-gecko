/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The new UI's own pane host, behind skink.ui.next. Loaded by
// ../next/shell.xhtml as its own module script, alongside the React
// bundle (ui/next/shell.tsx). This file deliberately duplicates
// ../app.mjs's pane-hosting logic (PANE_ATTRS, create(), show(), the
// host object SkinkAgent.useHost() takes, oop-browser-crashed recovery)
// rather than importing from or editing it: app.mjs is the old UI's
// heavily-tested, already-shipping pane host, with its own rendered-check
// suite, and this change must not touch it or its behavior. This shell
// has no tab strip, so its own render() is much simpler than app.mjs's:
// it only toggles visibility/activeness among #panes's children and a
// "pages" attribute on the root element, with no strip to rebuild.
// Unifying the two pane hosts, once the new UI's layout is settled, is a
// follow-up, not required here.

import { installFullScreen, paneTabs } from "chrome://browser/content/skink/fullscreen.mjs";
import { createFind } from "chrome://browser/content/skink/next/find.mjs";
import { createNotices } from "chrome://browser/content/skink/next/notices.mjs";
import { installMenu } from "chrome://browser/content/skink/next/menu.mjs";

const { SkinkAgent } = ChromeUtils.importESModule("resource:///actors/SkinkAgent.sys.mjs");

const panes = document.getElementById("panes");
let shown = null;
// Every page belongs to a task (its agent session's ID), or to null: a link
// opened from outside, which shows beside the list. Only the viewed task's
// pages can show; each task remembers which of its pages was last in front.
let viewing = null;
const find = createFind();
const front = new Map();
// The tasks whose page the person put aside, to give the conversation its room,
// and which page that was. It stays loaded, out of sight, until they bring it
// back: nothing else does. A sign-in shows all the same, and one page in front
// of another never puts it here.
const aside = new Map();
// Without a page there's nothing to bring back, but the choice is kept.
const isAside = task => aside.has(task) && (front.has(task) || coming.has(task)) && !signInOf(front.get(task));
// The task whose edge is still under the person's hand: they may yet call it off.
let trying = null;
// The page such a hand has brought back, for when that's called off.
let lifted = null;
const toShow = task => (isAside(task) ? null : front.get(task) ?? null);
// The page Skink is opening for a task, or last tried to, until its answer ends.
// Its place stays open that long, whatever happens to the pages in between.
const coming = new Map();
// The task the UI is changing to (null for none), until view() catches up.
let opening;
const closedPanes = new WeakMap(); // the pane each closed page was in

/* While Skink opens a page, what the pane goes through isn't shown: nothing
   yet, a page that isn't there, or a new one that hasn't painted. A picture of
   the page from before stands in for it, or, without one, the empty mat. It's
   the background of #panes, so a click on it reaches no page. */
const PICTURE = "skink-page-before";
const isBlank = b => !b.currentURI || b.currentURI.spec === "about:blank";

function cover(b) {
  // Keys don't go to a page nobody can see. They're back with it once it shows.
  if (document.activeElement === b) {
    b.skinkHadKeys = true;
    b.blur();
  }
  if (b.skinkCovered) return;
  b.skinkCovered = true;
  render();
}

function uncover(b) {
  if (!b.skinkCovered) return;
  b.skinkCovered = false;
  render();
  const nowhere = [null, document.body, document.documentElement].includes(document.activeElement);
  if (b.skinkHadKeys && b === shown && nowhere) b.focus();
  b.skinkHadKeys = false;
}

function drawCover() {
  const covered = !!shown?.skinkCovered;
  for (const b of panes.children) {
    b.style.opacity = b === shown && covered ? "0" : "";
    b.style.pointerEvents = b === shown && covered ? "none" : "";
  }
  // Behind the page the whole time it's kept, so there's no gap as it's covered.
  const picture = shown?.skinkPicture;
  document.mozSetImageElement(PICTURE, picture ?? null);
  panes.style.backgroundImage = picture ? `-moz-element(#${PICTURE})` : "";
}

// The page a pane has just gone to is shown once it has painted, if it's there.
async function showOncePainted(b) {
  const page = b.browsingContext?.currentWindowGlobal;
  let there = false;
  try {
    there = await page.getActor("SkinkPage").sendQuery("Skink:Painted");
  } catch {
    // Gone, or not a web page: the end of the hold shows what's there.
  }
  if (there && b.skinkHeld && b.browsingContext?.currentWindowGlobal === page) uncover(b);
}
const notices = createNotices({
  viewing: () => viewing,
  focusPage: () => asking()?.focus(),
  paneOf: page => page?.embedderElement ?? closedPanes.get(page),
});
// Set on a page of a sign-in: the page itself, one it opened, or the copy that
// took its place after a crash. No task takes it over, and it closes with its
// sign-in.
const signInOf = b => (b?.skinkHeld?.signIn ? b.skinkHeld : null);
const taskOf = openWindowInfo => openWindowInfo?.parent?.top?.embedderElement?.skinkTask ?? null;
const menu = installMenu({ canNavigate, navigate: navigateHistory });

// Attributes Firefox's tabs carry, so Firefox's own page features (actor
// matching by messageManagerGroups, process selection, the default
// content tooltip) find their way back here exactly as they do for
// app.mjs's panes. "tooltip" pairs with the <tooltip id="aHTMLTooltip">
// this file's shell.xhtml adds to #mainPopupSet.
const PANE_ATTRS = {
  type: "content", remote: "true", maychangeremoteness: "true", messagemanagergroup: "browsers",
  manualactiveness: "true", tooltip: "aHTMLTooltip", autocompletepopup: "PopupAutoComplete", flex: "1",
};

// What a form field offers. Left out is whatever opens Firefox's own settings,
// password manager or import window, which Skink doesn't have: the links under
// the list, and saved addresses and cards, which always come with one. Saved
// entries can be deleted from the list instead.
const formPrefs = Services.prefs.getDefaultBranch("");
formPrefs.setBoolPref("signon.showAutoCompleteFooter", false);
formPrefs.setStringPref("signon.showAutoCompleteImport", "");
formPrefs.setBoolPref("browser.autocomplete.removeRecords.enabled", true);
formPrefs.setBoolPref("extensions.formautofill.addresses.enabled", false);
formPrefs.setBoolPref("extensions.formautofill.creditCards.enabled", false);

function create({ openWindowInfo, name, remoteType, task = viewing, signIn = null } = {}) {
  const b = document.createXULElement("browser");
  b.skinkTask = task;
  b.skinkHeld = signIn;
  for (const [k, v] of Object.entries(PANE_ATTRS)) {
    b.setAttribute(k, v);
  }
  if (openWindowInfo) {
    // A page opened this one: it joins the opener's process and keeps window.opener.
    b.openWindowInfo = openWindowInfo;
    b.setAttribute("remoteType", remoteType);
    if (name) {
      b.setAttribute("name", name);
    }
  } else {
    b.setAttribute("nodefaultsrc", "true");
  }
  // A new pane stays hidden until show() picks it.
  b.style.visibility = "hidden";
  panes.append(b);
  // A question belongs to the page that asked: it goes when the page does.
  b.skinkLeaving = {
    QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
    onLocationChange(webProgress, request, uri, flags) {
      if (webProgress.isTopLevel && !(flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT)) {
        window.PopupNotifications.locationChange(b);
      }
      // A page that failed to load isn't one to come back to.
      if (webProgress.isTopLevel && !(flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_ERROR_PAGE)) {
        if (!b.skinkHeld) landed(b, uri);
      }
      if (webProgress.isTopLevel && b.skinkHeld?.covers && !(flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT)) {
        cover(b);
        if (!(flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_ERROR_PAGE)) showOncePainted(b);
      }
      if (webProgress.isTopLevel && b === shown) tellAddress();
    },
  };
  b.addProgressListener(b.skinkLeaving, Ci.nsIWebProgress.NOTIFY_LOCATION);
  // A page from another site can be drawn before the change of address is known.
  b.addEventListener("WillChangeBrowserRemoteness", () => {
    if (b.skinkHeld?.covers) cover(b);
  });
  return b;
}

// Permission prompts (location, camera, notifications, saving passwords, ...)
// are Firefox's own PopupNotifications, as in app.mjs. They follow a tab
// browser; this is the part of one they use, with the page on show as the
// selected tab. A page that isn't on show has its prompts held until it is.
const pageCorner = document.getElementById("identity-icon-box");
// Stands for "no page": PopupNotifications reads the selected browser's
// frameLoader, and this one matches no page's.
const noPage = document.createXULElement("box");
noPage.frameLoader = noPage;
const tabContainer = new EventTarget();
// Firefox's "Password saved" hint, which this window doesn't have. Firefox
// shows it before it saves, so without this Save closes and saves nothing.
window.ConfirmationHint = { show() {} };
const { PopupNotifications } = ChromeUtils.importESModule("resource://gre/modules/PopupNotifications.sys.mjs");
// Firefox checks the selected browser on entry and leaves DOM fullscreen
// on TabSelect. Use the same visible page and events as permission prompts.
const tabs = paneTabs(window, {
  panes, tabContainer, anchor: pageCorner, selected: () => asking() ?? noPage,
});
window.PopupNotifications = new PopupNotifications(
  tabs,
  document.getElementById("notification-popup"),
  // Its box of icons, which it hides while nothing is asking. There is no
  // address bar to show them in, and the corner has to stay visible.
  document.createXULElement("box"),
  { getVisibleAnchorElement: () => pageCorner }
);
installFullScreen(window, { tabs });
let prompting = null; // the page whose prompts may show
// A covered page's prompts wait too: another one's picture and address are up.
function asking() {
  return shown?.skinkCovered ? null : shown;
}

// Takes a page's pane away, and withdraws whatever it was asking.
function discard(b) {
  find.leave(b);
  const { PopupNotifications: prompts } = window;
  prompts.remove([...prompts.getNotificationsForBrowser(b)], true);
  if (b.browsingContext) closedPanes.set(b.browsingContext, b);
  b.remove();
  for (const other of panes.children) {
    if (other.skinkPopupBack === b) other.skinkPopupBack = null;
    if (other.skinkPopupForward?.browser === b) other.skinkPopupForward = null;
  }
}

// window.open and target=_blank: open a pane in this window, never a
// Firefox window. Without window.browserDOMWindow, Gecko falls back to
// OPEN_NEWWINDOW for a page's popup (ContentParent.cpp), leaving an
// unmanaged top-level window outside this shell's layout entirely.
Services.prefs.getDefaultBranch("").setIntPref("browser.link.open_newwindow.restriction", 0);
Services.prefs.getDefaultBranch("").setBoolPref("print.prefer_system_dialog", true);
window.browserDOMWindow = {
  QueryInterface: ChromeUtils.generateQI(["nsIBrowserDOMWindow"]),
  openURI(uri, openWindowInfo, where, flags, triggeringPrincipal) {
    const opener = openWindowInfo?.parent?.top.embedderElement;
    const b = create({ task: taskOf(openWindowInfo), signIn: signInOf(opener) });
    SkinkAgent.localAddresses.popup(b, opener, openWindowInfo);
    b.fixupAndLoadURIString(uri.spec, { triggeringPrincipal });
    showPopup(b);
    return b.browsingContext;
  },
  createContentWindow(uri, openWindowInfo, where, flags, triggeringPrincipal) {
    return this.openURI(uri ?? Services.io.newURI("about:blank"), openWindowInfo, where, flags, triggeringPrincipal);
  },
  createContentWindowInFrame(uri, params, where, flags, name) {
    if (where == Ci.nsIBrowserDOMWindow.OPEN_PRINT_BROWSER) {
      // window.print(): Firefox's PrintUtils makes the print copy; Skink uses the system print dialog.
      if (!window.PrintUtils) {
        Services.scriptloader.loadSubScript("chrome://global/content/printUtils.js", window);
      }
      return window.PrintUtils.handleStaticCloneCreatedForPrint(params.openWindowInfo);
    }
    const opener = params.openerBrowser ?? params.openWindowInfo?.parent?.top.embedderElement;
    const b = create({ openWindowInfo: params.openWindowInfo, name, remoteType: params.openerBrowser?.remoteType,
      task: params.openerBrowser?.skinkTask ?? taskOf(params.openWindowInfo), signIn: signInOf(opener) });
    SkinkAgent.localAddresses.popup(b, opener, params.openWindowInfo);
    if (where != Ci.nsIBrowserDOMWindow.OPEN_NEWTAB_BACKGROUND) {
      showPopup(b);
    } else {
      render();
    }
    return b;
  },
  openURIInFrame(uri, params, where, flags, name) {
    const b = this.createContentWindowInFrame(uri, params, where, flags, name);
    if (where == Ci.nsIBrowserDOMWindow.OPEN_PRINT_BROWSER) {
      return b;
    }
    b.fixupAndLoadURIString(uri.spec, { triggeringPrincipal: params.triggeringPrincipal, policyContainer: params.policyContainer, referrerInfo: params.referrerInfo });
    return b;
  },
  canClose: () => true,
  get tabCount() {
    return panes.children.length;
  },
};
// A page's window.close() (a popup finishing, say) closes its pane.
window.addEventListener("DOMWindowClose", e => {
  const b = [...panes.children].find(p => p == e.target || p.browsingContext == e.target?.browsingContext);
  if (b) {
    e.preventDefault();
    host.close(String(b.browserId));
  }
}, true);

/* The address of the page on show, for the box above it. It comes from the
   browser, never from the page: where the page really is, not where it's going,
   without a user name or password. https:// goes without saying. A picture of
   the page from before has that page's address. Only an empty place has the
   address of what's coming. */
function address() {
  if (isAside(viewing)) return null;
  // Covered comes first: a pane is blank for a moment as it changes process.
  const empty = !shown || (shown.skinkCovered ? !shown.skinkPicture : isBlank(shown));
  const uri = empty ? coming.get(viewing) : shown.skinkCovered ? shown.skinkPictureOf : shown.currentURI;
  if (!uri) return null;
  const safe = Services.io.createExposableURI(uri);
  let site = "";
  try {
    site = safe.displayHostPort;
  } catch {
    // No host: about:, data: and the like.
  }
  if (!site) return { before: "", site: "", path: safe.displaySpec.slice(0, 2000) };
  return {
    before: safe.scheme === "https" ? "" : `${safe.scheme}://`,
    site,
    path: safe.pathQueryRef === "/" ? "" : safe.pathQueryRef.slice(0, 2000),
    rest: safe.pathQueryRef.slice(2000),
  };
}
const tellAddress = () => window.dispatchEvent(new CustomEvent("skink-address", { detail: address() }));

/* Who has the page on show, Skink or the person, and since when. Null without
   a page, beside no task, or on a sign-in. SkinkUIHost decides (holderOf). */
const holder = () => (!isAside(viewing) && (shown || coming.has(viewing)) && viewing !== null && !signInOf(shown) && host.holderOf?.(viewing)) || null;
let toldHolder = null;
function tellHolder() {
  const now = holder();
  if (now === toldHolder) return;
  toldHolder = now;
  window.dispatchEvent(new CustomEvent("skink-holder", { detail: now }));
}

// No strip to rebuild: just toggle visibility/activeness among the panes,
// and whether #panes and the root's "pages" attribute say a page exists.
// "beside" puts the open task's conversation in its own column on the right;
// without it, the conversation has the space where a page would be.
function hasPlace(id) {
  const task = now(id);
  return !isAside(task) && (front.has(task) || coming.has(task) || !!(task && host.pageComes?.(task)));
}

function render(pageButton = false) {
  for (const b of panes.children) {
    const on = b === shown;
    if (on || b.skinkTask === viewing) b.skinkIdleSince = null;
    else b.skinkIdleSince ??= Date.now();
    b.style.visibility = on ? "visible" : "hidden";
    // Gecko throttles and stops painting a pane that isn't showing, as for a background tab.
    b.docShellIsActive = on;
    b.renderLayers = on;
  }
  const root = document.documentElement;
  // A task's columns are right from the start, so its rows move only once. The
  // page of the task before is gone by then, if this one has none.
  const place = !isAside(viewing) && (!!shown || coming.has(viewing));
  const beside = opening === undefined ? place : hasPlace(opening);
  const any = place && (beside || opening === null);
  const moves = beside !== root.hasAttribute("beside") && root.hasAttribute("open");
  const travelled = moves ? host.columnsTravel?.(pageButton) : null;
  drawCover();
  panes.hidden = !any;
  root.toggleAttribute("pages", any);
  root.toggleAttribute("beside", beside);
  root.toggleAttribute("page-aside", isAside(opening === undefined ? viewing : now(opening)));
  travelled?.();
  find.follow(shown);
  tellAddress();
  tellHolder();
  if (prompting !== asking()) {
    menu.close();
    prompting = asking();
    // A form's list belongs to the page that was in front, which may not close it itself.
    document.getElementById("PopupAutoComplete").hidePopup();
    // PopupNotifications hides one page's prompts and shows another's on this event.
    tabContainer.dispatchEvent(new Event("TabSelect"));
  }
}

// A task goes by its item until it has a session.
const now = task => host.nowAt?.(task) ?? task;

// Tells SkinkUIHost which page a task is on, so it can be brought back after a
// restart: its address, or null when the one before has closed and nothing
// that has loaded took its place.
function frontChanged(task, closed = false) {
  const address = front.get(task)?.skinkAddress ?? null;
  if (task !== null && (address || closed)) host.onFront?.(task, address);
}

function landed(b, uri) {
  b.skinkAddress = uri;
  if (front.get(b.skinkTask) === b) frontChanged(b.skinkTask);
}

// Brings a page to the front of its own task's pages. Another task's page
// waits there until that task is viewed. So does one behind a sign-in, until
// that's closed: the person may be typing a password, and the keyboard would go
// to the new page. Beside the list, only the person opens pages.
function show(browser, { pauseCovered = false } = {}) {
  if (browser.skinkTask !== null && !signInOf(browser) && signInOf(front.get(browser.skinkTask))) return render();
  // Switching tasks leaves an approved step alone. Covering its page with
  // another page in the same task (for example a popup) still stops it.
  const previous = front.get(browser.skinkTask);
  if (previous && previous !== browser) {
    if (pauseCovered) {
      // An interruption reaches embedded frames too, and doesn't resume on return.
      previous.browsingContext?.mediaController?.pause("system-permanent");
    }
    try {
      previous.browsingContext?.currentWindowGlobal?.getActor("SkinkPage").sendAsyncMessage("Skink:ActStop", {});
    } catch {
      // The old document is gone.
    }
  }
  front.set(browser.skinkTask, browser);
  // One loaded again, after the computer ran low on memory.
  if (aside.has(browser.skinkTask) && !aside.get(browser.skinkTask).isConnected) aside.set(browser.skinkTask, browser);
  frontChanged(browser.skinkTask);
  const typing = typingIn(shown);
  const here = browser.skinkTask === viewing && !isAside(viewing);
  if (here) {
    if (typing && browser.skinkCovered) {
      shown.blur();
      browser.skinkHadKeys = true; // it gets them once it can be seen
    }
    shown = browser;
    if (!browser.skinkCovered) browser.focus();
  }
  render();
  if (here && typing && !browser.skinkCovered) browser.focus();
}

// A foreground popup is one step from the page it covers. Leave Gecko's opener
// relationship alone. Dedicated sign-in panes still have their own close flow.
function showPopup(browser) {
  const previous = front.get(browser.skinkTask);
  if (!signInOf(browser) && !signInOf(previous) && previous && previous !== browser) {
    browser.skinkPopupBack = previous;
    previous.skinkPopupForward = null;
  }
  show(browser, { pauseCovered: !!browser.skinkPopupBack });
}

// Whether the keyboard is in this page or its find bar, so it goes on to the
// page that takes its place: once that page is on show, as a hidden one can't
// take it. Someone typing to Skink keeps it.
function typingIn(page) {
  return !!page && (page === document.activeElement || find.typing());
}

// The page to show once the one in front has closed: a sign-in goes first.
function lastOf(task) {
  const its = [...panes.children].filter(b => b.skinkTask === task);
  return its.findLast(signInOf) ?? its.at(-1) ?? null;
}

const host = {
  detached(session) {
    return [...panes.children].find(b => b.offlineSession === session);
  },
  detach(browser, session) {
    browser.offlineSession = session;
    render();
  },
  createPane(chat) {
    const b = create({ task: chat.task });
    b.skinkChat = chat;
    const progress = {
      QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
      onStateChange(webProgress, request, flags) {
        if (!webProgress.isTopLevel) return;
        const listener = Ci.nsIWebProgressListener;
        if (flags & listener.STATE_START) b.skinkChat?.event("loading", { loading: true });
        if (flags & listener.STATE_STOP) {
          b.skinkChat?.event("loading", { loading: false });
          b.skinkChat?.report();
        }
      },
      onLocationChange(webProgress) {
        if (webProgress.isTopLevel) b.skinkChat?.report();
      },
    };
    b.skinkProgress = progress;
    b.addProgressListener(progress, Ci.nsIWebProgress.NOTIFY_LOCATION | Ci.nsIWebProgress.NOTIFY_STATE_NETWORK);
    b.addEventListener("pagetitlechanged", () => b.skinkChat?.report());
    return b;
  },
  place(b, slot) {
    if (slot && b !== shown) show(b);
    else if (b === shown) render();
  },
  list: () => [...panes.children].map(b => ({ tab: String(b.browserId), url: b.currentURI?.spec, title: b.contentTitle })),
  find: id => [...panes.children].find(b => String(b.browserId) === String(id)),
  canGoBack: () => !signInOf(shown) && canNavigate(false),
  goBack: () => { if (!signInOf(shown)) navigateHistory(false); },
  selected: () => shown,
  signingIn: () => !!signInOf(shown),
  hasPage: task => front.has(task),
  frontOf: task => front.get(task) ?? null,
  isAside,
  // The page the person put aside, while no other page of its task is in front of it.
  asidePage: task => (isAside(task) && front.get(task) === aside.get(task) ? aside.get(task) : null),
  // Kept for a task that has no page now, too.
  keepsAside: task => aside.has(now(task)),
  tryingAside: task => trying !== null && trying === task,
  // Only for something the person did. Leaves the keyboard where it is, unless
  // it was in the page. `hold`: the hand is still on the edge. Says whether the
  // page is now as asked.
  setAside(name, on, hold = false, fromButton = false) {
    const task = now(name), page = front.get(task), tried = trying === task;
    if (tried) trying = null;
    const was = lifted?.task === task ? lifted.page : null;
    if (was) lifted = null;
    // Called off or let go under a sign-in, too: that hides the choice, not undoes it.
    if (on === aside.has(task) && (!on || page)) {
      if (on && hold && !signInOf(page)) trying = task;
      else if (on && tried) host.onAside?.(task);
      else if (!on && hold && was) lifted = { task, page: was };
      return true;
    }
    // Called off once a sign-in had opened, or the page had failed: the next
    // one to show here is aside again.
    if (on && was && (!page || signInOf(page))) {
      aside.set(task, was);
      if (task === viewing) render();
      return true;
    }
    if (on && (!task || !page || signInOf(page))) return false;
    if (on && hold) trying = task;
    // Whatever Skink was about to press there, nobody would see.
    if (on) host.onAside?.(task);
    if (on) aside.set(task, page);
    else {
      if (hold) lifted = { task, page: aside.get(task) };
      aside.delete(task);
    }
    if (task !== viewing) return true;
    if (on && typingIn(shown)) document.activeElement.blur();
    shown = toShow(task);
    render(fromButton);
    return true;
  },
  address,
  holder,
  tellHolder,
  // Whether a name ends like a site's: nytimes.com does, budget.xlsx doesn't.
  knownSite(name) {
    try {
      return Services.eTLD.hasKnownPublicSuffixFromHost(name);
    } catch {
      return false;
    }
  },
  // The UI opens a task, or closes the one it had, and draws it now. view()
  // follows with its page.
  opens(task) {
    // In a narrow window the page and the words have no columns to be ready.
    opening = matchMedia("(min-width: 900px)").matches ? task : undefined;
    render();
  },
  // Leaves the keyboard where it is: the person chose a task, not its page.
  view(task) {
    viewing = task;
    if (opening !== undefined && now(task) === now(opening)) opening = undefined;
    shown = toShow(task);
    render();
    notices.open(task);
  },
  // The pages opened beside the list become the task's own (`from` is null),
  // or a task that had no session is known by it from now on. A sign-in
  // beside the list stays there.
  adopt(from, task) {
    const stays = b => from === null && !!signInOf(b);
    for (const b of panes.children) {
      if (b.skinkTask === from && !stays(b)) b.skinkTask = task;
    }
    if (front.has(from) && !stays(front.get(from))) {
      front.set(task, front.get(from));
      frontChanged(task);
    }
    front.delete(from);
    const left = lastOf(from);
    if (left) front.set(from, left);
    if (aside.has(from)) {
      aside.set(task, aside.get(from));
      aside.delete(from);
    }
    if (from !== null && trying === from) trying = task;
    if (lifted?.task === from) lifted.task = task;
    if (coming.has(from)) {
      coming.set(task, coming.get(from));
      coming.delete(from);
    }
    if (from !== null) {
      if (viewing === from) viewing = task;
      if (opening === from) opening = task;
    }
    notices.adopt(from, task);
  },
  // Keep the entire task if it has another pane (a popup or sign-in, for example).
  canPutAway(b) {
    const task = b.skinkTask;
    return task && task !== viewing && task !== opening && b !== shown && !b.skinkHeld && !b.skinkCovered &&
      !coming.has(task) && front.get(task) === b && !b.docShellIsActive &&
      ![...panes.children].some(other => other !== b && other.skinkTask === task) &&
      ![...window.PopupNotifications.getNotificationsForBrowser(b)].length && notices.downloadsIdle() && host.taskIdle?.(task);
  },
  closeTask(task) {
    for (const b of [...panes.children].filter(b => b.skinkTask === task)) {
      host.close(String(b.browserId));
    }
    front.delete(task);
    aside.delete(task);
    if (coming.delete(task)) render();
    notices.close(task);
  },
  async open(url, { window: newWindow } = {}) {
    host.setAside(viewing, false);
    const b = create();
    b.fixupAndLoadURIString(url, { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}) });
    if (newWindow || !shown) {
      show(b);
    } else {
      render();
    }
    return b;
  },
  focus(id) {
    const b = host.find(id);
    host.setAside(b.skinkTask, false);
    show(b);
    window.focus();
    return b;
  },
  // Keeps where a page goes to itself, while it isn't known whether there is
  // anything there. The function it returns ends that: with true the page on
  // show there counts as its task's, otherwise the one before still does. A
  // later hold on the same page takes over from this one. `covers`: what the
  // pane goes through meanwhile isn't shown, as above.
  hold(b, { covers = false } = {}) {
    const held = (b.skinkHeld = { covers });
    if (covers && isBlank(b)) cover(b);
    return async good => {
      if (b.skinkHeld !== held) return;
      if (good && b.skinkCovered) {
        // Loaded isn't painted yet. One that never paints is shown all the same.
        await Promise.race([showOncePainted(b), new Promise(done => setTimeout(done, 1000))]);
        if (b.skinkHeld !== held) return;
      }
      b.skinkHeld = null;
      if (good) landed(b, b.currentURI);
      uncover(b);
      b.skinkPicture = b.skinkPictureOf = null;
    };
  },
  // Opens a sign-in page over what's on show. The function it returns closes it,
  // and all that came of it. Only closing the last page independently cancels.
  openSignIn(url, cancel) {
    const signIn = { signIn: true, cancel };
    const b = create({ signIn });
    b.fixupAndLoadURIString(url, { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}) });
    show(b);
    // The question it came from may still be closing. Nothing else can have the
    // keyboard until then, and it goes back to Skink's own box: a password
    // typed there would become a task.
    document.querySelector("dialog:modal")?.addEventListener("close", () => {
      if (signInOf(shown) === signIn) shown.focus();
    }, { once: true });
    return () => {
      signIn.cancel = null;
      for (const page of [...panes.children].filter(p => p.skinkHeld === signIn)) host.close(String(page.browserId));
    };
  },
  // Skink is opening a page for a task: its place opens now and stays until noneComing().
  expect(task, uri) {
    coming.set(task, uri);
    render();
  },
  noneComing(task) {
    if (coming.delete(task)) render();
  },
  // Keeps how a pane looks now, for while the next page isn't ready to be seen.
  async picture(b) {
    if (b !== shown || b.skinkCovered || isBlank(b)) return;
    const page = b.browsingContext?.currentWindowGlobal;
    const of = b.currentURI;
    try {
      // A page that's stuck can't be drawn, and mustn't hold up the next one.
      let late = false;
      const drawn = page.drawSnapshot(null, window.devicePixelRatio, "white");
      const timer = new Promise(done => setTimeout(done, 1000)).then(() => {
        late = true;
      });
      drawn.then(bitmap => late && bitmap.close(), () => {});
      const bitmap = await Promise.race([drawn, timer]);
      if (!bitmap) return;
      if (b.browsingContext?.currentWindowGlobal !== page) return bitmap.close();
      const canvas = document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext("bitmaprenderer").transferFromImageBitmap(bitmap);
      b.skinkPicture = canvas;
      b.skinkPictureOf = of;
    } catch {
      // The empty mat stands in for it.
    }
  },
  // The agent's page comes to the front of the panes, without raising the window.
  reveal(b) {
    if (b?.isConnected && shown !== b) {
      show(b);
    }
  },
  // `failed`: nothing was there, and Skink may try another. Anyone else who
  // closes a task's last page closes its place too.
  close(id, { failed = false, putAway = false } = {}) {
    const b = host.find(id);
    if (b.skinkChat) {
      b.skinkChat.stop();
      b.skinkChat.browser = null;
      b.skinkChat.event("closed");
      b.skinkChat = null;
    }
    const typing = shown === b && typingIn(b);
    const back = sameTaskPane(b, b.skinkPopupBack);
    discard(b);
    const wasFront = front.get(b.skinkTask) === b;
    if (wasFront) {
      const next = back ?? lastOf(b.skinkTask);
      if (next) front.set(b.skinkTask, next);
      else front.delete(b.skinkTask);
    }
    // One behind a page that hasn't loaded yet is still the one last reported.
    if (!putAway && (wasFront || b.skinkAddress)) frontChanged(b.skinkTask, true);
    if (!failed && !putAway && !lastOf(b.skinkTask)) {
      aside.delete(b.skinkTask);
      if (lifted?.task === b.skinkTask) lifted = null;
    }
    if (shown === b) shown = toShow(viewing);
    if (!failed && !lastOf(b.skinkTask)) coming.delete(b.skinkTask);
    render();
    if (typing) shown?.focus();
    const signIn = signInOf(b);
    if (signIn?.cancel && ![...panes.children].some(p => p.skinkHeld === signIn)) signIn.cancel();
  },
};
window.skinkPaneHost = host;

function sameTaskPane(browser, other) {
  return other?.isConnected && other.skinkTask === browser.skinkTask ? other : null;
}

function popupStep(browser, forward) {
  if (!forward) return sameTaskPane(browser, browser.skinkPopupBack);
  const next = browser.skinkPopupForward;
  return next && next.index === browser.browsingContext?.sessionHistory?.index
    ? sameTaskPane(browser, next.browser) : null;
}

// Forward can return to the popup from this history entry, unless a new
// navigation forks history. Don't close that live window behind the site's back.
function rememberPopup(opener, popup) {
  const history = opener.browsingContext?.sessionHistory;
  if (!history) return;
  if (!opener.skinkPopupHistory) {
    opener.skinkPopupHistory = {
      QueryInterface: ChromeUtils.generateQI(["nsISHistoryListener", "nsISupportsWeakReference"]),
      OnHistoryNewEntry() { opener.skinkPopupForward = null; },
      OnHistoryReload() { return true; },
      OnHistoryGotoIndex() {},
      OnHistoryPurge() { opener.skinkPopupForward = null; },
      OnHistoryTruncate() {},
      OnHistoryReplaceEntry() { opener.skinkPopupForward = null; },
      OnDocumentViewerEvicted() {},
      OnHistoryCommit() {},
      OnEntryUpdated() {},
    };
    history.addSHistoryListener(opener.skinkPopupHistory);
  }
  opener.skinkPopupForward = { browser: popup, index: history.index };
}

// These controls are for the page on show. A stale context menu must not
// navigate a hidden page or one from another task.
function canNavigate(forward, browser = shown) {
  return !!browser && browser === shown && !browser.skinkCovered
    && (nativeHistory(browser, forward) || !!popupStep(browser, forward));
}

function nativeHistory(browser, forward) {
  return forward ? browser.canGoForward : browser.canGoBackIgnoringUserInteraction;
}

function navigateHistory(forward, browser = shown) {
  if (!canNavigate(forward, browser)) return;
  const direction = forward ? "forward" : "back";
  // Walk native Back entries first. At the opener entry, Forward returns to
  // the live popup instead of loading an older native Forward entry.
  const other = forward || !nativeHistory(browser, false) ? popupStep(browser, forward) : null;
  if (other) {
    if (!forward) rememberPopup(other, browser);
    SkinkAgent.userInput(other, direction);
    show(other, { pauseCovered: true });
    return;
  }
  // The person may never have clicked a page Skink opened. Walk one entry anyway.
  SkinkAgent.userInput(browser, direction);
  SkinkAgent.localAddresses.moving(browser);
  if (forward) browser.goForward(false);
  else browser.goBack(false);
}

// Like Find, leave the shortcut to the page first (e.g. indent in an editor).
const historyKeys = document.createXULElement("keyset");
for (const bracket of ["[", "]"]) {
  const key = document.createXULElement("key");
  key.setAttribute("key", bracket);
  key.setAttribute("modifiers", "accel");
  key.setAttribute("reserved", "false");
  key.addEventListener("command", () => {
    if (document.querySelector("dialog:modal") || signInOf(shown)) return;
    if (document.querySelector(".skink-page-back")) navigateHistory(bracket === "]");
  });
  historyKeys.append(key);
}
document.documentElement.append(historyKeys);
// Firefox's own "Learn more" links, as on the warning in a sign-in form that
// isn't encrypted. They open like any other page, beside the task on show.
window.openTrustedLinkIn = url => { host.open(url, { window: true }); };
SkinkAgent.useHost(host);

// A page's process died: put a fresh pane in its place, reload the page
// once, and say so. Unlike app.mjs, the new shell's chat is the React
// root (#root), not a <browser>, so there is no chat special case here.
window.addEventListener("oop-browser-crashed", e => {
  const old = e.target;
  if (!panes.contains(old)) {
    return;
  }
  const url = old.currentURI?.spec;
  const fresh = old.skinkChat ? host.createPane(old.skinkChat) : create({ task: old.skinkTask, signIn: signInOf(old) });
  if (old.skinkChat) {
    old.skinkChat.stop();
    old.skinkChat.browser = fresh;
    old.skinkChat = null;
  }
  panes.insertBefore(fresh, old);
  fresh.skinkPopupBack = old.skinkPopupBack;
  for (const b of panes.children) {
    if (b.skinkPopupBack === old) b.skinkPopupBack = fresh;
    if (b.skinkPopupForward?.browser === old) b.skinkPopupForward.browser = fresh;
  }
  const wasShown = shown === old;
  if (front.get(old.skinkTask) === old) front.set(old.skinkTask, fresh);
  if (aside.get(old.skinkTask) === old) aside.set(old.skinkTask, fresh);
  discard(old);
  if (SkinkAgent.current === old) {
    SkinkAgent.current = fresh;
  }
  if (!old.skinkReloadedAfterCrash) {
    fresh.skinkReloadedAfterCrash = true;
    SkinkAgent.localAddresses.crashed(old, fresh, url);
    fresh.fixupAndLoadURIString(url, { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}) });
  }
  wasShown ? show(fresh) : render();
  const reloaded = !!fresh.skinkReloadedAfterCrash;
  let name = "This page";
  try {
    name = Services.io.newURI(url).displayHost || name;
  } catch (e) {
    // An address with no host, such as about:blank.
  }
  notices.add({ task: fresh.skinkTask, name, text: reloaded ? "stopped working, so Skink reloaded it." : "stopped working.", failed: !reloaded });
}, true);

// --- The overlay-stacking demonstration ---------------------------------
// Proof-of-architecture scaffolding for this issue's rendered check, not
// the final design: nothing in the real UI calls this, and it's reachable
// only from chrome JS (which is exactly what the Marionette check uses).
// It proves two different ways a chrome-level UI surface stacks over a
// sibling page <browser> in this layout: the browser's native top layer
// (dialog, popover) and ordinary paint-order stacking with a z-index
// above #panes (dropdown, toast). Each call shows one instance, replacing
// whichever overlay (of any kind) was shown before.
const OVERLAY_IDS = {
  dialog: "shell-overlay-dialog",
  dropdown: "shell-overlay-dropdown",
  popover: "shell-overlay-popover",
  toast: "shell-overlay-toast",
  tooltip: "shell-overlay-tooltip",
};
let overlayShown = null;

// Anchored over wherever a page pane currently is, offset from its
// center so the overlay overlaps the pane without sitting exactly on top
// of it (the overlap-but-not-identical case the rendered check exercises).
function overlayAnchor() {
  const r = panes.getBoundingClientRect();
  return { left: r.left + r.width * 0.3, top: r.top + r.height * 0.3 };
}

// A small marker inside #root (the list column), created here (chrome JS)
// rather than from the React bundle, so the tooltip demo below has a real
// "anchor element inside #root" to sit near, the way a real tooltip would
// anchor to a list control. Appended once, lazily: by the time anything
// calls tooltip() the bundle's one-shot render into #root has long
// settled, so adding a sibling child here doesn't race React's own commit.
const root = document.getElementById("root");
function rootAnchor() {
  let anchor = document.getElementById("shell-tooltip-anchor");
  if (!anchor) {
    anchor = html("div");
    anchor.id = "shell-tooltip-anchor";
    anchor.style.cssText = "position:absolute;right:0;top:50%;width:1px;height:1px;";
    root.append(anchor);
  }
  return anchor;
}

function hideOverlay() {
  if (!overlayShown) {
    return;
  }
  const el = document.getElementById(overlayShown);
  overlayShown = null;
  if (!el) {
    return;
  }
  if (el.localName === "dialog" && el.open) {
    el.close();
  }
  if (el.hasAttribute("popover") && el.matches(":popover-open")) {
    el.hidePopover();
  }
  el.remove();
}

function html(name) {
  return document.createElementNS("http://www.w3.org/1999/xhtml", name);
}

window.skinkShellOverlayDemo = {
  // The browser's native top layer: always above every other box in the
  // window, whatever its DOM position or z-index.
  dialog() {
    hideOverlay();
    const d = html("dialog");
    d.id = OVERLAY_IDS.dialog;
    d.style.cssText = "width:260px;height:160px;font:16px system-ui;background:#1976d2;color:#fff;";
    d.textContent = "Shell overlay: dialog";
    document.documentElement.append(d);
    d.showModal();
    overlayShown = OVERLAY_IDS.dialog;
  },
  // Also the native top layer, but anchored near (not exactly on) a
  // point over the panes area, rather than centered by the UA.
  popover() {
    hideOverlay();
    const { left, top } = overlayAnchor();
    const d = html("div");
    d.id = OVERLAY_IDS.popover;
    d.setAttribute("popover", "auto");
    d.style.cssText = `position:fixed;left:${left + 40}px;top:${top + 40}px;margin:0;width:220px;height:140px;font:16px system-ui;background:#9c27b0;color:#fff;border:1px solid #000;`;
    d.textContent = "Shell overlay: popover";
    document.documentElement.append(d);
    d.showPopover();
    overlayShown = OVERLAY_IDS.popover;
  },
  // Ordinary stacking order, no top layer: proves a plain z-index above
  // #panes wins over a sibling remote <browser>, which the old UI's
  // syncPageArea() (app.mjs) could never do from inside the chat's own
  // content document.
  dropdown() {
    hideOverlay();
    const { left, top } = overlayAnchor();
    const d = html("div");
    d.id = OVERLAY_IDS.dropdown;
    d.style.cssText = `position:fixed;left:${left}px;top:${top}px;z-index:1000;width:220px;height:140px;font:16px system-ui;background:#ffeb3b;color:#000;border:1px solid #000;`;
    d.textContent = "Shell overlay: dropdown";
    document.documentElement.append(d);
    overlayShown = OVERLAY_IDS.dropdown;
  },
  toast() {
    hideOverlay();
    const { left, top } = overlayAnchor();
    const d = html("div");
    d.id = OVERLAY_IDS.toast;
    d.style.cssText = `position:fixed;left:${left}px;top:${top}px;z-index:1000;width:220px;height:100px;font:16px system-ui;background:#4caf50;color:#000;border:1px solid #000;`;
    d.textContent = "Shell overlay: toast";
    document.documentElement.append(d);
    overlayShown = OVERLAY_IDS.toast;
  },
  // Ordinary stacking order, no top layer, like dropdown/toast, but
  // anchored to an element inside #root near its own right edge so the
  // tooltip extends out of the chat column into the page beside it. This
  // is the exact shape of the old UI's tooltip bug (a chat tooltip drawn under the
  // page beside it, because nothing inside the chat's own content could
  // ever paint over a sibling <browser>); this shell's chrome-level
  // z-index fixes it architecturally.
  tooltip() {
    hideOverlay();
    const r = rootAnchor().getBoundingClientRect();
    const d = html("div");
    d.id = OVERLAY_IDS.tooltip;
    d.setAttribute("role", "tooltip");
    d.style.cssText = `position:fixed;left:${r.left - 160}px;top:${r.top - 20}px;z-index:1000;width:220px;height:60px;font:14px system-ui;background:#ff5722;color:#fff;border:1px solid #000;`;
    d.textContent = "Shell overlay: tooltip";
    document.documentElement.append(d);
    overlayShown = OVERLAY_IDS.tooltip;
  },
  hide: hideOverlay,
};

window.addEventListener("unload", hideOverlay, { once: true });
