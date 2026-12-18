/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Skink spike: the page side of an agent's tab. Reads and points through
// Xray wrappers the page can't tamper with, clicks with trusted input, and
// reports the user's own input so the agent yields. PageActionsChild
// (ui/actors/PageActionsChild.sys.mjs) is the one WebMCP host
// (document.modelContext / navigator.modelContext); this actor no longer
// installs one, and page tool calls go through PageActions instead.

function fold(s) {
  return String(s)
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ");
}

export class SkinkPageChild extends JSWindowActorChild {
  #els = [];
  #acting = false;
  #observing = false;

  #observe(event) {
    if (!this.#observing || !event.isTrusted || this.#acting || event.target?.nodeType !== 1) return;
    const {clickTarget, clickLabel, clampLabel, elementRole, fieldFromElement, toObservedField,
      collectFormFields} = ChromeUtils.importESModule("resource:///actors/SkinkObserve.sys.mjs");
    const target = event.target;
    let action;
    if (event.type === "click") {
      const el = clickTarget(target);
      if (!el) return;
      action = {kind:"click", label:clampLabel(clickLabel(el)), role:elementRole(el)};
    } else if (event.type === "change") {
      const input = fieldFromElement(target);
      if (!input) return;
      const field = toObservedField(input);
      action = {kind:"choose", label:field.label, fields:[field]};
    } else if (event.type === "submit" && target.localName === "form") {
      // requestSubmit() also fires a trusted event, even in a page timer.
      if (!this.contentWindow.windowUtils.isHandlingUserInput) return;
      const button = event.submitter;
      const label = button ? clampLabel(clickLabel(button)) : "";
      action = {kind:"submit", fields:collectFormFields(target),
        label:clampLabel(target.getAttribute("name") || label),
        submitter:button && {label, role:elementRole(button)}};
    }
    if (action) this.sendAsyncMessage("Skink:Observed", action);
  }

  handleEvent(event) {
    if (["click", "change", "submit"].includes(event.type)) return this.#observe(event);
    if (event.type === "DOMWindowCreated") {
      // PageActionsChild installs the page's WebMCP host; this actor no
      // longer has anything to do at window creation.
      return;
    }
    if (event.isTrusted && !this.#acting) {
      this.sendAsyncMessage("Skink:Input", { kind: event.type });
    }
  }

  async receiveMessage({ name, data }) {
    const doc = this.document;
    switch (name) {
      case "Skink:Observe": {
        if (this.#observing === data.enabled) return;
        this.#observing = data.enabled;
        for (const type of ["click", "change", "submit"]) {
          const op = data.enabled ? "addEventListener" : "removeEventListener";
          this.contentWindow[op](type, this, {capture:true, mozSystemGroup:true});
        }
        return;
      }
      case "Skink:Server": {
        const link = doc.querySelector('link[rel~="mcp-server"][href],link[rel~="mcp"][href]');
        if (link?.dataset.transport && link.dataset.transport !== "streamable-http") return null;
        return link && {url: link.href, title: link.title.slice(0, 200)};
      }
      case "Skink:RequestSucceeded":
        return this.docShell.currentDocumentChannel?.QueryInterface(Ci.nsIHttpChannel).requestSucceeded;
      case "Skink:Read": {
        // One extra character lets React distinguish an exact fit from a truncated read.
        const limit = 1_000_001;
        return { url: doc.documentURI, title: doc.title, selection: doc.getSelection()?.toString().slice(0, limit) ?? "", text: (doc.body?.innerText ?? "").slice(0, limit) };
      }
      case "Skink:Point":
        return this.#point(data.quote);
      case "Skink:Candidates":
        return this.#candidates(data.target);
      case "Skink:SimUser": {
        // Test only: trusted input the agent didn't make, as a person's click would be.
        this.contentWindow.synthesizeMouseEvent("mousedown", 5, 5, { button: 0, clickCount: 1 });
        this.contentWindow.synthesizeMouseEvent("mouseup", 5, 5, { button: 0, clickCount: 1 });
        return null;
      }
      case "Skink:Click":
        return this.#click(data.index);
      case "Skink:SimClick": {
        // Test only (skink.spike.testHooks): a person's click on a selector.
        if (!Services.prefs.getBoolPref("skink.spike.testHooks", false)) {
          return { error: "test hooks are off" };
        }
        const el = this.document.querySelector(data.selector);
        if (!el) {
          return { error: `no element ${data.selector}` };
        }
        el.scrollIntoView({ block: "center" });
        const r = el.getBoundingClientRect();
        const x = data.at == "right" ? r.right - 10 : r.left + Math.min(r.width / 2, 20), y = r.top + r.height / 2;
        const button = data.button ?? 0;
        // Fire after replying: a page's alert() would otherwise hold the reply open.
        this.contentWindow.setTimeout(() => {
          const types = data.move ? ["mousemove"] : button == 2 ? ["mousedown", "mouseup", "contextmenu"] : ["mousedown", "mouseup"];
          for (const type of types) {
            this.contentWindow.synthesizeMouseEvent(type, x, y, { button, clickCount: data.move ? 0 : 1 });
          }
        }, 0);
        return { clicked: data.selector };
      }
    }
    return null;
  }

  #point(quote) {
    const doc = this.document;
    const q = fold(String(quote).split(/…|\.\.\./)[0]).trim();
    const has = el => fold(el.innerText ?? "").includes(q);
    if (!q || !doc.body || !has(doc.body)) {
      return { ok: false, error: "That passage is not on this page. Quote a shorter exact run of words." };
    }
    let el = doc.body;
    for (let next; (next = [...el.children].find(has)); ) {
      el = next;
    }
    el.scrollIntoView({ block: "center" });
    doc.getElementById("__skink_point")?.remove();
    const r = el.getBoundingClientRect();
    const win = this.contentWindow;
    const box = doc.createElement("div");
    box.id = "__skink_point";
    box.style.cssText = `position:absolute;left:${r.left + win.scrollX - 6}px;top:${r.top + win.scrollY - 6}px;width:${r.width + 12}px;height:${r.height + 12}px;outline:3px solid #f5a623;background:rgba(245,166,35,.15);border-radius:6px;pointer-events:none;z-index:2147483647`;
    doc.documentElement.appendChild(box);
    return { ok: true, lit: el.innerText.slice(0, 200) };
  }

