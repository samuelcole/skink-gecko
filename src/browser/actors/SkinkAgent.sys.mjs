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

export const SkinkAgent = {
  host: tabbedHost,
  current: null,
  views: new Set(),
  pages: new WeakMap(),
  lastInput: 0,
  uses: new Map(), // task in the new UI -> the person's last input in its pages: {at, input, url}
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

  /** Stops the page tool the agent is running, if any: the page's AbortSignal fires. */
  abortPageCall() {
    const call = this.pageCall;
    this.pageCall = null;
    try {
      call?.actor.sendAsyncMessage("PageActions:Abort", { id: call.id });
    } catch (e) {
      // The page is gone, and its tool with it.
    }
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
    if (input && browser.skinkChat) {
      const url = new URL(browser.currentURI.spec);
      browser.skinkChat.userActed?.(input, url); // only the old UI's chat is told
    }
    if (input && browser.skinkTask !== undefined) {
      // Skink may never have seen a pop-up, so only its site is kept, not its path.
      const { scheme, prePath, filePath } = browser.currentURI;
      const url = !["http", "https"].includes(scheme) ? "" : new URL(prePath).origin + (browser.skinkChat ? filePath : "");
      this.uses.set(browser.skinkTask, { at: Date.now(), input, url: url.slice(0, 200) });
      browser.documentGlobal.skinkPaneHost?.tellHolder?.();
    }
    if (Date.now() > this.agentActingUntil) {
      this.lastInput = Date.now();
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
    while (Date.now() - start < 15000 && (browser.webProgress?.isLoadingDocument || browser.currentURI.spec == "about:blank")) {
      await new Promise(r => lazy.setTimeout(r, 100));
    }
    // A page registers its tools as it hydrates: wait until the list is quiet.
    while (Date.now() - start < 18000) {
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
      case "browser_call_page_tool": {
        const p = this.page(this.current);
        const desc = p?.tools.find(t => t.name === args.name);
        if (!desc) {
          return { error: `This page offers no tool named ${args.name}. List the page's tools again.` };
        }
        if (desc.annotations?.readOnlyHint !== true && this.holds()) {
          return refuse();
        }
        this.agentActingUntil = Date.now() + 60000;
        const id = Services.uuid.generateUUID().toString();
        this.pageCall = { actor: p.actor, id };
        try {
          // p.actor is whichever actor reported this page's tools (PageActions, the one WebMCP host).
          // id must match this.pageCall.id above, so abortPageCall() cancels this exact call.
          return await p.actor.sendQuery("PageActions:Call", { id, tool: args.name, input: args.input ?? {} });
        } finally {
          if (this.pageCall?.id === id) {
            this.pageCall = null;
          }
          this.agentActingUntil = Date.now() + 300;
        }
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
