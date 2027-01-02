/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Page state belongs to the browser host, independently of the React chat.
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
});
const HOLD_MS = 10000;

/** Tabs in normal browser windows (Path 3b). */
const tabbedHost = {
  windows: () => lazy.BrowserWindowTracker.orderedWindows,
  tabs() {
    return this.windows().flatMap(w => w.gBrowser.tabs.map(tab => ({ tab, browser: tab.linkedBrowser, win: w })));
  },
  find(id) {
    return this.tabs().find(t => String(t.browser.browserId) === String(id));
  },
  list() {
    return this.tabs().map(t => ({ tab: String(t.browser.browserId), url: t.browser.currentURI.spec, title: t.tab.label }));
  },
  selected: () => lazy.BrowserWindowTracker.getTopWindow()?.gBrowser.selectedBrowser,
  async open(url, { window: newWindow }) {
    const principal = Services.scriptSecurityManager.createNullPrincipal({});
    if (newWindow || !this.windows().length) {
      const win = lazy.BrowserWindowTracker.openWindow({ args: null });
      await new Promise(r => Services.obs.addObserver(function obs(subject) {
        if (subject == win) {
          Services.obs.removeObserver(obs, "browser-delayed-startup-finished");
          r();
        }
      }, "browser-delayed-startup-finished"));
      const browser = win.gBrowser.selectedBrowser;
      browser.fixupAndLoadURIString(url, { triggeringPrincipal: principal });
      return browser;
    }
    const win = lazy.BrowserWindowTracker.getTopWindow();
    const tab = win.gBrowser.addTab(url, { triggeringPrincipal: principal, inBackground: true });
    return tab.linkedBrowser;
  },
  focus(id) {
    const t = this.find(id);
    t.win.gBrowser.selectedTab = t.tab;
    return t.browser;
  },
  // The agent's page becomes the selected tab, without raising the window.
  reveal(browser) {
    const gBrowser = browser?.ownerGlobal?.gBrowser;
    const tab = gBrowser?.getTabForBrowser(browser);
    if (tab) {
      gBrowser.selectedTab = tab;
    }
  },
  close(id) {
    const t = this.find(id);
    t.win.gBrowser.removeTab(t.tab);
  },
};

// Whether two addresses are of one site: shop.example and search.shop.example.
export function ofOneSite(one, other) {
  const base = uri => {
    try {
      return Services.eTLD.getBaseDomain(uri);
    } catch {
      return uri.asciiHost; // an IP address, or a name with no dot
    }
  };
  return base(one) === base(other);
}

