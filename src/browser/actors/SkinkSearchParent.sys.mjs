/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Learns where a site's own search is, from one the person makes by hand: the
// words they searched for turn up in the address of the page that answers.
//
// The words come here, are compared with that address, and are dropped within
// 30 seconds. They're never saved, logged or sent on: the agent gets the site,
// the path and the name of the part that held them (skink/site-guides). It
// checks those again.
//
// A site on a home or office network, a private window, a page that failed and
// anything a page or Skink does by itself teach nothing.

const lazy = {};
if (globalThis.ChromeUtils) {
  ChromeUtils.defineESModuleGetters(lazy, {
    ActorManagerParent: "resource://gre/modules/ActorManagerParent.sys.mjs",
    PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
    clearTimeout: "resource://gre/modules/Timer.sys.mjs",
    setTimeout: "resource://gre/modules/Timer.sys.mjs",
  });
}

const ANSWER_MS = 30000;

const fold = text => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const plain = text => fold(text).normalize("NFKD").replace(/\p{M}/gu, "");
const wordsOf = text => plain(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

function decoded(text) {
  for (let i = 0; i < 3; i++) {
    try {
      const next = decodeURIComponent(text);
      if (next === text) break;
      text = next;
    } catch {
      break;
    }
  }
  return text;
}

// {path, key} if this address is a search for these words, else null. The words
// may be in one part of the address only, or something of them would be kept.
export function searchResultAddress(address, words) {
  const url = new URL(address);
  if (url.protocol !== "https:" || url.username || url.password) return null;
  const wanted = fold(words);
  const keys = [...new Set([...url.searchParams].filter(([, value]) => fold(value) === wanted).map(([key]) => key))];
  if (!wanted || keys.length !== 1 || !/^[A-Za-z_][A-Za-z_-]{0,23}$/.test(keys[0])) return null;
  const typed = wordsOf(words);
  const holds = kept => {
    const parts = wordsOf(kept);
    const together = parts.join("");
    return typed.some(word => parts.includes(word) || (word.length > 2 && together.includes(word)));
  };
  // A page can name its box after what's typed there, so a name that is a piece of
  // a word, or of the words run together, is refused. One letter is let by, for
  // "q". This can't stop a page that disguises one ("xquilt"): it has the words already.
  const cutFrom = kept => {
    const parts = wordsOf(kept);
    return [...parts, parts.join("")].some(part => part.length > 1 && [...typed, typed.join("")].some(word => word.includes(part)));
  };
  const path = decoded(url.pathname);
  // In the path, not even the start of one: "joan" at /jo/search. The agent takes
  // short pieces like that, since /s and /en are common. A box called "q" is no
  // such piece.
  if (holds(path) || holds(keys[0]) || cutFrom(keys[0]) || wordsOf(path).some(part => typed.some(word => word.startsWith(part)))) return null;
  return { path: url.pathname, key: keys[0] };
}

const learners = new WeakMap(); // Skink's window -> what to tell of a search
const waiting = new WeakMap(); // a page's browser -> stops waiting for its answer
let registered = false;

export function learnSearches(window, learn) {
  learners.set(window, learn);
  if (registered) return;
  registered = true;
  lazy.ActorManagerParent.addJSWindowActors({
    SkinkSearch: {
      parent: { esModuleURI: "resource:///actors/SkinkSearchParent.sys.mjs" },
      child: {
        esModuleURI: "resource:///actors/SkinkSearchChild.sys.mjs",
        events: { submit: { capture: true, mozSystemGroup: true } },
      },
      matches: ["https://*/*"],
      messageManagerGroups: ["browsers"],
      enablePreference: "skink.ui.siteGuides",
      safeForUntrustedWebProcess: true,
    },
  });
}

// What Skink learned about a site goes when the person clears that site's data
// or the last of its history, and all of it when they clear everything. A site
// that clears its own data, as some do at sign-out, doesn't do this. Firefox
// clears cookies as it quits, or for a stretch of time, the same way, so those
// don't either. Clearing history does, in both cases.
//
// Firefox can clear data as it quits, or while the agent is away. The names of
// the sites wait in memory only, since they're what the person cleared. A
// preference says that something was still waiting, and then everything goes
// once an agent is there. A window gives remove(what), which says whether it's
// done. what is {host}, {host, under: true} for the addresses under it too, or
// {} for everything.
const CLEARED = "skink.ui.siteGuides.cleared";
const PURGED = "browser:purge-sessionStorage";
const removers = new Set();
let toClear = null;
let looking = 0; // removed pages whose site may have other visits left

export async function removeCleared() {
  for (const what of [...toClear ?? []]) {
    for (const remove of removers) {
      if (!await remove(what).catch(() => false)) continue;
      toClear = toClear.filter(other => other !== what);
      break;
    }
  }
  if (toClear && !toClear.length && !looking) Services.prefs.clearUserPref(CLEARED);
}

function clear(what) {
  toClear = what.host ? [...toClear, what] : [what];
  Services.prefs.setBoolPref(CLEARED, true);
  removeCleared().catch(() => {});
}

async function historyRemoved(events) {
  if (events.some(event => event.type === "history-cleared")) return clear({});
  const hosts = new Set(events.filter(event => event.reason === PlacesVisitRemoved.REASON_DELETED)
    .map(event => URL.parse(event.url)).filter(url => url?.protocol === "https:").map(url => url.host));
  if (!hosts.size) return;
  // Before the wait, in case Skink quits during it.
  looking++;
  Services.prefs.setBoolPref(CLEARED, true);
  for (const host of hosts) {
    let left = []; // with no answer, it goes
    try {
      const db = await lazy.PlacesUtils.promiseDBConnection();
      left = await db.executeCached(`SELECT 1 FROM moz_origins o JOIN moz_places h ON h.origin_id = o.id
        WHERE o.host = :host AND h.last_visit_date NOT NULL LIMIT 1`, { host });
    } catch (error) {
      console.error("Skink: clearing", error?.name);
    }
    if (!left.length) clear({ host });
  }
  looking--;
  await removeCleared();
}

function dataCleared(subject, topic, data) {
  if (!subject) return clear(data ? { host: data, under: true } : {});
  const entry = subject.QueryInterface(Ci.nsIClearBySiteEntry);
  // A person's clearing names no container or partition. Nor does Firefox's own
  // when a site runs short of storage, so that site's notes go too.
  if (entry.patternJSON === "{}") clear({ host: entry.schemelessSite, under: true });
}

export function forgetWhenCleared(window, remove) {
  removers.add(remove);
  window.addEventListener("unload", () => removers.delete(remove), { once: true });
  if (toClear) return;
  toClear = Services.prefs.getBoolPref(CLEARED, false) ? [{}] : [];
  Services.obs.addObserver(dataCleared, PURGED);
  lazy.PlacesUtils.observers.addListener(["history-cleared", "page-removed"], events => {
    historyRemoved(events).catch(error => console.error("Skink: clearing", error?.name));
  });
}

function waitForAnswer(browser, site, words, learn) {
  waiting.get(browser)?.();
  let found = null;
  const look = uri => {
    const at = uri.schemeIs("https") && uri.prePath === site ? searchResultAddress(uri.spec, words) : null;
    found = at && { ...at, address: uri.spec };
  };
  const stop = () => {
    lazy.clearTimeout(timer);
    waiting.delete(browser);
    try {
      browser.removeProgressListener(listener);
    } catch {
      // Its page is gone.
    }
  };
  async function settle() {
    const { path, key, address } = found;
    stop();
    const global = browser.browsingContext?.currentWindowGlobal;
    const served = await global?.getActor("SkinkSearch").sendQuery("SkinkSearch:Served");
    if (served?.fromInternet && served.status >= 200 && served.status < 300 &&
        global === browser.browsingContext?.currentWindowGlobal && global.documentPrincipal.originNoSuffix === site &&
        browser.currentURI.spec === address) {
      learn({ site, path, key });
    }
  }
  const { LOCATION_CHANGE_ERROR_PAGE, LOCATION_CHANGE_SAME_DOCUMENT, STATE_STOP } = Ci.nsIWebProgressListener;
  const listener = {
    QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
    onLocationChange(progress, request, uri, flags) {
      if (!progress.isTopLevel) return;
      if (flags & LOCATION_CHANGE_ERROR_PAGE) return stop();
      look(uri);
      // A page that answers without loading another one.
      if (found && flags & LOCATION_CHANGE_SAME_DOCUMENT) settle().catch(() => {});
    },
    onStateChange(progress, request, flags) {
      if (progress.isTopLevel && flags & STATE_STOP && found) settle().catch(() => {});
    },
  };
  const timer = lazy.setTimeout(stop, ANSWER_MS);
  waiting.set(browser, stop);
  browser.addProgressListener(listener, Ci.nsIWebProgress.NOTIFY_LOCATION | Ci.nsIWebProgress.NOTIFY_STATE_NETWORK);
  // A page's own script runs before this hears of the search, so it may have
  // changed its address already.
  look(browser.currentURI);
  if (found && !browser.webProgress.isLoadingDocument) settle().catch(() => {});
}

export class SkinkSearchParent extends (globalThis.JSWindowActorParent ?? Object) {
  receiveMessage({ name, data }) {
    if (name !== "SkinkSearch:Submitted") return;
    const { browsingContext, manager } = this;
    const browser = browsingContext.embedderElement;
    const learn = browser && learners.get(browser.documentGlobal);
    if (!learn || browsingContext.parent || browsingContext.usePrivateBrowsing ||
        manager !== browsingContext.currentWindowGlobal) return;
    waiting.get(browser)?.();
    const words = data?.words;
    if (typeof words !== "string" || !words || words.length > 200) return;
    const principal = manager.documentPrincipal;
    if (!principal.isContentPrincipal || !principal.schemeIs("https")) return;
    waitForAnswer(browser, principal.originNoSuffix, words, learn);
  }
}
