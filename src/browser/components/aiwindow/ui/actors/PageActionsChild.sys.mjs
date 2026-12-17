/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The page side of Smart Window's page actions. Offers the
// page a WebMCP host (document.modelContext / navigator.modelContext) before
// its scripts run, reads and points through Xrays the page can't tamper with,
// clicks with trusted input, runs Skink-style generated read-only tools in a
// null-principal sandbox over an inert copy of the page, and reports the
// user's own input so the agent yields.

import { setTimeout } from "resource://gre/modules/Timer.sys.mjs";

const NAME = /^[A-Za-z0-9_.-]{1,128}$/;
const MAX_TOOLS = 64;

function fold(s) {
  return String(s)
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ");
}

function isShown(el) {
  const b = el.getBoundingClientRect();
  return b.width > 0 || b.height > 0;
}

export class PageActionsChild extends JSWindowActorChild {
  #tools = new Map();
  #calls = new Map();
  #candidates = [];
  #acting = false;
  #queued = false;
  #revision = 0;

  handleEvent(event) {
    if (event.type === "DOMWindowCreated") {
      this.#install();
    } else if (event.isTrusted && !this.#acting) {
      this.sendAsyncMessage("PageActions:Input", { kind: event.type });
    }
  }

  #install() {
    const win = this.contentWindow;
    const host = Cu.createObjectIn(win);
    Cu.exportFunction(
      (tool, options) => this.#register(tool, options),
      host,
      { defineAs: "registerTool" }
    );
    Cu.exportFunction(name => this.#drop(String(name)), host, {
      defineAs: "unregisterTool",
    });
    Cu.exportFunction(
      tool => {
        const t = Cu.waiveXrays(tool);
        this.#register(
          Cu.cloneInto(
            {
              name: t.name,
              description: t.description,
              inputSchema: t.inputSchema,
            },
            win
          ),
          null,
          t.handler
        );
      },
      host,
      { defineAs: "addTool" }
    );
    Object.defineProperty(Cu.waiveXrays(win.document), "modelContext", {
      value: host,
      configurable: true,
    });
    Object.defineProperty(Cu.waiveXrays(win.navigator), "modelContext", {
      value: host,
      configurable: true,
    });
    win.addEventListener(
      "DOMContentLoaded",
      () => win.dispatchEvent(new win.Event("agent-ready")),
      { once: true }
    );
  }

  #register(tool, options, legacyHandler) {
    const t = Cu.waiveXrays(tool);
    const name = String(t.name);
    const execute = legacyHandler ?? t.execute;
    if (
      !NAME.test(name) ||
      typeof execute !== "function" ||
      (!this.#tools.has(name) && this.#tools.size >= MAX_TOOLS)
    ) {
      throw new this.contentWindow.TypeError("invalid tool");
    }
    const plain = v =>
      v && typeof v === "object" ? JSON.parse(JSON.stringify(v)) : undefined;
    const desc = {
      name,
      description: String(t.description ?? "").slice(0, 4096),
      inputSchema: plain(t.inputSchema) ?? { type: "object" },
      annotations: plain(t.annotations),
    };
    const entry = { desc, execute, self: t, legacy: Boolean(legacyHandler) };
    this.#tools.set(name, entry);
    this.#sync();
    const signal = options && Cu.waiveXrays(options).signal;
    signal?.addEventListener(
      "abort",
      Cu.exportFunction(() => {
        if (this.#tools.get(name) === entry) {
          this.#drop(name);
        }
      }, this.contentWindow),
      { once: true }
    );
  }

  #drop(name) {
    this.#tools.delete(name);
    this.#sync();
  }

  #sync() {
    this.#revision++;
    if (this.#queued) {
      return;
    }
    this.#queued = true;
    Promise.resolve().then(() => {
      this.#queued = false;
      this.sendAsyncMessage("PageActions:Tools", {
        revision: this.#revision,
        tools: [...this.#tools.values()].map(e => e.desc),
      });
    });
  }

  async receiveMessage({ name, data }) {
    switch (name) {
      case "PageActions:Call":
        return this.#call(data);
      case "PageActions:Abort":
        this.#calls.get(data.id)?.abort();
        return null;
      case "PageActions:Point":
        return this.#point(data.quote);
      case "PageActions:Candidates":
        return this.#findCandidates(data.target);
      case "PageActions:Click":
        return this.#click(data.index);
      case "PageActions:RunGenerated":
        return this.#runGenerated(data);
    }
    return null;
  }

  async #call({ id, tool, input, revision }) {
    if (revision !== undefined && revision !== this.#revision) {
      return { ok: false, error: "Page tools changed. Ask again." };
    }
    const entry = this.#tools.get(tool);
    if (!entry) {
      return { ok: false, error: `This page offers no tool named ${tool}` };
    }
    const win = this.contentWindow;
    const ac = new (Cu.waiveXrays(win).AbortController)();
    this.#calls.set(id, ac);
    try {
      const arg = Cu.cloneInto(input ?? {}, win);
      const ctx = Cu.waiveXrays(Cu.cloneInto({}, win));
      ctx.signal = ac.signal;
      const result = await (entry.legacy
        ? entry.execute(arg)
        : entry.execute.call(entry.self, arg, ctx));
      return { ok: true, result: JSON.parse(JSON.stringify(result ?? null)) };
    } catch (e) {
      return { ok: false, error: String(e?.message ?? e).slice(0, 1024) };
    } finally {
      this.#calls.delete(id);
    }
  }

  // A generated tool sees a plain JSON snapshot of the page, cloned into a
  // null-principal sandbox with no window, DOM, fetch, XHR, WebSocket or
  // RTCPeerConnection. A DOM document can't be offered safely: one made
  // outside the sandbox keeps its creator's prototypes, which reach that
  // global, and a null-principal sandbox can't construct DOMParser itself.
  #snapshot() {
    const doc = this.document;
    const text = el => (el.innerText ?? el.textContent ?? "").replace(/\s+/g, " ").trim();
    const take = (sel, n, f) => [...doc.querySelectorAll(sel)].slice(0, n).map(f);
    return {
      url: doc.documentURI,
      title: doc.title,
      text: (doc.body?.innerText ?? "").slice(0, 100_000),
      headings: take("h1,h2,h3,h4", 200, h => ({ level: +h.localName[1], text: text(h).slice(0, 300) })),
      links: take("a[href]", 1000, a => ({ text: text(a).slice(0, 300), href: a.href })),
      controls: take("input:not([type=hidden]),select,textarea,button", 500, c => ({
        tag: c.localName,
        type: c.type ?? null,
        name: c.name ?? null,
        value: c.type === "password" ? null : String(c.value ?? "").slice(0, 300),
        checked: c.checked ?? null,
        label: (c.labels?.[0] ? text(c.labels[0]) : c.getAttribute("aria-label") ?? "").slice(0, 300),
      })),
      tables: take("table", 50, t => [...t.rows].slice(0, 200).map(r => [...r.cells].map(td => text(td).slice(0, 300)))),
    };
  }

  #runGenerated({ code, input }) {
    const sandbox = Cu.Sandbox(
      Services.scriptSecurityManager.createNullPrincipal({}),
      {
        sandboxName: "smartwindow-generated-site-tool",
        wantComponents: false,
        wantXrays: false,
        wantGlobalProperties: [],
      }
    );
    try {
      sandbox.page = Cu.cloneInto(this.#snapshot(), sandbox);
      sandbox.input = Cu.cloneInto(input ?? {}, sandbox);
      const out = Cu.evalInSandbox(
        `(() => { const tool = (${code}); return JSON.stringify(tool(page, input) ?? null); })()`,
        sandbox,
        "latest",
        "smartwindow-generated-site-tool",
        1,
        // The filename filter guards system-principal code; this sandbox has a
        // null principal. Needs security review before anything ships.
        false
      );
      return { ok: true, result: JSON.parse(String(out)) };
    } catch (e) {
      return { ok: false, error: String(e?.message || e).slice(0, 1024) };
    } finally {
      Cu.nukeSandbox(sandbox);
    }
  }

  #point(quote) {
    const doc = this.document;
    const q = fold(String(quote).split(/…|\.\.\./)[0]).trim();
    const has = el => fold(el.innerText ?? "").includes(q);
    if (!q || !doc.body || !has(doc.body)) {
      return {
        ok: false,
        error:
          "That passage is not on this page. Quote a shorter exact run of words.",
      };
    }
    let el = doc.body;
    for (let next; (next = [...el.children].find(has)); ) {
      el = next;
    }
    el.scrollIntoView({ block: "center" });
    doc.getElementById("__smartwindow_point")?.remove();
    const r = el.getBoundingClientRect();
    const win = this.contentWindow;
    const box = doc.createElement("div");
    box.id = "__smartwindow_point";
    box.style.cssText = `position:absolute;left:${r.left + win.scrollX - 6}px;top:${r.top + win.scrollY - 6}px;width:${r.width + 12}px;height:${r.height + 12}px;outline:3px solid #f5a623;background:rgba(245,166,35,.15);border-radius:6px;pointer-events:none;z-index:2147483647`;
    doc.documentElement.appendChild(box);
    return { ok: true, lit: el.innerText.slice(0, 200) };
  }

  #findCandidates(target) {
    const STOP = new Set([
      "open", "the", "a", "an", "click", "select", "choose", "pick", "go",
      "to", "on", "one", "please", "link", "button", "tap", "press", "that",
      "this", "option", "item",
    ]);
    const words = s => fold(s).normalize("NFKD").match(/[\p{L}\p{N}]+/gu) ?? [];
    const want = [...new Set(words(target).filter(w => !STOP.has(w)))];
    const win = this.contentWindow;
    const visible = el => {
      const s = win.getComputedStyle(el);
      return isShown(el) && s.visibility !== "hidden" && s.display !== "none";
    };
    const nameOf = el =>
      (
        el.getAttribute("aria-label") ||
        el.labels?.[0]?.innerText ||
        el.innerText ||
        el.value ||
        el.title ||
        ""
      )
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 160);
    const els = [
      ...this.document.querySelectorAll(
        "a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=radio],[role=option],[role=tab],[role=menuitem],[role=checkbox]"
      ),
    ].filter(
      el =>
        !el.disabled && (visible(el) || (el.labels?.[0] && visible(el.labels[0])))
    );
    const scored = els
      .map(el => {
        const n = nameOf(el);
        const have = new Set(words(n));
        const hit = want.filter(
          w =>
            have.has(w) ||
            [...have].some(
              h => h.length > 3 && (h.startsWith(w) || w.startsWith(h))
            )
        ).length;
        return {
          el,
          name: n,
          role:
            el.getAttribute("role") ||
            (el.localName === "input" ? el.type : el.localName),
          hit,
          extra: have.size - hit,
        };
      })
      .filter(c => c.name && c.hit > 0)
      .sort((a, b) => b.hit - a.hit || a.extra - b.extra);
    this.#candidates = scored.map(c => c.el);
    const out = c => ({
      index: this.#candidates.indexOf(c.el),
      name: c.name,
      role: c.role,
      extra: c.extra,
    });
    return {
      full: scored
        .filter(c => c.hit === want.length)
        .slice(0, 8)
        .map(out),
      near: scored.slice(0, 5).map(out),
    };
  }

  async #click(index) {
    const el = this.#candidates[index];
    if (!el?.isConnected) {
      return { error: "That element is gone. Ask again." };
    }
    el.scrollIntoView({ block: "center" });
    const target = el.labels?.[0] && !isShown(el) ? el.labels[0] : el;
    const r = target.getBoundingClientRect();
    const win = this.contentWindow;
    this.#acting = true;
    try {
      // Trusted input, as WebDriver's actions produce it; page script can't.
      for (const type of ["mousedown", "mouseup"]) {
        win.synthesizeMouseEvent(
          type,
          r.left + r.width / 2,
          r.top + r.height / 2,
          { button: 0, clickCount: 1 }
        );
      }
    } finally {
      // The page's own timers stop if the click navigates it into bfcache.
      await new Promise(res => setTimeout(res, 50));
      this.#acting = false;
    }
    return {
      clicked: (
        el.getAttribute("aria-label") ||
        el.labels?.[0]?.innerText ||
        el.innerText ||
        el.value ||
        ""
      )
        .trim()
        .slice(0, 160),
    };
  }
}
