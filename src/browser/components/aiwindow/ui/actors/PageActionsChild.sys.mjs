/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The page side of Smart Window's page actions. Offers the
// page a WebMCP host (document.modelContext / navigator.modelContext) before
// its scripts run, reads and points through Xrays the page can't tamper with,
// clicks with trusted input, and reports user input so the agent yields.

import { setTimeout } from "resource://gre/modules/Timer.sys.mjs";

const NAME = /^[A-Za-z0-9_.-]{1,128}$/;
const MAX_TOOLS = 64;
// How long a tool's schema and annotations may be together, as JSON. An AI is
// given the schema with every request while the page is open.
const MAX_TOOL_JSON = 16_000;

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
  #version = 0;
  #gone = false;

  didDestroy() {
    this.#gone = true;
  }

  handleEvent(event) {
    if (event.type === "DOMWindowCreated") {
      this.#install();
    } else if (event.isTrusted && !this.#acting) {
      this.sendAsyncMessage("PageActions:Input", { kind: event.type });
    }
  }

  #install() {
    if (Services.prefs.getBoolPref("browser.smartwindow.pageActions.enabled", false)) {
      this.sendAsyncMessage("PageActions:Ready");
    }
    const win = this.contentWindow;
    // Pages may listen on it, as the draft says, though no event is sent yet.
    const host = Cu.waiveXrays(new win.EventTarget());
    const expose = (name, run) => Cu.exportFunction(run, host, { defineAs: name });
    // Never throws at the page: a tool it can't offer is a rejected promise.
    // https://webmachinelearning.github.io/webmcp/
    expose(
      "registerTool",
      (tool, options) =>
        new win.Promise((resolve, reject) => {
          try {
            const signal = this.#register(win, tool, options);
            signal?.addEventListener("abort", () => signal.aborted && reject(signal.reason));
            Promise.resolve().then(() => resolve());
          } catch (e) {
            reject(this.#forPage(win, e));
          }
        })
    );
    // Older sites use these two. They answer nothing.
    expose("unregisterTool", name => {
      try {
        this.#drop(String(name));
      } catch {}
    });
    expose("addTool", tool => {
      try {
        this.#register(win, tool, null, true);
      } catch {
        try {
          win.console.error("addTool: this tool can't be offered");
        } catch {}
      }
    });
    // Writable, so that a page can put its own there.
    for (const owner of [win.document, win.navigator]) {
      Object.defineProperty(Cu.waiveXrays(owner), "modelContext", {
        value: host,
        configurable: true,
        writable: true,
      });
    }
    win.addEventListener(
      "DOMContentLoaded",
      () => win.dispatchEvent(new win.Event("agent-ready")),
      { once: true }
    );
  }

  // What the page gets for an error: its own thrown value as it is, and never
  // one of ours, which it couldn't even read.
  #forPage(win, error) {
    try {
      if (!Cu.getObjectPrincipal(error).isSystemPrincipal) {
        return error;
      }
    } catch {
      return error; // not an object
    }
    return new win.TypeError("this tool can't be offered");
  }

  /** Throws the page's kind of error. Returns the signal that takes the tool back, if there is one. */
  #register(win, tool, options, legacy = false) {
    const refuse = (message, name = "InvalidStateError") => {
      throw new win.DOMException(message, name);
    };
    const waived = (value, what) => {
      if (value === null || !["object", "function"].includes(typeof value)) {
        throw new win.TypeError(`${what} must be an object`);
      }
      return Cu.waiveXrays(value);
    };
    // Reading the tool can run the page's code, which can do anything.
    const check = name => {
      let current = false;
      try {
        current = this.manager.isCurrentGlobal;
      } catch {} // the page has gone
      if (!current) {
        refuse("this document isn't active");
      }
      if (!legacy && this.#tools.has(name)) {
        refuse(`a tool named "${name}" is already registered`);
      }
      if (!this.#tools.has(name) && this.#tools.size >= MAX_TOOLS) {
        refuse("too many tools", "QuotaExceededError");
      }
    };

    const t = waived(tool, "a tool");
    const execute = legacy ? t.handler : t.execute;
    const given = t.name;
    if (given === undefined || typeof execute !== "function") {
      throw new win.TypeError("a tool needs a name and a function to run");
    }
    const name = String(given);
    check(name);
    if (!NAME.test(name)) {
      refuse("a tool's name is 1 to 128 ASCII letters, digits, _, - or .");
    }
    const plain = v =>
      v && typeof v === "object" ? JSON.parse(JSON.stringify(v)) : undefined;
    const desc = {
      name,
      // Names this one offer, so a tool put in its place later can't be run for it.
      version: ++this.#version,
      description: String(t.description ?? "").slice(0, 4096),
      inputSchema: plain(t.inputSchema) ?? { type: "object" },
      annotations: legacy ? undefined : plain(t.annotations),
    };
    if (JSON.stringify([desc.inputSchema, desc.annotations]).length > MAX_TOOL_JSON) {
      refuse("the tool's schema is too long", "QuotaExceededError");
    }
    const wanted = options === undefined || options === null ? undefined : waived(options, "options").signal;
    const signal = wanted === undefined || wanted === null ? null : Cu.unwaiveXrays(wanted);
    if (signal !== null && !win.AbortSignal.isInstance(signal)) {
      throw new win.TypeError("signal must be an AbortSignal");
    }
    check(name);
    if (signal?.aborted) {
      throw signal.reason;
    }
    const entry = { desc, execute, self: t, legacy };
    this.#tools.set(name, entry);
    this.#sync();
    // The page can send an "abort" event of its own; only a real one counts.
    signal?.addEventListener("abort", () => {
      if (signal.aborted && this.#tools.get(name) === entry) {
        this.#drop(name);
      }
    });
    return signal;
  }

  #drop(name) {
    if (this.#tools.delete(name)) {
      this.#sync();
    }
  }

  #sync() {
    this.#revision++;
    if (this.#queued) {
      return;
    }
    this.#queued = true;
    Promise.resolve().then(() => {
      this.#queued = false;
      if (this.#gone) {
        return;
      }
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
      case "PageActions:RunLive": {
        const grant = await this.sendQuery("PageActions:TakeLive", { id: data.id });
        if (!grant || Date.now() >= grant.expires) {
          return { ok: false, error: "Tool request expired." };
        }
        return this.#runLive(grant);
      }
    }
    return null;
  }

  // The caller says which offer it means: `version` for this tool alone, or
  // `revision` for the page's whole list.
  async #call({ id, tool, input, version, revision, spokenPlay, verify }) {
    const changed = { ok: false, error: "Page tools changed. Ask again." };
    if (version === undefined && revision !== this.#revision) {
      return changed;
    }
    const entry = this.#tools.get(tool);
    if (!entry) {
      return { ok: false, error: `This page offers no tool named ${tool}` };
    }
    if (version !== undefined && version !== entry.desc.version) {
      return changed;
    }
    const win = this.contentWindow;
    const ac = new (Cu.waiveXrays(win).AbortController)();
    this.#calls.set(id, ac);
    try {
      const arg = Cu.cloneInto(input ?? {}, win);
      const ctx = Cu.waiveXrays(Cu.cloneInto({}, win));
      ctx.signal = ac.signal;
      if (spokenPlay && tool === "play" && revision === this.#revision &&
          this.browsingContext.isActive && !this.document.hidden) this.document.notifyUserGestureActivation();
      const result = await (entry.legacy
        ? entry.execute(arg)
        : entry.execute.call(entry.self, arg, ctx));
      const value = JSON.parse(JSON.stringify(result ?? null));
      if (verify) {
        if (value?.error || (tool === "play" && value?.playing === false)) {
          return { ok: false, error: JSON.stringify(value) };
        }
        const error = await this.#verifyEffect(tool, input, revision, ac.signal);
        if (error) return { ok: false, error };
      }
      return { ok: true, result: value };
    } catch (e) {
      return { ok: false, error: String(e?.message ?? e).slice(0, 1024) };
    } finally {
      this.#calls.delete(id);
    }
  }

  async #verifyEffect(tool, input, revision, signal) {
    const doc = this.document;
    const win = this.contentWindow;
    let player, previousTime;
    for (let i = 0; i < 30; i++) {
      if (signal.aborted || revision !== this.#revision || !this.manager.isCurrentGlobal ||
          !this.browsingContext.isActive || doc.hidden) return "Page changed before verification.";
      if (tool === "go_to") {
        const el = typeof input?.anchor === "string" && doc.getElementById(input.anchor);
        if (el) {
          const rect = el.getBoundingClientRect();
          if (rect.width && rect.height && rect.top < win.innerHeight && rect.bottom > 0 &&
              rect.left < win.innerWidth && rect.right > 0 && el.checkVisibility()) return "";
        }
      } else {
        const audio = doc.querySelectorAll("audio");
        const media = audio.length === 1 && audio[0];
        if (media && !media.paused && !media.ended && !media.seeking) {
          if (player === media && media.currentTime > previousTime) return "";
          player = media;
          previousTime = media.currentTime;
        } else {
          player = null;
        }
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return tool === "go_to" ? "Could not verify the requested anchor in the viewport." :
      "Could not verify advancing playback.";
  }

  #runLive({ origin, code, input }) {
    const win = this.contentWindow;
    const principal = this.document.nodePrincipal;
    if (this.browsingContext.parent || !this.manager.isCurrentGlobal ||
        !principal.isContentPrincipal || principal.originNoSuffix !== origin ||
        !/^https?:\/\//.test(origin) || !Services.prefs.getBoolPref("browser.smartwindow.pageActions.enabled", false) ||
        !Services.prefs.getBoolPref("browser.smartwindow.liveSiteTools.enabled", false) ||
        typeof code !== "string" || code.length > 8000 ||
        typeof input !== "string" || input.length > 8000) {
      return { ok: false, error: "Tool unavailable in this document." };
    }

    // Like DevTools' eager evaluation, interrupt synchronous JS at bytecode
    // steps. The page thread cannot service a timer while the tool is running.
    if (!globalThis.Debugger) {
      const { addDebuggerToGlobal } = ChromeUtils.importESModule(
        "moz-src:///devtools/platform/jsdebugger.sys.mjs"
      );
      addDebuggerToGlobal(globalThis);
    }
    const dbg = new globalThis.Debugger();
    let exhausted = false;
    try {
      const page = dbg.addDebuggee(win);
      // A site can keep its implementation in a same-origin frame. Avoid
      // collecting any globals belonging to unrelated tabs or principals.
      const contexts = [this.browsingContext];
      for (const context of contexts) {
        if (contexts.length + context.children.length > 64) {
          return { ok: false, error: "Too many page frames." };
        }
        contexts.push(...context.children);
        const other = context.window;
        if (other && other !== win && principal.equals(other.document.nodePrincipal)) {
          dbg.addDebuggee(other);
        }
      }
      const deadline = ChromeUtils.now() + 250;
      let steps = 0;
      const check = () => {
        if (++steps > 100000 || (steps % 100 === 0 && ChromeUtils.now() >= deadline)) {
          exhausted = true;
          return null;
        }
        return undefined;
      };
      dbg.onEnterFrame = frame => {
        frame.onStep = check;
        return check();
      };

      // Use the page's own constructor and pass only strings. No chrome
      // objects, callbacks or actor references cross into page script.
      const constructor = page.getOwnPropertyDescriptor("Function")?.value;
      const compiled = constructor?.call(undefined, "input", `
        "use strict";
        const result = (\n${code}\n)(globalThis, JSON.parse(input));
        if (typeof result?.then === "function") return null;
        return JSON.stringify(result ?? null);
      `);
      const result = compiled?.return?.call(undefined, input);
      if (exhausted) {
        return { ok: false, error: "Tool exceeded its execution budget." };
      }
      if (result?.return === null) {
        return { ok: false, error: "Site tools must be synchronous." };
      }
      const json = result?.return;
      if (typeof json !== "string") {
        return { ok: false, error: "The site blocked the tool or it failed." };
      }
      if (json.length > 8000) {
        return { ok: false, error: "Tool result too large." };
      }
      return { ok: true, result: JSON.parse(json) };
    } catch {
      return { ok: false, error: "Could not run the tool on this page." };
    } finally {
      dbg.removeAllDebuggees();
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
