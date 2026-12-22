/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Path 1: the pane host for Skink's own Gecko window.
import { installVoice } from "./voice.mjs";
import { installMeeting } from "./meeting.mjs";
import { installDictation } from "./dictation.mjs";
import { installContextMenu } from "chrome://browser/content/skink/contextmenu.mjs";
import { installFullScreen } from "chrome://browser/content/skink/fullscreen.mjs";
const { SkinkAgent } = ChromeUtils.importESModule("resource:///actors/SkinkAgent.sys.mjs");
const { AppConstants } = ChromeUtils.importESModule("resource://gre/modules/AppConstants.sys.mjs");
const { startUpdates } = ChromeUtils.importESModule("resource:///actors/SkinkUpdate.sys.mjs");
startUpdates();

const panes = document.getElementById("panes");
const strip = document.getElementById("strip");
const pageArea = document.getElementById("pagearea");
let shown = null;
let tabContainer = null;

const findbar = document.getElementById("findbar");

function show(browser) {
  for (const b of panes.children) {
    const on = b === browser;
    b.style.visibility = on ? "visible" : "hidden";
    // Gecko throttles and stops painting a pane that isn't showing, as for a background tab.
    b.docShellIsActive = on;
    b.renderLayers = on;
  }
  if (shown !== browser) {
    shown = browser;
    // PopupNotifications hides one pane's prompts and shows another's on this event.
    tabContainer?.dispatchEvent(new Event("TabSelect"));
  }
  if (browser) {
    findbar.browser = browser;
    browser.focus();
  }
  render();
  browser?.skinkChat?.offerPermissions();
}
// The pane's site from Gecko's navigation state: a page controls its title, never this.
function identity(browser) {
  const uri = browser.currentURI;
  if (!uri) {
    return null;
  }
  // As webrtcUI's sharing indicator does; displayHost throws for a URI with no host.
  let host;
  try {
    host = uri.displayHost;
  } catch (e) {
    host = null;
  }
  return { secure: uri.schemeIs("https"), host: host || uri.displaySpec };
}
// The page area shows only while a page is open; with none, the chat is the whole window.
function syncPageArea() {
  const any = panes.children.length > 0;
  const slot = shown?.skinkChat?.placement;
  pageArea.hidden = !any || (!!shown?.skinkChat && !slot);
  strip.hidden = !!shown?.skinkChat;
  document.documentElement.toggleAttribute("pages", any && !shown?.skinkChat);
  // Take the overlay out of the flex row before measuring the chat.
  pageArea.style.cssText = slot ? "position:fixed" : "";
  if (slot) {
    const chat = document.getElementById("chat").getBoundingClientRect();
    const left = Math.max(0, slot.left), top = Math.max(0, slot.top);
    const width = Math.min(slot.width, chat.width - left);
    const height = Math.min(slot.height, chat.height - top);
    pageArea.hidden = width <= 0 || height <= 0;
    pageArea.style.cssText = `position:fixed;z-index:1;overflow:hidden;left:${chat.left + left}px;top:${chat.top + top}px;width:${width}px;height:${height}px`;
  }
}
let scrolledTo = null;
function render() {
  syncPageArea();
  strip.replaceChildren(...[...panes.children].map(b => {
    const t = document.createElement("button");
    if (b === shown) {
      t.setAttribute("aria-current", "true");
    }
    const webRTC = b.sharingState?.webRTC;
    const id = identity(b);
    const title = b.contentTitle || "";
    const host = document.createElement("span");
    host.className = "host";
    const rest = document.createElement("span");
    rest.className = "title";
    if (!id || (id.host == "about:blank" && !title)) {
      host.textContent = "New tab";
    } else {
      // The site never shrinks; only the page's own title is cut short, so a title can't hide where the page is from.
      host.textContent = (id.secure ? "\u{1F512} " : "") + id.host;
      rest.textContent = title && title !== id.host ? "\u2014 " + title : "";
    }
    if (webRTC?.sharing && !webRTC.paused) {
      host.textContent = "● " + host.textContent;
    }
    t.title = [host.textContent, title].filter(Boolean).join(" \u2014 ");
    t.append(host, rest);
    t.onclick = () => show(b);
    return t;
  }));
  // Bring a newly shown pane's label into view once, without fighting the user's own scrolling.
  if (shown && scrolledTo !== shown) {
    scrolledTo = shown;
    strip.children[[...panes.children].indexOf(shown)]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}
// Attributes Firefox's tabs carry, so Firefox's own page features find their way back here.
const PANE_ATTRS = {
  type: "content", remote: "true", maychangeremoteness: "true", messagemanagergroup: "browsers",
  manualactiveness: "true", tooltip: "aHTMLTooltip", contextmenu: "contentAreaContextMenu",
  autocompletepopup: "PopupAutoComplete", flex: "1",
};
function create({ openWindowInfo, name, remoteType } = {}) {
  const b = document.createXULElement("browser");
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
  // Shown before the pane joins the window, so it lays out from the start.
  pageArea.hidden = false;
  // A new pane stays hidden until show() picks it, or one opened in the
  // background would cover the current page while the strip marks another.
  b.style.visibility = "hidden";
  panes.append(b);
  b.addEventListener("pagetitlechanged", render);
  return b;
}

// window.open and target=_blank: open a pane in this window, never a Firefox window.
Services.prefs.getDefaultBranch("").setIntPref("browser.link.open_newwindow.restriction", 0);
Services.prefs.getDefaultBranch("").setBoolPref("print.prefer_system_dialog", true);
window.browserDOMWindow = {
  QueryInterface: ChromeUtils.generateQI(["nsIBrowserDOMWindow"]),
  openURI(uri, openWindowInfo, where, flags, triggeringPrincipal) {
    const b = create();
    b.fixupAndLoadURIString(uri.spec, { triggeringPrincipal });
    show(b);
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
    const b = create({ openWindowInfo: params.openWindowInfo, name, remoteType: params.openerBrowser?.remoteType });
    if (where != Ci.nsIBrowserDOMWindow.OPEN_NEWTAB_BACKGROUND) {
      show(b);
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
// A page's window.close() (a sign-in popup finishing, say) closes its pane.
window.addEventListener("DOMWindowClose", e => {
  const b = [...panes.children].find(p => p == e.target || p.browsingContext == e.target?.browsingContext);
  if (b) {
    e.preventDefault();
    host.close(String(b.browserId));
  }
}, true);

const host = {
  detached(session) {
    return [...panes.children].find(b => b.offlineSession === session);
  },
  detach(browser, session) {
    browser.offlineSession = session;
    render();
  },
  createPane(chat) {
    const b = create();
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
    else if (b === shown) syncPageArea();
  },
  list: () => [...panes.children].map(b => ({ tab: String(b.browserId), url: b.currentURI?.spec, title: b.contentTitle })),
  find: id => [...panes.children].find(b => String(b.browserId) === String(id)),
  selected: () => shown,
  async open(url, { window: newWindow }) {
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
    show(b);
    window.focus();
    return b;
  },
  // The agent's page comes to the front of the panes, without raising the window.
  reveal(b) {
    if (b?.isConnected && shown !== b) {
      show(b);
    }
  },
  close(id) {
    const b = host.find(id);
    if (b.skinkChat) {
      b.skinkChat.stop();
      b.skinkChat.browser = null;
      b.skinkChat.event("closed");
      b.skinkChat = null;
    }
    b.remove();
    if (shown === b) {
      show(panes.lastElementChild);
    }
    render();
  },
};
window.skinkPaneHost = host;
SkinkAgent.useHost(host);

installContextMenu(window, {
  openPane(url, triggeringPrincipal) {
    const b = create();
    b.fixupAndLoadURIString(url, { triggeringPrincipal });
    show(b);
  },
});

// A page's process died: put a fresh pane in its place, reload the page once, and say so.
window.addEventListener("oop-browser-crashed", e => {
  const old = e.target;
  if (old === document.getElementById("chat")) {
    const retry = !old.skinkReloadedAfterCrash;
    if (retry) {
      old.remove();
      createChat().skinkReloadedAfterCrash = true;
    }
    SkinkAgent.emit({ text: retry ? "Skink reloaded the chat after a crash." : "Restart Skink to reopen the chat." });
    return;
  }
  if (!panes.contains(old)) {
    return;
  }
  const url = old.currentURI?.spec;
  const fresh = old.skinkChat ? host.createPane(old.skinkChat) : create();
  if (old.skinkChat) {
    old.skinkChat.stop();
    old.skinkChat.browser = fresh;
    old.skinkChat = null;
  }
  panes.insertBefore(fresh, old);
  const wasShown = shown === old;
  old.remove();
  if (SkinkAgent.current === old) {
    SkinkAgent.current = fresh;
  }
  if (!old.skinkReloadedAfterCrash) {
    fresh.skinkReloadedAfterCrash = true;
    fresh.fixupAndLoadURIString(url, { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}) });
  }
  wasShown ? show(fresh) : render();
  SkinkAgent.emit({ type: "error", text: `The page ${url} stopped working${fresh.skinkReloadedAfterCrash ? ", so Skink reloaded it" : ""}.` });
}, true);

// Permission prompts (location, camera, notifications, saving passwords, ...) are
// Firefox's own PopupNotifications. They need a tab browser to follow: this is the
// part of one they use, with panes as tabs.
tabContainer = new EventTarget();
const paneTabs = new WeakMap();
const skinkTabs = {
  documentGlobal: window,
  tabContainer,
  tabpanels: panes,
  // Events from the pane browsers (XULFrameLoaderCreated and the like) bubble to the panes, as they bubble to Firefox's tab browser.
  addEventListener: (...args) => panes.addEventListener(...args),
  removeEventListener: (...args) => panes.removeEventListener(...args),
  get selectedBrowser() {
    const chat = document.getElementById("chat");
    return document.activeElement === chat ? chat : shown || chat;
  },
  get selectedTab() {
    strip.linkedBrowser = this.selectedBrowser;
    return strip;
  },
  // Firefox's page actors (favicons, busy state) mark up a tab per browser; Skink keeps a hidden one per pane.
  getTabForBrowser(b) {
    if (b !== document.getElementById("chat") && !panes.contains(b)) {
      return null;
    }
    let tab = paneTabs.get(b);
    if (!tab) {
      tab = document.createXULElement("box");
      tab.linkedBrowser = b;
      paneTabs.set(b, tab);
    }
    return tab;
  },
  getBrowserForTab: tab => tab.linkedBrowser,
  // Camera, microphone or screen in use: mark the pane, as Firefox marks its tab.
  updateBrowserSharing(b, state) {
    b.sharingState = Object.assign(b.sharingState ?? {}, state);
    render();
  },
  getCachedFindBar: () => findbar,
  setIcon(tab, iconURL) {
    tab.setAttribute("image", iconURL ?? "");
  },
};
const { PopupNotifications } = ChromeUtils.importESModule("resource://gre/modules/PopupNotifications.sys.mjs");
window.PopupNotifications = new PopupNotifications(
  skinkTabs,
  document.getElementById("notification-popup"),
  document.getElementById("notification-popup-box"),
  { getVisibleAnchorElement: () => strip }
);
// Firefox's small hints ("Password saved" and the like), which this window
// doesn't show. Save and Update show theirs before they save, so without this
// the prompt closed and nothing was saved.
window.ConfirmationHint = { show() {} };
installFullScreen(window, { tabs: skinkTabs });

// Downloads save to the user's download folder; the chat says what arrived, where Firefox would open its downloads panel.
const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
const reported = new WeakSet();
Downloads.getList(Downloads.ALL).then(list => list.addView({
  onDownloadChanged(d) {
    if (!d.stopped || reported.has(d)) {
      return;
    }
    reported.add(d);
    const name = PathUtils.filename(d.target.path);
    SkinkAgent.emit(d.succeeded
      ? { type: "note", text: `Downloaded ${name} to ${PathUtils.parent(d.target.path)}.` }
      : { type: "error", text: `The download of ${name} ${d.canceled ? "was canceled" : "failed"}.` });
  },
}));
window.addEventListener("keydown", e => {
  // Find in the page: Cmd+F on macOS, Ctrl+F elsewhere.
  if ((AppConstants.platform == "macosx" ? e.metaKey : e.ctrlKey) && e.key == "f" && shown) {
    e.preventDefault();
    findbar.onFindCommand();
  }
});
function showNotice({ text }) {
  const notice = document.getElementById("notice");
  notice.textContent = text;
  notice.hidden = false;
  setTimeout(() => { if (notice.textContent === text) notice.hidden = true; }, 8000);
}
SkinkAgent.views.add(showNotice);
window.addEventListener("unload", () => SkinkAgent.views.delete(showNotice), { once: true });

if (!SkinkAgent.uiRegistered) {
  ChromeUtils.registerWindowActor("SkinkUI", {
    parent: { esModuleURI: "resource:///actors/SkinkUIParent.sys.mjs" },
    child: {
      esModuleURI: "resource:///actors/SkinkUIChild.sys.mjs",
      events: { SkinkRequest: { wantUntrusted: true, capture: true }, pagehide: {} },
    },
    messageManagerGroups: ["skink-ui"],
    safeForUntrustedWebProcess: true,
  });
  SkinkAgent.uiRegistered = true;
}
function createChat() {
  const chat = document.createXULElement("browser");
  chat.id = "chat";
  chat.setAttribute("type", "content");
  chat.setAttribute("remote", "true");
  chat.setAttribute("messagemanagergroup", "skink-ui");
  chat.setAttribute("src", "resource://skink-ui/index.html");
  pageArea.before(chat);
  return chat;
}
const modelButton = document.getElementById("model-file");
if (Services.prefs.getStringPref("skink.agent.model", "") === "--codex")
  Services.prefs.clearUserPref("skink.agent.model");
const modelPath = Services.prefs.getStringPref("skink.agent.model", "");
async function switchProvider(source) {
  modelButton.disabled = true;
  const chat = document.getElementById("chat");
  await chat.browsingContext.currentWindowGlobal.getActor("SkinkUI").prepareReload();
  Services.prefs.setStringPref("skink.agent.model", source);
  window.location.reload();
  return true;
}

const voiceEnabled = modelPath && PathUtils.isAbsolute(modelPath) &&
  await IOUtils.exists(PathUtils.join(Services.dirsvc.get("GreD", Ci.nsIFile).path, "bin", "parakeet", "recognize"));
if (voiceEnabled) {
  installVoice(host, window);
  installDictation(window, host);
  installMeeting(window);
} else {
  document.getElementById("voice").style.display = "none";
}
if (modelPath) {
  const name = modelPath === "--chatgpt" ? "ChatGPT" :
    modelPath === "--gateway" ? "Otari" :
    PathUtils.filename(modelPath).startsWith("NVIDIA-Nemotron-3.5-Bolt-") ? "Nemotron 3.5" : PathUtils.filename(modelPath);
  modelButton.title = "Manage providers and choose the default for new chats";
  modelButton.textContent = "Default · " + name + " · Manage providers…";
  modelButton.addEventListener("click", () => switchProvider(""));
} else {
  document.getElementById("local-options").style.display = "none";
}

window.skinkChooseProvider = switchProvider;
createChat();
// Chat and page can both be visible. Follow keyboard focus for permission prompts.
window.addEventListener("focus", event => {
  if (event.target === shown || event.target === document.getElementById("chat"))
    tabContainer.dispatchEvent(new Event("TabSelect"));
}, true);
setInterval(render, 1000);