// What Skink opens by itself can be steered by words on a page, so it mustn't
// reach this computer or the local network unless the person gave that address
// in the task, or the page on show is already that site. Firefox lets every
// top-level load through, and only stops pages reaching there from inside.
// What the person opens or clicks themselves is left alone.
const LocalAddresses = {
  loads: new WeakMap(), // browser -> what Skink opened or did there last
  shown: new WeakMap(), // browser -> the local site it shows, with its port
  names: new WeakMap(), // browser -> each name the person gave, and whether it led here at first
  passed: new WeakMap(), // browser -> the local sites it has shown, but for those a page went to by itself

  began: new WeakMap(), // browser -> the last load to begin there, and whether it was the person's

  kept: new WeakMap(), // browser -> the site it can't leave during a search or saved-tool opening

  /** While `open` runs, nothing but the person takes `browser` off this site:
   * a request for a page elsewhere is stopped before it's sent. `theirs`: the
   * person did something there meanwhile, which ended that. `open` is given a
   * function that says so. */
  async keepTo(browser, site, open, { exactOrigin = false } = {}) {
    this.start();
    const rule = { site, exactOrigin, theirs: false };
    this.kept.set(browser, rule);
    try {
      const result = await open(() => rule.theirs);
      return { result, theirs: rule.theirs };
    } finally {
      // A newer search has its own.
      if (this.kept.get(browser) === rule) this.kept.delete(browser);
    }
  },

  /** The person did something in `browser`, so where it goes is up to them. */
  takenOver(browser) {
    const rule = this.kept.get(browser);
    if (rule) rule.theirs = true;
    this.kept.delete(browser);
  },

  /** Before Skink opens `href`, or goes back to it. `given`: the person gave that address. */
  opening(browser, href, given) {
    this.start();
    this.loads.set(browser, { given: given ? Services.io.newURI(href) : null, answered: false, refused: false, acted: Date.now() });
  },
  /** The page in `old` crashed, and Skink opens its address again in `browser`. */
  crashed(old, browser, url) {
    for (const known of [this.passed, this.names]) if (known.has(old)) known.set(browser, known.get(old));
    if (!this.loads.has(old) || !/^https?:/.test(url)) return;
    const uri = Services.io.newURI(url);
    this.opening(browser, uri.spec, this.wasShown(old, uri));
  },
  /** Skink's step back is over. Refused or not, it says nothing of the page that failed. */
  wentBack(browser) {
    const load = this.loads.get(browser);
    if (load) load.refused = false;
  },
  /** "local", "name" for one that no public site can have, or false. */
  refused(browser) {
    return this.loads.get(browser)?.refused ?? false;
  },
  /** Skink does something on a page, whoever opened it. */
  acting(browser) {
    this.loads.set(browser, { given: null, answered: true, refused: false, acted: Date.now() });
  },
  /** Whether the page has tried to go there since this was last asked. */
  stopped(browser) {
    const load = browser && this.loads.get(browser);
    const stopped = !!load?.stopped;
    if (stopped) load.stopped = false;
    return stopped;
  },
  /** Whether it has shown this local site, so that it may go back to it. */
  wasShown(browser, uri) {
    return !!this.passed.get(browser)?.has(uri.asciiHostPort);
  },
  /** Whether it shows a local site that a page went to by itself. */
  strayed(browser, uri) {
    return this.shown.get(browser) === uri.asciiHostPort && !this.wasShown(browser, uri);
  },
  /** A name no public site can have, or a local number: only a local page has it. */
  onlyLocal(uri) {
    return this.isLocal(uri) || !Services.eTLD.hasKnownPublicSuffix(uri);
  },
  /** A page in `from` opened `browser`: still Skink's, unless the person clicked. */
  popup(browser, from, info) {
    const load = from && this.loads.get(from);
    // It may open more of the local site it's on.
    const now = from?.currentURI;
    const site = now && /^https?$/.test(now.scheme) && this.staying(from, now) ? now.asciiHostPort : null;
    if (site && this.passed.get(from)?.has(site)) this.passed.set(browser, new Set([site]));
    if (!load || this.persons(from, info?.hasValidUserGestureActivation)) return;
    this.loads.set(browser, { given: null, answered: true, refused: false, acted: load.acted, to: site });
  },
  // What a click or a key press on the page led to is the person's own. Firefox
  // marks each load that came from one: not from a scroll, nor after five
  // seconds. It marks what Skink's own acts led to as well, so after one of
  // those it takes a press of the person's that came later.
  persons(browser, marked) {
    const { acted } = this.loads.get(browser) ?? {};
    return !!marked && (!acted || SkinkAgent.pressedAt.get(browser) > acted);
  },
  // The person goes back, forward or reloads. That much is theirs, and marked as
  // such. It gets no pass of its own, since the page on show could use that
  // first, as when the person then stays after all.
  moving(browser) {
    const load = this.loads.get(browser);
    if (load) this.loads.set(browser, { given: null, answered: true, refused: false, acted: load.acted });
    SkinkAgent.pressedAt.set(browser, Date.now()); // choosing it is a press, however the menu was opened
  },
  /** The person opened something there. */
  release(browser) {
    this.start();
    this.loads.delete(browser);
    this.takenOver(browser);
  },

  start() {
    if (this.started) return;
    this.started = true;
    for (const topic of ["http-on-modify-request", "http-on-examine-response", "http-on-examine-cached-response",
      "http-on-examine-merged-response"]) Services.obs.addObserver(this, topic);
  },

  // Firefox's own answer, for an address written in numbers or as localhost.
  isLocal(uri) {
    // It doesn't count this computer's own when written the IPv6 way, and
    // nobody links to a site like that.
    return uri.asciiHost.startsWith("::ffff:") ||
      Services.scriptSecurityManager.createContentPrincipal(uri, {}).isLoopbackHost ||
      Services.io.hostnameIsLocalIPAddress(uri) || Services.io.hostnameIsSharedIPAddress(uri);
  },
  /** Whether a name leads here, or null if it leads nowhere. */
  resolvesHere(channel) {
    return new Promise(resolve => {
      const onLookupComplete = (_request, record) => {
        try {
          record.QueryInterface(Ci.nsIDNSAddrRecord);
          while (record.hasMore()) {
            const address = record.getNextAddrAsString();
            if (this.isLocal(Services.io.newURI(`http://${address.includes(":") ? `[${address}]` : address}/`))) return resolve(true);
          }
          return resolve(false);
        } catch {
          return resolve(null);
        }
      };
      try {
        Services.dns.asyncResolve(channel.URI.asciiHost, Ci.nsIDNSService.RESOLVE_TYPE_DEFAULT, 0, null,
          { onLookupComplete }, Services.tm.currentThread, channel.loadInfo.originAttributes);
      } catch {
        resolve(null);
      }
    });
  },

  // The page on show is this site already.
  staying(browser, uri) {
    const now = browser.currentURI;
    return this.shown.get(browser) === uri.asciiHostPort && /^https?$/.test(now?.scheme) && now.asciiHostPort === uri.asciiHostPort;
  },
  // The person gave it. Another port of the same computer only by a redirect.
  given(load, { URI: uri, loadInfo }) {
    return load.given?.asciiHost === uri.asciiHost &&
      (loadInfo.redirectChain.length > 0 || load.given.asciiHostPort === uri.asciiHostPort);
  },
  // A name's owner can point it here later, so what it was at first counts.
  led(browser, uri, here) {
    if (!this.names.has(browser)) this.names.set(browser, new Map());
    const names = this.names.get(browser);
    if (!names.has(uri.asciiHost)) names.set(uri.asciiHost, here);
    return names.get(uri.asciiHost);
  },
  refuse(channel, load) {
    // A page that opened, then tried to go there, is told of apart.
    if (load.answered) load.stopped = true;
    else load.refused = this.isLocal(channel.URI) || Services.eTLD.hasKnownPublicSuffix(channel.URI) ? "local" : "name";
    // Aborted, so that the page from before stays and no error page shows.
    channel.cancel(Cr.NS_BINDING_ABORTED);
  },

  observe(subject, topic) {
    if (!(subject instanceof Ci.nsIHttpChannel)) return;
    const { loadInfo, URI: uri } = subject;
    if (loadInfo.externalContentPolicyType !== Ci.nsIContentPolicy.TYPE_DOCUMENT) return;
    const browser = loadInfo.targetBrowsingContext?.top.embedderElement;
    if (!browser) return;
    // Settled when the load begins: a press while it's under way, before a
    // redirect or an answer, is about something else.
    let persons = this.persons(browser, loadInfo.hasValidUserGestureActivation);
    if (!loadInfo.redirectChainIncludingInternalRedirects.length && this.began.get(browser)?.id !== subject.channelId) {
      this.began.set(browser, { id: subject.channelId, persons });
    }
    persons &&= this.began.get(browser)?.persons ?? true;
    const last = this.loads.get(browser);
    const load = persons ? null : last;
    const guarded = load && load.to !== uri.asciiHostPort && !this.staying(browser, uri);
    const given = guarded && this.given(load, subject);
    // Behind a proxy only the proxy knows where a name leads, and the address
    // connected to is the proxy's own.
    const proxy = subject instanceof Ci.nsIProxiedChannel && subject.proxyInfo;
    const direct = !proxy || proxy.type === "direct";
    if (topic === "http-on-modify-request") {
      const rule = this.kept.get(browser);
      if (rule && (rule.exactOrigin ? uri.prePath !== rule.site.prePath || uri.userPass : !ofOneSite(uri, rule.site))) {
        subject.cancel(Cr.NS_BINDING_ABORTED);
        return;
      }
      if (!guarded) return;
      if (this.isLocal(uri)) {
        if (!given) this.refuse(subject, load);
        return;
      }
      if (!direct) return;
      // Asked before anything is sent: only the asking can switch on a light.
      subject.suspend();
      this.resolvesHere(subject).then(here => {
        // One that leads nowhere is refused like one that leads here, if only
        // a local network could have it: which it was is nobody's business.
        const publicName = Services.eTLD.hasKnownPublicSuffix(uri);
        if (given) {
          if (publicName && !this.led(browser, uri, !!here) && here) this.refuse(subject, load);
        } else if (here || (here === null && !publicName)) this.refuse(subject, load);
      }).catch(() => this.refuse(subject, load)).finally(() => subject.resume());
      return;
    }
    const here = direct && [Ci.nsILoadInfo.Local, Ci.nsILoadInfo.Private].includes(loadInfo.ipAddressSpace);
    // A name can lead elsewhere by the time it's used.
    if (here && guarded && !(given && (this.onlyLocal(uri) || this.led(browser, uri, true)))) {
      this.refuse(subject, load);
    } else if (subject.responseStatus < 300 || subject.responseStatus > 399) {
      if (load) load.answered = true;
      if (last) last.to = null; // that was for a pop-up's first page
      if (here) {
        this.shown.set(browser, uri.asciiHostPort);
        // Not one that a page went to by itself.
        if (persons || given || !loadInfo.triggeringPrincipal.isContentPrincipal) {
          if (!this.passed.has(browser)) this.passed.set(browser, new Set());
          this.passed.get(browser).add(uri.asciiHostPort);
        }
      } else this.shown.delete(browser);
    }
  },
};

