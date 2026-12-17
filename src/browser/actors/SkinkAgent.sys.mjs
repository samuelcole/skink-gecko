/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Skink's agent, from the browser's side. One per browser process, shared by
// every window. Carries the user's messages to goose, streams its replies into
// the chat views, and carries out goose's browser commands on a "host": the
// normal tabbed browser or Skink's own window. goose ships in this app, run by
// SkinkGoose.sys.mjs; with SKINK_AGENTD set, a test harness runs it instead.

const lazy = {};
// The whole module, not one export: it exports plain functions.
ChromeUtils.defineLazyGetter(lazy, "Otari", () => ChromeUtils.importESModule("resource:///actors/SkinkOtari.sys.mjs"));
ChromeUtils.defineESModuleGetters(lazy, {
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  SkinkGoose: "resource:///actors/SkinkGoose.sys.mjs",
});

const HOLD_MS = 10000;
const GiB = 1024 ** 3;
// Models Skink suggests for goose's own engine, largest first; the same list
// and rule as the Skink app (skink/localModels/catalog.ts).
export const LOCAL_MODELS = [
  { spec: "unsloth/NVIDIA-Nemotron-3.5-Bolt-E4B-GGUF:Q4_K_XL", name: "Nemotron 3.5", downloadBytes: 5_060_482_240, minMemoryBytes: 15 * GiB },
];
// Free space to leave after a download.
const DOWNLOAD_HEADROOM_BYTES = 10 * GiB;
// goose's built-in list of ChatGPT models lags behind (its default is gpt-5.5);
// Skink uses the maintainer's choice after a ChatGPT sign-in.
export const CHATGPT_MODEL = "gpt-6.3-astra";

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
  agentActingUntil: 0,
  lastChoices: null,
  started: false,
  base: null,
  goose: null,

  /** Use Skink's own Gecko window instead of tabbed browser windows (Path 1). */
  useHost(host) {
    this.host = host;
  },

  /** A link the user clicked in a chat reply: open it in a pane, in the background. */
  openLink(url) {
    this.host.open(url, { window: false });
  },

  start() {
    if (this.started) {
      return;
    }
    const agentd = Services.env.get("SKINK_AGENTD");
    if (!agentd) {
      this._startGoose();
      return;
    }
    this.started = true;
    this.base = new URL(agentd);
    dump(`skink: connecting to agentd on ${this.base.host}\n`);
    this._listen();
  },

  async _listen() {
    const url = new URL("/events", this.base);
    url.search = this.base.search;
    const res = await fetch(url);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      buf += decoder.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const line = chunk.split("\n").find(l => l.startsWith("data: "));
        if (line) {
          this._onEvent(JSON.parse(line.slice(6)));
        }
      }
    }
    this.started = false;
  },

  async _post(path, body) {
    const url = new URL(path, this.base);
    url.search = this.base.search;
    await fetch(url, { method: "POST", body: JSON.stringify(body) });
  },

  /** The app's own goose: the installed Skink's, on Skink's data. */
  _startGoose() {
    this.started = true;
    const goose = new lazy.SkinkGoose({
      emit: e => this.emit(e),
      run: (tool, args) => this._run(tool, args),
      site: () => this.current?.currentURI?.host,
    });
    this.goose = goose;
    if (!this._quitObserved) {
      this._quitObserved = true;
      Services.obs.addObserver(() => this.goose?.shutdown(), "quit-application");
    }
    this.gooseReady = goose.start().catch(e => {
      this.emit({ type: "error", text: String(e.message ?? e) });
      goose.shutdown();
      if (this.goose === goose) {
        this.goose = null;
        this.started = false;
      }
    });
  },

  prompt(text) {
    if (!this.base) {
      // One at a time, so two messages during a restart can't each start a goose.
      this._prompts = (this._prompts ?? Promise.resolve()).then(() => this._promptGoose(text));
      return;
    }
    this._post("/prompt", { text });
  },

  async _promptGoose(text) {
    await this.gooseReady;
    if (this.goose?.needsModel) {
      // No model chosen yet: show the choice again rather than restart goose.
      this.emit({ type: "onboarding" });
      return;
    }
    if (!this.goose?.running) {
      // goose stopped, or never started: start it again for this message.
      this.goose?.shutdown();
      this.goose = null;
      this._startGoose();
      await this.gooseReady;
    }
    // Sent, not awaited: the turn streams into the chat while the next message waits here.
    this.goose?.prompt(text);
  },
  /** Onboarding: the user signs in to an account goose signs in to itself. */
  async useAccount(providerId, modelId) {
    await this.gooseReady;
    let pane = null;
    try {
      // goose's sign-in page shows in a pane, as Otari's does.
      await this.goose.useAccount(providerId, modelId, async url => {
        pane = await this.host.open(url, { window: true });
      });
    } finally {
      if (pane?.isConnected) {
        this.host.close(pane.browserId);
      }
    }
  },

  /**
   * The model to suggest for this computer: the largest that fits its memory
   * and still leaves room on disk.
   *
   * @returns {{kind: "suggest", model: object} | {kind: "too-small"} | {kind: "low-disk", model: object, neededBytes: number}}
   */
  localSuggestion(catalog = LOCAL_MODELS) {
    const memory = Services.sysinfo.getProperty("memsize");
    // goose keeps downloads in the Hugging Face cache, under the home folder.
    const freeDisk = Services.dirsvc.get("Home", Ci.nsIFile).diskSpaceAvailable;
    const fitting = catalog.filter(m => m.minMemoryBytes <= memory).sort((a, b) => b.minMemoryBytes - a.minMemoryBytes);
    if (!fitting.length) {
      return { kind: "too-small" };
    }
    const needed = m => m.downloadBytes + DOWNLOAD_HEADROOM_BYTES;
    const model = fitting.find(m => freeDisk >= needed(m));
    if (model) {
      return { kind: "suggest", model };
    }
    const smallest = fitting[fitting.length - 1];
    return { kind: "low-disk", model: smallest, neededBytes: needed(smallest) };
  },

  /** Onboarding: download a model for this computer and use it. */
  async useLocalModel(spec, onProgress) {
    await this.gooseReady;
    await this.goose.useLocalModel(spec, onProgress);
  },

  /**
   * Onboarding: hosted Otari (otari.ai), if it answers, and whether Skink can
   * sign in to it.
   *
   * @returns {Promise<{origin: string, prefix: string, mode: string, name: string}|null>}
   */
  async findOtari() {
    const origin = lazy.Otari.HOSTED_OTARI;
    const found = await lazy.Otari.detect(origin);
    if (!found) {
      return null;
    }
    const mode = await lazy.Otari.signInMode(lazy.Otari.endpoints(origin, found.prefix));
    return { origin, prefix: found.prefix, mode, name: lazy.Otari.providerName(origin) };
  },

  /**
   * Onboarding: sign in to `otari` in a pane, choose a model that can call
   * tools, and use it. Throws an Error whose message is a reason: "cancelled",
   * "timeout", "denied", "token", "error", "no-models", "no-tools", "unauthorized",
   * or "busy" while another window is already signing in.
   */
  async useOtari(otari) {
    // One sign-in at a time: every window shares this agent.
    if (this.otariSignIn) {
      throw new Error("busy");
    }
    const O = lazy.Otari;
    const ep = O.endpoints(otari.origin, otari.prefix);
    let pane = null;
    const signIn = (this.otariSignIn = new AbortController());
    try {
      const signedIn = await O.signIn({
        ep,
        mode: otari.mode,
        signal: signIn.signal,
        open: async url => {
          pane = await this.host.open(url, { window: true });
        },
      });
      if (!signedIn.ok) {
        throw new Error(signedIn.reason);
      }
      const list = await O.listModels(ep, signedIn.key);
      if (!list.ok) {
        throw new Error(list.reason);
      }
      if (!list.models.length) {
        throw new Error("no-models");
      }
      const model = O.pickModel(list.models);
      const tools = await O.probeTools(ep, signedIn.key, model);
      if (tools !== "supported") {
        throw new Error(tools === "unsupported" ? "no-tools" : tools);
      }
      await this.gooseReady;
      await this.goose.useGateway({ displayName: otari.name, apiUrl: ep.chatCompletions, apiKey: signedIn.key, models: list.models, model });
    } finally {
      if (this.otariSignIn === signIn) {
        this.otariSignIn = null;
      }
      // The sign-in page has done its job.
      if (pane?.isConnected) {
        this.host.close(pane.browserId);
      }
    }
  },

  cancelOtari() {
    this.otariSignIn?.abort();
  },

  async cancelDownload() {
    await this.goose?.cancelDownload();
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

  cancel() {
    this.abortPageCall();
    if (!this.base) {
      this.goose?.cancel();
      return;
    }
    this._post("/cancel", {});
  },
  /** The user's answer to a permission request: an option ID, or null to refuse. */
  answer(id, optionId) {
    this.goose?.answer(id, optionId);
  },

  emit(event) {
    for (const v of this.views) {
      v(event);
    }
  },

  async _onEvent(event) {
    if (event.type !== "cmd") {
      this.emit(event);
      return;
    }
    let result;
    try {
      result = await this._run(event.tool, event.args ?? {});
    } catch (e) {
      result = { error: String(e?.message ?? e) };
    }
    this._post("/result", { id: event.id, result });
  },

  /** The page tools of the document now showing in `browser`; none from a document it left (it may sit in bfcache). */
  page(browser) {
    const p = browser && this.pages.get(browser);
    return p && p.actor.manager === browser.browsingContext?.currentWindowGlobal ? p : null;
  },
  pageTools(browser, actor, url, tools) {
    this.pages.set(browser, { actor, url, tools, at: Date.now() });
  },
  pageGone(browser, actor) {
    if (this.pages.get(browser)?.actor === actor) {
      this.pages.delete(browser);
    }
  },
  userInput(browser) {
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