  #candidates(target) {
    const STOP = new Set(["open", "the", "a", "an", "click", "select", "choose", "pick", "go", "to", "on", "one", "please", "link", "button", "tap", "press", "that", "this", "option", "item"]);
    const words = s => fold(s).normalize("NFKD").match(/[\p{L}\p{N}]+/gu) ?? [];
    const want = [...new Set(words(target).filter(w => !STOP.has(w)))];
    const win = this.contentWindow;
    const visible = el => {
      const r = el.getBoundingClientRect();
      const s = win.getComputedStyle(el);
      return (r.width > 0 || r.height > 0) && s.visibility !== "hidden" && s.display !== "none";
    };
    const nameOf = el =>
      (el.getAttribute("aria-label") || el.labels?.[0]?.innerText || el.innerText || el.value || el.title || "").replace(/\s+/g, " ").trim().slice(0, 160);
    const els = [...this.document.querySelectorAll("a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=radio],[role=option],[role=tab],[role=menuitem],[role=checkbox]")]
      .filter(el => !el.disabled && (visible(el) || (el.labels?.[0] && visible(el.labels[0]))));
    const scored = els
      .map(el => {
        const n = nameOf(el);
        const have = new Set(words(n));
        const hit = want.filter(w => have.has(w) || [...have].some(h => h.length > 3 && (h.startsWith(w) || w.startsWith(h)))).length;
        return { el, name: n, role: el.getAttribute("role") || (el.localName === "input" ? el.type : el.localName), hit, extra: have.size - hit };
      })
      .filter(c => c.name && c.hit > 0)
      .sort((a, b) => b.hit - a.hit || a.extra - b.extra);
    this.#els = scored.map(c => c.el);
    const out = c => ({ index: this.#els.indexOf(c.el), name: c.name, role: c.role });
    return { full: scored.filter(c => c.hit === want.length).slice(0, 8).map(out), near: scored.slice(0, 5).map(out) };
  }

  async #click(index) {
    const el = this.#els[index];
    if (!el?.isConnected) {
      return { error: "That element is gone. Ask again." };
    }
    el.scrollIntoView({ block: "center" });
    const target = el.labels?.[0] && !visible(el) ? el.labels[0] : el;
    const r = target.getBoundingClientRect();
    const win = this.contentWindow;
    this.#acting = true;
    try {
      // Trusted input, the way WebDriver's actions produce it; a page script can't.
      for (const type of ["mousedown", "mouseup"]) {
        win.synthesizeMouseEvent(type, r.left + r.width / 2, r.top + r.height / 2, { button: 0, clickCount: 1 });
      }
    } finally {
      await new Promise(res => this.contentWindow.setTimeout(res, 50));
      this.#acting = false;
    }
    return { clicked: (el.getAttribute("aria-label") || el.labels?.[0]?.innerText || el.innerText || el.value || "").trim().slice(0, 160) };

    function visible(e) {
      const b = e.getBoundingClientRect();
      return b.width > 0 || b.height > 0;
    }
  }
}