export const SkinkAgent = {
  localAddresses: LocalAddresses,
  host: tabbedHost,
  current: null,
  views: new Set(),
  pages: new WeakMap(),
  lastInput: 0,
  uses: new Map(), // task in the new UI -> the person's last input in its pages: {at, input, url, pressed, window}, `pressed` being when they last did more than scroll
  pressedAt: new WeakMap(), // the person's last input in each page that wasn't a scroll
  agentActingUntil: 0,
  lastChoices: null,
  /** Use Skink's own Gecko window instead of tabbed browser windows (Path 1). */
  useHost(host) {
    this.host = host;
  },

  /** A link the user clicked in a chat reply: open it in a pane, in the background. */
  openLink(url) {
    this.host.open(url, { window: false });
  },

  emit(event) {
    for (const v of this.views) {
      v(event);
    }
  },

  /** The page tools of the document now showing in `browser`; none from a document it left (it may sit in bfcache). */
  page(browser) {
    const p = browser && this.pages.get(browser);
    return p && p.actor.manager === browser.browsingContext?.currentWindowGlobal ? p : null;
  },
  pageTools(browser, actor, url, tools, revision) {
    if (actor.manager !== browser.browsingContext?.currentWindowGlobal) return;
    this.pages.set(browser, { actor, url, tools, revision, at: Date.now() });
    browser.skinkChat?.report();
  },
  pageGone(browser, actor) {
    if (this.pages.get(browser)?.actor === actor) {
      this.pages.delete(browser);
    }
  },
  userInput(browser, kind) {
    const input = { pointerdown:"click", mousedown:"click", keydown:"type", wheel:"scroll",
      touchstart:"touch", address:"address", back:"back", forward:"forward", reload:"reload" }[kind];
    if (input && input !== "scroll") this.localAddresses.takenOver(browser);
    // What the person does to sign in is nothing to a task.
    if (input && browser.skinkTask !== undefined && !browser.skinkHeld?.signIn) {
      // Skink may never have seen a pop-up, so only its site is kept, not its path.
      const { scheme, prePath, filePath } = browser.currentURI;
      const url = !["http", "https"].includes(scheme) ? "" : new URL(prePath).origin + (browser.skinkChat ? filePath : "");
      const at = Date.now();
      const pressed = input === "scroll" ? this.uses.get(browser.skinkTask)?.pressed : at;
      this.uses.set(browser.skinkTask, { at, input, url: url.slice(0, 200), pressed, window: browser.documentGlobal });
      browser.documentGlobal.skinkPaneHost?.tellHolder?.();
    }
    if (input && browser.skinkChat) {
      // After the use is kept: the new UI's pane asks about it.
      browser.skinkChat.userActed?.(input, new URL(browser.currentURI.spec));
    }
    if (Date.now() > this.agentActingUntil) {
      this.lastInput = Date.now();
      if (input !== "scroll") this.pressedAt.set(browser, this.lastInput);
    }
  },
  /** A window closed: what the person did in its pages goes with it. */
  forgetUses(window) {
    for (const [task, use] of this.uses) {
      if (use.window === window) this.uses.delete(task);
    }
  },
  holds() {
    return Date.now() - this.lastInput < HOLD_MS;
  },

  /**
   * Pages the agent reads are shown, not opened out of sight (SKK-262), except
   * while the user is acting on a page themselves: nothing is pulled away then.
   */
  _show(browser) {
    if (!this.holds()) {
      this.host.reveal?.(browser);
    }
  },

  _actor(browser = this.current) {
    const actor = browser?.browsingContext?.currentWindowGlobal?.getActor("SkinkPage");
    if (!actor) {
      throw new Error("No page is open in the agent's tab.");
    }
    return actor;
  },

  async _loaded(browser) {
    const start = Date.now();
    await new Promise(r => lazy.setTimeout(r, 200));
    // One that was refused leaves nothing to wait for.
    const refused = () => this.localAddresses.refused(browser);
    while (Date.now() - start < 15000 && !refused() && (browser.webProgress?.isLoadingDocument || browser.currentURI.spec == "about:blank")) {
      await new Promise(r => lazy.setTimeout(r, 100));
    }
    // A page registers its tools as it hydrates: wait until the list is quiet.
    while (Date.now() - start < 18000 && !refused()) {
      const p = this.page(browser);
      if (p && Date.now() - p.at > 400) {
        break;
      }
      if (!p && Date.now() - start > 1500) {
        break;
      }
      await new Promise(r => lazy.setTimeout(r, 100));
    }
  },

  async _run(tool, args) {
    const refuse = () => ({ error: `The user is using the page (input ${Math.round((Date.now() - this.lastInput) / 1000)}s ago). Don't act on it; tell the user what you would do and wait.` });
    this.current ??= this.host.selected();
    switch (tool) {
      case "spike_screenshot": {
        // Evidence only: the whole top window, chrome and page, as the user sees it.
        const win = Services.wm.getMostRecentWindow(null);
        const bitmap = await win.browsingContext.currentWindowGlobal.drawSnapshot(null, 1, "white");
        const canvas = win.document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        canvas.getContext("2d").drawImage(bitmap, 0, 0);
        return { png: canvas.toDataURL("image/png") };
      }
      case "spike_click":
        return this._actor().sendQuery("Skink:SimClick", args);
      case "spike_probe":
      case "spike_chrome": {
        if (!Services.prefs.getBoolPref("skink.spike.testHooks", false)) {
          return { error: "test hooks are off" };
        }
        const win = Services.wm.getMostRecentWindow("skink:app") ?? Services.wm.getMostRecentWindow("navigator:browser");
        if (tool === "spike_probe") {
          const windows = [...Services.wm.getEnumerator(null)].map(w => ({ type: w.document.documentElement.getAttribute("windowtype"), href: w.location.href, title: w.document.title }));
          const popups = [...win.document.querySelectorAll("panel, menupopup, popupnotification, dialog")].filter(p => ["open", "showing"].includes(p.state) || p.open).map(p => ({ tag: p.localName, id: p.id, state: p.state }));
          let page = null;
          try {
            page = await this._actor().sendQuery("Skink:Read");
          } catch (e) {
            page = { error: String(e.message) };
          }
          return { windows, popups, panes: this.host.list?.().map(p => p.url), url: this.current?.currentURI?.spec, page: page?.text?.match(/LOG:[\s\S]*/)?.[0] ?? page?.error ?? page?.text?.slice(0, 200) };
        }
        // The window holding the agent's page, not whichever opened last (a page's popup window, say).
        const home = this.current?.ownerGlobal?.top ?? win;
        const sb = Cu.Sandbox(Services.scriptSecurityManager.getSystemPrincipal(), { sandboxPrototype: home, wantXrays: false });
        sb.agent = this;
        sb.browser = this.current;
        try {
          const r = await Cu.evalInSandbox(`(async () => { ${args.code} })()`, sb);
          return { value: JSON.parse(JSON.stringify(r ?? null)) };
        } catch (e) {
          return { error: String(e?.message ?? e), stack: String(e?.stack ?? "").slice(0, 400) };
        }
      }
      case "spike_user_input":
        await this._actor().sendQuery("Skink:SimUser");
        await new Promise(r => lazy.setTimeout(r, 200));
        return { lastInputMsAgo: Date.now() - this.lastInput };
      case "browser_tabs": {
        if (args.action === "list") {
          return { tabs: this.host.list().map(t => ({ ...t, agentTab: String(this.current?.browserId) === t.tab })) };
        }
        if (args.action === "open") {
          const t0 = Date.now();
          this.agentActingUntil = Date.now() + 30000;
          const url = /^https?:/.test(args.url ?? "") ? args.url : "https://" + args.url;
          this.current = await this.host.open(url, { window: Boolean(args.window) });
          this._show(this.current);
          await this._loaded(this.current);
          this.agentActingUntil = Date.now() + 300;
          return { tab: String(this.current.browserId), opened: this.current.currentURI.spec, shown: this.host.selected?.() === this.current, ms: Date.now() - t0, pageTools: (this.page(this.current)?.tools ?? []).map(t => t.name) };
        }
        if (args.action !== "focus" && args.action !== "close") {
          return { error: `Unknown action "${args.action}". Use list, open, focus or close.` };
        }
        if (!this.host.find(args.tab)) {
          return { error: "No such tab. List them first." };
        }
        if (args.action === "focus") {
          this.current = this.host.focus(args.tab);
          return { focused: args.tab };
        }
        this.host.close(args.tab);
        if (String(this.current?.browserId) === String(args.tab)) {
          this.current = null;
        }
        return { closed: args.tab, tabs: this.host.list() };
      }
      case "browser_open": {
        if (this.holds()) {
          return refuse();
        }
        const url = /^https?:/.test(args.url) ? args.url : "https://" + args.url;
        this.agentActingUntil = Date.now() + 30000;
        if (this.current?.isConnected) {
          this.current.fixupAndLoadURIString(url, { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}) });
        } else {
          // No pane of the agent's yet, or the user closed it: open one.
          this.current = await this.host.open(url, { window: false });
        }
        this._show(this.current);
        await this._loaded(this.current);
        this.agentActingUntil = Date.now() + 300;
        const p = this.page(this.current);
        return { title: this.current.contentTitle, url: this.current.currentURI.spec, pageTools: (p?.tools ?? []).map(t => t.name) };
      }
      case "browser_read":
        return this._actor().sendQuery("Skink:Read");
      case "browser_page_tools": {
        const p = this.page(this.current);
        return { url: this.current.currentURI.spec, tools: p?.tools ?? [] };
      }
      case "browser_point":
        return this._actor().sendQuery("Skink:Point", { quote: args.quote });
      case "browser_choose": {
        if (this.holds()) {
          return refuse();
        }
        const actor = this._actor();
        if (args.pick && this.lastChoices) {
          const c = this.lastChoices.actor === actor && this.lastChoices.list[args.pick - 1];
          this.lastChoices = null;
          return c ? actor.sendQuery("Skink:Click", { index: c.index }) : { error: "Those choices are gone; the page changed. Ask again without pick." };
        }
        const { full, near } = await actor.sendQuery("Skink:Candidates", { target: args.target });
        if (full.length === 1) {
          return { ...(await actor.sendQuery("Skink:Click", { index: full[0].index })), role: full[0].role };
        }
        if (full.length > 1) {
          this.lastChoices = { actor, list: full };
          return { ambiguous: true, nothingClicked: true, choices: full.map((c, i) => `${i + 1}. ${c.name} (${c.role})`) };
        }
        return { notFound: true, nothingClicked: true, closest: near.map(c => c.name) };
      }
    }
    return { error: `Unknown browser tool ${tool}` };
  },
};
