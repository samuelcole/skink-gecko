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
    SkinkAgent: "resource:///actors/SkinkAgent.sys.mjs",
    clearInterval: "resource://gre/modules/Timer.sys.mjs",
    clearTimeout: "resource://gre/modules/Timer.sys.mjs",
    setInterval: "resource://gre/modules/Timer.sys.mjs",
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

// The sites the person visits, behind skink.ui.visits. A visit counts once a
// page they opened, or used by hand, has been in front for 30 seconds. It's
// remembered only while the browser's own history has it, so a private window, a
// page that never loaded and a history that's switched off leave nothing, nor does
// a page opened before memory was on and working, however long it stays, and
// clearing the history clears these too. The history also keeps an error page
// that a site sent. Only a site's first visit of a day is kept: if the person
// deletes that one from the history, a later one that day goes from here too.
//
// ask(params) asks the agent (skink/visits), and gives null if it can't answer.
// watching() is since when memory has been on and working, or 0. Returns what
// compares the agent's visits with the history, for when an agent starts.
const STAY_MS = 30000;
const LOOK_MS = 5000;

async function inHistory(db, { site, at }) {
  const { protocol, host } = new URL(site);
  const rows = await db.executeCached(`SELECT 1 FROM moz_origins o JOIN moz_places h ON h.origin_id = o.id
    JOIN moz_historyvisits v ON v.place_id = h.id
    WHERE o.prefix = :prefix AND o.host = :host AND v.visit_date >= :at AND v.visit_date < :at + 1000 LIMIT 1`,
    { prefix: protocol + "//", host, at: at * 1000 });
  return !!rows.length;
}

export function rememberVisits(window, { ask, watching }) {
  let stay = null; // the page in front: { browser, site, since, told }
  const refused = new Map(); // each site's visit that the agent said no to
  const site = browser => {
    const uri = browser?.currentURI;
    return uri && (uri.schemeIs("https") || uri.schemeIs("http")) ? new URL(uri.spec).origin : null;
  };

  async function look() {
    if (!Services.prefs.getBoolPref("skink.ui.visits", false) || !watching()) return void (stay = null);
    const browser = window.skinkPaneHost?.selected();
    const now = site(browser);
    if (!now || !browser.docShellIsActive || browser.skinkHeld?.signIn || browser.browsingContext?.usePrivateBrowsing ||
        window.windowState === window.STATE_MINIMIZED) return void (stay = null);
    if (stay?.browser !== browser || stay.site !== now) stay = { browser, site: now, since: Date.now(), told: false };
    // What Skink opened is no visit of theirs, unless they used it.
    if (stay.told || Date.now() - stay.since < STAY_MS || !lazy.SkinkAgent.localAddresses.persons(browser, true)) return;
    const current = stay;
    current.told = true;
    const page = await lazy.PlacesUtils.history.fetch(browser.currentURI.spec, { includeVisits: true });
    const at = page?.visits?.[0]?.date.getTime();
    const since = watching();
    // Looked at again: they can go on to another page of the same site.
    if (!since || at < since || at === refused.get(now)) return void (current.told = false);
    // The history can be a moment late, and the agent can be away.
    const answer = at ? await ask({ action: "visit", site: now, at }) : null;
    if (answer?.kept) {
      // It may have been cleared while the agent was being told.
      await compare();
      return;
    }
    // The agent said no: it isn't asked about this visit again.
    current.told = false;
    if (answer) refused.set(now, at);
  }

  // One at a time. Asked for again meanwhile, it looks once more.
  let comparing = null, again = false;
  function compare() {
    again = true;
    return comparing ??= (async () => {
      try {
        while (again) {
          again = false;
          const kept = await ask({ action: "list" });
          if (!kept) return;
          const db = kept.visits.length ? await lazy.PlacesUtils.promiseDBConnection() : null;
          const gone = [];
          for (const visit of kept.visits) if (!await inHistory(db, visit)) gone.push(visit);
          await ask({ action: "remove", visits: gone });
        }
      } finally {
        comparing = null;
      }
    })();
  }

  const safely = work => () => work().catch(error => console.error("Skink: visits", error?.name));
  const timer = lazy.setInterval(safely(look), LOOK_MS);
  const cleared = safely(compare);
  const events = ["history-cleared", "page-removed"];
  lazy.PlacesUtils.observers.addListener(events, cleared);
  window.addEventListener("unload", () => {
    lazy.clearInterval(timer);
    lazy.PlacesUtils.observers.removeListener(events, cleared);
  }, { once: true });
  return cleared;
}
