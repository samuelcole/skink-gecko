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

// How many letters before the words "near" can end.
const NEAR = 100;

// For every page in this process: accessibility is on or off for all of them.
let usedAt = 0;
let accessibility = null;
function letGoOfAccessibility() {
  if (!accessibility) {
    const { letGo } = ChromeUtils.importESModule("resource:///actors/SkinkOutline.sys.mjs");
    const { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
    accessibility = letGo({ isOn: () => Services.appinfo.accessibilityEnabled, usedAt: () => usedAt,
      now: () => Date.now(), later: setTimeout, cancel: clearTimeout });
  }
  return accessibility;
}
// Made here, so that what waits holds nothing of the page. The page may be
// gone by then, but it's the process that is cleaned up.
const cleanUp = utils => () => utils.pokeGC();

// Where this page's own search would lead for these words, or null. Nothing is
// typed or sent, and the page isn't told: the address is put together here from
// the form, as the browser does when the form is sent.
//
// Only a form that is marked as a search in the page's own code counts, so no
// words are compared and it works in any language. The mark is the page's claim,
// so there are limits: the form asks for an address (GET) on the same site, has
// one box to write in, and asks nothing about the person. A form that sends
// something (POST), and a box with no form, take clicking and typing, which has
// its own rules. A form that Firefox's password manager takes for a sign-in, or
// a box it takes for a user name or an email address, is no search either,
// whatever it's marked as.
//
// Hidden fields and the page's own presets go along as they would from the
// browser: searches need them ("in all books"). They go only to the site they
// came from, and nothing of the chat is in them. A choice that differs from the
// preset can be the person's, so a form with one isn't used.
const LONGEST_SEARCH = 2000;
function asPreset(el) {
  if (el.localName === "select") {
    const options = [...el.options];
    let preset = options.filter(o => o.defaultSelected);
    if (!el.multiple) preset = preset.length ? preset.slice(-1) : el.size > 1 ? [] : options.filter(o => !o.disabled && !o.parentElement.disabled).slice(0, 1);
    return options.every(o => o.selected === preset.includes(o));
  }
  if (el.localName !== "input" || ["hidden", "submit", "image", "button", "reset"].includes(el.type)) return true;
  return ["checkbox", "radio"].includes(el.type) ? el.checked === el.defaultChecked : el.value === el.defaultValue;
}
export function searchAddress(doc, words) {
  const { LoginHelper } = ChromeUtils.importESModule("resource://gre/modules/LoginHelper.sys.mjs");
  const here = new URL(doc.documentURI);
  const base = host => {
    try {
      return Services.eTLD.getBaseDomainFromHost(host);
    } catch {
      return null; // an IP address, or a name with no dot
    }
  };
  const near = url => url.origin === here.origin || (url.protocol === "https:" && base(url.hostname) !== null && base(url.hostname) === base(here.hostname));
  const writes = el => el.localName === "textarea" || (el.localName === "input" && el.mozIsTextField(false));
  const found = new Set();
  for (const box of doc.querySelectorAll("form input")) {
    const { form } = box;
    if (!form || !box.name || !["text", "search"].includes(box.type) || box.disabled || box.readOnly || form.method !== "get") continue;
    if (!(box.type === "search" || box.role === "searchbox" || box.closest("search, [role=search]") || box.enterKeyHint === "search")) continue;
    const fields = [...form.elements].filter(el => !el.matches(":disabled"));
    if ([...form.elements].some(el => el !== box && (writes(el) || ["password", "file"].includes(el.type)))) continue;
    if (LoginHelper.isInferredLoginForm(form) || LoginHelper.isInferredUsernameField(box) || LoginHelper.isInferredEmailField(box)) continue;
    // Firefox's own reading of autocomplete: a name, an address, a card.
    if ([...form.elements].some(el => !["", "on", "off"].includes(el.getAutocompleteInfo?.()?.fieldName ?? ""))) continue;
    if (fields.some(el => el !== box && !asPreset(el))) continue;
    const to = URL.parse(form.action);
    if (!to || !near(to) || to.username || to.password) continue;
    const sent = [];
    const button = fields.find(el => ["submit", "image"].includes(el.type));
    if (button?.hasAttribute("formaction") || button?.hasAttribute("formmethod")) continue;
    for (const el of fields) {
      if (el === box) sent.push([el.name, words]);
      else if (!el.name) continue;
      else if (el.localName === "select") sent.push(...[...el.selectedOptions].filter(o => !o.disabled).map(o => [el.name, o.value]));
      else if (["checkbox", "radio"].includes(el.type) ? el.checked : el.type === "submit" ? el === button : el.localName === "input" && !["button", "reset", "image"].includes(el.type)) sent.push([el.name, el.value]);
    }
    const charset = form.acceptCharset.split(/[\s,]+/)[0] || doc.characterSet;
    let query;
    try {
      query = sent.map(pair => pair.map(text => Services.textToSubURI.ConvertAndEscape(charset, text)).join("=")).join("&");
    } catch {
      continue; // an encoding that can't hold the words
    }
    to.search = query;
    to.hash = "";
    if (to.href.length <= LONGEST_SEARCH) found.add(to.href);
  }
  // The same search twice (one for phones) is one. Two searches: a guess could be wrong.
  return found.size === 1 ? [...found][0] : null;
}

// Firefox remembers that an input was masked even after “Show password”.
function masked(el) {
  return el?.localName === "input" && (el.type === "password" || el.hasBeenTypePassword);
}

// A tool Skink wrote for a site: see #runTool().
const TOOL_STRETCH_MS = 250; // each stretch in which the page can do nothing else
const TOOL_MS = 20000;
const TOOL_CHARS = 8000;
// The tool's answer starts with one of these, so it's told from its own error.
// Only strings cross from the page.
const wrapped = code => `(function (input) {
"use strict";
return (async () => {
  try {
    const result = await (async input => {
${code}
    })(JSON.parse(input));
    return "=" + (JSON.stringify(result) ?? "null");
  } catch (error) {
    return "!" + String(error?.message ?? error).slice(0, 300);
  }
})();
})`;

export class SkinkPageChild extends JSWindowActorChild {
  #els = [];
  #acting = false;
  #observing = false;

  #stopTools = new Map(); // id of a tool that is running -> what stops it
  #keeper = null; // a debugger that only keeps the code of finished tools from going on

  // Runs a tool Skink wrote in the page's own window, with what the page can do
  // and no more. It starts the way a line typed in the browser's console does: by
  // the debugger, with nothing added to the page. So a site's rule against added
  // code doesn't stop it, and still holds for all the tool or the page then adds. The parent gives the code out once, and only when this document
  // is ready to run it: a busy page can get to a request long after it's stopped.
  //
  // It's stopped after TOOL_MS, by the person, or when one stretch of it holds the
  // page for TOOL_STRETCH_MS. Then its own code doesn't go on, not even after a
  // wait. What it did stays done, and work it gave to the page's own code goes on.
  async #runTool({ id }) {
    const given = await this.sendQuery("Skink:TakeTool", { id });
    if (!given) return { error: "Stopped" };
    const win = this.contentWindow;
    const principal = this.document.nodePrincipal;
    if (this.browsingContext.parent || !this.manager.isCurrentGlobal || !principal.isContentPrincipal ||
        principal.originNoSuffix !== given.origin || !given.origin.startsWith("https://")) {
      return { error: "The page changed before this tool ran." };
    }
    if (!globalThis.Debugger) {
      ChromeUtils.importESModule("moz-src:///devtools/platform/jsdebugger.sys.mjs").addDebuggerToGlobal(globalThis);
    }
    const { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
    const dbg = new globalThis.Debugger();
    // One that only reads runs beside the page, not in it: see giveReading().
    const { bareSandbox, giveReading } = ChromeUtils.importESModule("resource:///actors/SkinkOutline.sys.mjs");
    const box = given.reads ? bareSandbox() : null;
    const page = dbg.addDebuggee(box ?? win);
    const windows = box ? [] : [win];
    // The site's own functions can live in a frame of the same origin.
    const contexts = box ? [] : [this.browsingContext];
    for (const context of contexts) {
      if (contexts.length + context.children.length > 64) break;
      contexts.push(...context.children);
      // Another site's frame is in another process, and can't be looked into.
      const other = context.currentWindowContext?.isInProcess && context.window;
      if (other && other !== win && principal.equals(other.document.nodePrincipal)) {
        dbg.addDebuggee(other);
        windows.push(other);
      }
    }

    const { promise: ended, resolve: end } = Promise.withResolvers();
    const own = new Set(); // the tool's own calls, which can still be waiting for something
    let source = null, first = null, until = 0, steps = 0, over = false, stretch = false, left = 0;
    const called = new Set(); // what of the page's it called and can still be waiting
    const late = () => {
      if (ChromeUtils.now() < until) return undefined;
      over = true;
      end({ error: "The tool kept the page busy for too long, so it was stopped.", fault: true });
      return null;
    };
    const check = () => (!first || ++steps % 100 ? undefined : late());
    dbg.onNewScript = script => { source ??= script.source; };
    dbg.onEnterFrame = frame => {
      const mine = box || (source && frame.script?.source === source);
      if (over) return mine || first ? null : undefined;
      if (mine) own.add(frame);
      if (!first) {
        if (!mine && !(stretch && called.has(frame))) return undefined; // the page's own work
        // A wait for something that's ready already (await null) goes on in the
        // same task, before a timer or Stop can come. So a stretch lasts until
        // Firefox has finished the task, not until the tool waits. The page's
        // work in between isn't counted.
        if (!stretch) {
          stretch = true;
          left = TOOL_STRETCH_MS;
          Services.tm.dispatchDirectTaskToCurrentThread(() => { stretch = false; });
        }
        until = ChromeUtils.now() + left;
        if (left <= 0) return late();
        first = frame;
        steps = 0;
        frame.onPop = () => {
          first = null;
          left = until - ChromeUtils.now();
        };
      } else if (!mine && (frame.script?.isAsyncFunction || frame.script?.isGeneratorFunction)) {
        called.add(frame);
      }
      frame.onStep = check;
      return undefined;
    };

    // A page that's left can be kept for Back, with the tool still waiting in it.
    const gone = event => event.isTrusted && end({ error: box ? "The page changed while the tool read it."
      : "The page changed while the tool ran, so what it did isn't known. Look at the page before doing anything else." });
    win.addEventListener("pagehide", gone, { capture: true, mozSystemGroup: true });
    let timer, stopReading;
    try {
      if (box) stopReading = giveReading(win, box, page, why => end({ error: why, fault: true }));
      const made = page.executeInGlobal(wrapped(given.code), { url: "skink-saved-tool.js" });
      dbg.onNewScript = undefined;
      if (source && !box) {
        if (!this.#keeper) {
          this.#keeper = new globalThis.Debugger();
          this.#keeper.allowUnobservedWasm = true; // or the page's WebAssembly stays slow
        }
        // It gets the windows before the tool starts: a frame can be another
        // site's by the end. Code that can't be read leaves nothing to stop.
        for (const one of windows) this.#keeper.addDebuggee(one);
      }
      if (!made?.return?.callable || !source) {
        return { error: "The tool's code couldn't be read as JavaScript.", fault: true };
      }
      this.#stopTools.set(id, () => end({ error: "Stopped" }));
      timer = setTimeout(() => end({ error: `The tool didn't finish in ${TOOL_MS / 1000} seconds, so it was stopped.`, fault: true }), TOOL_MS);
      const started = made.return.call(undefined, given.input);
      if (started?.return?.isPromise) {
        Promise.resolve(started.return.unsafeDereference()).then(text => {
          if (typeof text !== "string") end({ error: "The tool gave no answer.", fault: true });
          else if (text.length > TOOL_CHARS) end({ error: "The tool's answer was too long.", fault: true });
          else if (text[0] === "=") end({ text: text.slice(1) });
          else end({ error: "The tool failed: " + text.slice(1), fault: true });
        }, () => end({ error: "The tool failed.", fault: true }));
      } else {
        end({ error: "The tool gave no answer.", fault: true });
      }
      const result = await ended;
      over = true;
      return result;
    } catch (error) {
      console.error(error);
      over = true;
      return { error: "The tool couldn't be run on this page." };
    } finally {
      clearTimeout(timer);
      win.removeEventListener("pagehide", gone, { capture: true, mozSystemGroup: true });
      this.#stopTools.delete(id);
      // The run is over, however it ended: what's left of the tool, a timer or
      // something it didn't wait for, does nothing. The site's code that calls
      // into it goes on. The debugger that watched the run goes away with it, since
      // it slows all of the page. The one that stays has only breakpoints in the
      // tool's own code.
      try {
        if (box) {
          stopReading?.();
          Cu.nukeSandbox(box);
        } else if (source) {
          const keeper = this.#keeper;
          const stop = { hit: () => ({ return: undefined }) };
          for (const frame of own) {
            if (!frame.terminated) keeper.adoptFrame(frame).onStep = stop.hit;
          }
          for (const script of keeper.findScripts({ source: keeper.adoptSource(source) })) {
            for (const offset of script.getPossibleBreakpointOffsets()) script.setBreakpoint(offset, stop);
          }
        }
        // Beside the page it slows nothing, so it stays and ends what would go
        // on there. It goes with the sandbox, once nothing is waiting.
        if (!box) dbg.removeAllDebuggees();
      } catch (error) {
        // Slow is better than a tool that goes on: the debugger stays, and stops it.
        console.error(error);
      }
    }
  }

  // A submit doesn't mean the words were saved. Keep only the fact of an
  // edit, never the words. document.open() removes the listeners without
  // replacing this actor: only report clean while our listener is still there.
  #changed = false;
  #noteEdit = event => {
    if (!event.isTrusted) return;
    this.#changed = true;
    if (event.type !== "input" || !this.#episode) return;
    for (const fields of [this.#episode.typed, this.#episode.searches]) {
      if (!fields) continue;
      if (this.#acting || masked(event.target)) fields.delete(event.target);
      else fields.add(event.target);
    }
  };
  get #edited() {
    if (this.#changed) return true;
    return Services.els.getListenerInfoFor(this.contentWindow).some(listener =>
      listener.type === "input" && listener.listenerObject === this.#noteEdit) ? false : null;
  }

  #episode = null;

  #observeStep(event) {
    if (this.document.hidden || this.browsingContext.usePrivateBrowsing !== false) return;
    if (masked(this.document.activeElement)) return;
    const {clickTarget, resolveLabel, clickLabel, elementRole} = ChromeUtils.importESModule("resource:///actors/SkinkObserve.sys.mjs");
    const type = event.type === "change";
    const el = type ? event.target : event.type === "submit" ? event.submitter : clickTarget(event.target);
    if (event.type === "submit" && this.#episode.searches && this.contentWindow.windowUtils.isHandlingUserInput) {
      const form = event.target;
      const field = [...form.elements].find(input => input.localName === "input" &&
        (input.type === "search" || (input.type === "text" && form.getAttribute("role") === "search")) &&
        !masked(input) && this.#episode.searches.delete(input) && input.checkVisibility({opacityProperty: true, visibilityProperty: true}));
      if (field && ![...form.elements].some(masked)) {
        const {searchWords} = ChromeUtils.importESModule("resource:///actors/SkinkSearchChild.sys.mjs");
        const search = searchWords(form);
        if (search && search === field.value.replace(/\s+/g, " ").trim()) {
          this.sendAsyncMessage("Skink:Observed", {episode: this.#episode.id, search});
        }
      }
    }
    if (!el || masked(el)) return;
    const role = elementRole(el);
    if (type) {
      if (!this.#episode.typed.delete(el) || el.localName !== "input" || !["text", "search"].includes(el.type)) return;
    } else {
      if (!["button", "link"].includes(role)) return;
      // The submit event covers keyboard submission as well as a click.
      if (event.type === "click" && el.form && el.type === "submit") return;
      if (event.type === "submit" && !this.contentWindow.windowUtils.isHandlingUserInput) return;
    }
    // clickLabel uses an input's value, even for an input acting as a button.
    const name = el.localName === "input" ? resolveLabel(el) : clickLabel(el);
    if (!name || name.length > 80 || /[\d@\r\n]/.test(name)) return;
    this.sendAsyncMessage("Skink:Observed", {episode: this.#episode.id,
      step: {do: type ? "type" : "click", role, name}});
  }

  #observe(event) {
    if (!this.#observing || !event.isTrusted || this.#acting || event.target?.nodeType !== 1) return;
    if (this.#episode) return this.#observeStep(event);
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

  #marked = false; // Don't reload a passage Skink pointed out.

  handleEvent(event) {
    if (["click", "change", "submit"].includes(event.type)) return this.#observe(event);
    if (event.type === "DOMWindowCreated") {
      for (const type of ["beforeinput", "input", "change", "paste", "compositionstart", "submit"]) {
        this.contentWindow.addEventListener(type, this.#noteEdit, { capture: true, mozSystemGroup: true });
      }
      return;
    }
    if (!this.browsingContext.parent && this.document.documentURIObject.scheme === "about") return;
    // A custom editor can consume keydown without ever firing input.
    if (event.type === "keydown" &&
        (["Backspace", "Delete", "Enter", "Dead"].includes(event.key) ||
         (event.key.length === 1 && !event.ctrlKey && !event.metaKey))) this.#noteEdit(event);
    // Pressed alone, as when switching apps, these do nothing in the page.
    if (event.type === "keydown" && ["Alt", "AltGraph", "CapsLock", "Control", "Fn", "Meta", "Shift"].includes(event.key)) return;
    if (event.isTrusted && !this.#acting) {
      this.#inputEpoch++;
      usedAt = Date.now();
      this.#unshow?.();
      this.#unshow = null;
      this.sendAsyncMessage("Skink:Input", { kind: event.pointerType === "touch" ? "touchstart" : event.type });
    }
  }

  async #painted() {
    const status = this.docShell.currentDocumentChannel?.QueryInterface(Ci.nsIHttpChannel).responseStatus;
    if (status === 404 || status === 410) return false;
    const win = this.contentWindow;
    const frame = () => new Promise(resolve => win.requestAnimationFrame(resolve));
    do await frame(); while (win.windowUtils.paintingSuppressed);
    await frame();
    return true;
  }

  #voiceTargets = new Map();
  #voiceIndex = 0;

  #voiceDescription(el, { overlay = false } = {}) {
    if (!el.isConnected || el.matches(":disabled,[aria-disabled=true]") ||
        !el.checkVisibility({ opacityProperty: !overlay, visibilityProperty: true }) ||
        !el.getClientRects().length) return null;
    const link = el.localName === "a";
    if (link && !/^https?:$/.test(el.protocol)) return null;
    const role = link ? "link" : el.type === "radio" ? "radio" :
      el.type === "search" || el.getAttribute("role") === "searchbox" ? "searchbox" :
      el.type === "text" || el.localName === "textarea" ? "textbox" : "button";
    const name = (el.getAttribute("aria-label") || el.innerText || el.labels?.[0]?.innerText ||
      el.placeholder || el.title || "").replace(/\s+/g, " ").trim().slice(0, 200);
    const { clickAlwaysAsks } = ChromeUtils.importESModule("resource:///actors/SkinkObserve.sys.mjs");
    return { role, name, alwaysAsks: clickAlwaysAsks.call(el), url: link ? el.href : "", form: el.form?.action, type: el.type };
  }

  #voiceSnapshot(resultsOnly) {
    this.#voiceTargets.clear();
    const lines = [];
    for (const el of this.document.querySelectorAll(
      'a[href],button,input:is([type=radio],[type=search],[type=text],:not([type])),textarea,[role=button]')) {
      if (resultsOnly) {
        if (el.localName !== "a" || el.closest("header,nav,footer,aside,[role=navigation],[role=complementary]")) continue;
        const host = this.document.location.hostname;
        const result = host === "www.youtube.com"
          ? el.matches("ytd-video-renderer a#video-title") && el.hostname === host && el.pathname === "/watch"
          : host === "www.google.com"
            ? el.closest("#search") && el.querySelector("h3")
            : el.matches('a[data-testid="result-title-a"],main [aria-label="Search results"] article a');
        if (!result) continue;
      }
      const info = this.#voiceDescription(el);
      if (!info || info.url.length > 4096) continue;
      const ref = "e" + ++this.#voiceIndex;
      this.#voiceTargets.set(ref, { el, info, epoch: this.#inputEpoch });
      const bounds = info.role === "link" && this.document.location.hostname === "www.google.com" &&
        el.closest("#search") ? el.querySelector("h3")?.getBoundingClientRect() : null;
      const visibleResult = bounds?.width && bounds.height && bounds.bottom > 0 &&
        bounds.top < this.contentWindow.innerHeight && bounds.right > 0 && bounds.left < this.contentWindow.innerWidth;
      lines.push(`- ${info.role} ${JSON.stringify(info.name)}${visibleResult ? " [visible-result]" : ""}${info.url ? " -> " + info.url : ""} [ref=${ref}]`);
      if (lines.length === 500) break;
    }
    return lines.join("\n");
  }

  #voice({ kind, ref, query, direction, amount, action, spokenPlay }) {
    const win = this.contentWindow;
    const doc = this.document;
    if (!this.browsingContext.isActive || doc.hidden) return "Page changed.";
    if (kind === "scroll") {
      const step = amount === "end" ? doc.scrollingElement.scrollHeight :
        win.innerHeight * (amount === "bit" ? 0.3 : 0.85);
      const previous = win.scrollY;
      win.scrollBy({ top: direction === "up" ? -step : step, behavior: "instant" });
      return previous === win.scrollY ? "Already at the edge." : "";
    }
    if (kind === "media") {
      const media = [...doc.querySelectorAll("audio,video")].filter(m => !m.ended && m.currentSrc);
      const active = media.filter(m => !m.paused);
      const candidates = active.length ? active : media;
      if (candidates.length !== 1) return "Choose one media player first.";
      const player = candidates[0];
      if ((action === "play" && !player.paused) || (action === "pause" && player.paused) ||
          (action === "mute" && player.muted) || (action === "unmute" && !player.muted)) return "Media unchanged.";
      if (spokenPlay && action === "play") doc.notifyUserGestureActivation();
      if (action === "play") return player.play().then(() => "", () => "Playback blocked.");
      if (action === "pause") player.pause();
      else player.muted = action === "mute";
      return "";
    }
    const item = this.#voiceTargets.get(ref);
    if (!item || item.epoch !== this.#inputEpoch || JSON.stringify(this.#voiceDescription(item.el)) !== JSON.stringify(item.info)) return "Page changed.";
    const { el, info } = item;
    if (kind === "approval") return { name: info.name, url: info.url, alwaysAsks: info.alwaysAsks };
    if (kind === "highlight") el.scrollIntoView({ block: "center", behavior: "instant" });
    const r = el.getBoundingClientRect();
    const hit = doc.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    // A transparent card link can cover a visible headline. Only activate the
    // original headline, and only if both links agree throughout the highlight.
    const cover = hit?.closest("a[href]");
    if (!hit || !el.contains(hit)) {
      if (info.role !== "link" || !cover || cover === el ||
          JSON.stringify(this.#voiceDescription(cover, { overlay: true })) !== JSON.stringify(info) ||
          (kind !== "highlight" && item.cover !== cover)) return "The target is covered.";
    }
    if (kind === "highlight") {
      item.cover = cover;
      el.animate([{ outline: "4px solid #ffab00" }, { outline: "4px solid #ffab00" }], 400);
      return "";
    }
    this.#voiceTargets.clear();
    if (kind === "search") {
      const form = el.form;
      if (!form || form.method !== "get" || new win.URL(form.action).origin !== doc.location.origin ||
          !["search", "text", "textarea"].includes(el.type) || !el.name ||
          form.target || el.autocomplete?.includes("cc-") ||
          [...form.elements].some(control => control !== el && control.name && !control.disabled &&
            !["button", "submit", "reset"].includes(control.type))) return "Confirm this search on the page.";
      el.value = query;
      form.requestSubmit();
    } else if (kind === "click") {
      if (el.form || el.closest("form,[contenteditable]") || el.type === "submit" && el.hasAttribute("formaction"))
        return "Confirm this action on the page.";
      el.click();
    }
    return "";
  }

  #installed = false;

  #installPermissions() {
    const win = this.contentWindow;
    if (this.#installed || !win.isSecureContext || "agent" in Cu.waiveXrays(win)) return;
    this.#installed = true;
    const query = data => new win.Promise((resolve, reject) => {
      this.sendQuery("Skink:Permissions", data).then(result => {
        if (result) resolve(Cu.cloneInto(result, win));
        else reject(new win.DOMException("Permission request unavailable", "NotAllowedError"));
      }, () => reject(new win.DOMException("Page closed", "AbortError")));
    });
    const agent = Cu.createObjectIn(win);
    const permissions = Cu.createObjectIn(win);
    Cu.exportFunction(() => query({kind:"list"}), permissions, {defineAs:"list"});
    Object.defineProperty(Cu.waiveXrays(agent), "permissions", {value:permissions});
    Cu.exportFunction(options => {
      const input = Cu.waiveXrays(options);
      const scopes = input?.scopes;
      // A page getter can grow the array while its entries are being copied.
      const count = Array.isArray(scopes) ? scopes.length : 0;
      const reason = input?.reason ?? "";
      if (!Number.isInteger(count) || count < 1 || count > 4 ||
          typeof reason !== "string" || reason.length > 256) {
        throw new win.TypeError("Expected scopes and an optional short reason");
      }
      const names = [];
      for (let i = 0; i < count; i++) {
        const scope = scopes[i];
        if (typeof scope !== "string" || scope.length > 64) throw new win.TypeError("Invalid scope");
        names.push(scope);
      }
      return query({kind:"request", scopes:names, reason});
    }, agent, {defineAs:"requestPermissions"});
    Object.defineProperty(Cu.waiveXrays(win), "agent", {value:agent, configurable:true});
    win.dispatchEvent(new win.CustomEvent("skink-permissions-ready"));
  }

  /** Runs something that switches accessibility on, and lets go of it after. */
  async #withAccessibility(run) {
    const request = cleanUp(this.contentWindow.windowUtils);
    const accessibility = letGoOfAccessibility();
    accessibility.reading();
    try {
      return await run();
    } finally {
      accessibility.done(request);
    }
  }

  async receiveMessage({ name, data }) {
    if (name === "Skink:Edited") return this.#edited;
    // Embedded documents report takeover and the edit flag only. Inspection and input stay
    // on the top-level HTTP(S) page.
    if (this.browsingContext.parent && name !== "Skink:SimUser") return null;
    if (!this.browsingContext.parent && this.document.documentURIObject.scheme === "about") return null;
    const doc = this.document;
    switch (name) {
      case "Skink:InstallPermissions":
        this.#installPermissions();
        return;
      case "Skink:Observe": {
        // Read the control before its handler can rename it. The system
        // group runs after page handlers. Remove from the same group on stop.
        const episode = !!(data.episode || this.#episode);
        this.#episode = data.episode && !this.browsingContext.parent && this.browsingContext.usePrivateBrowsing === false
          ? {id: data.episode, typed: new WeakSet(), searches: data.visits ? new WeakSet() : null} : null;
        const enabled = data.enabled && (!data.episode || !!this.#episode);
        if (this.#observing === enabled) return;
        this.#observing = enabled;
        for (const type of ["click", "change", "submit"]) {
          const op = enabled ? "addEventListener" : "removeEventListener";
          this.contentWindow?.[op](type, this, {capture: true, mozSystemGroup: !episode});
        }
        return;
      }
      case "Skink:RunTool":
        return this.#runTool(data);
      case "Skink:StopTool":
        this.#stopTools.get(data.id)?.();
        return;
      case "Skink:Server": {
        const link = doc.querySelector('link[rel~="mcp-server"][href],link[rel~="mcp"][href]');
        if (link?.dataset.transport && link.dataset.transport !== "streamable-http") return null;
        return link && {url: link.href, title: link.title.slice(0, 200)};
      }

      case "Skink:VoiceSnapshot":
        return this.#voiceSnapshot(data.resultsOnly);
      case "Skink:Voice":
        return this.#voice(data);
      case "Skink:IdlePosition": {
        const channel = this.docShell.currentDocumentChannel?.QueryInterface(Ci.nsIHttpChannel);
        if (this.#edited !== false || this.#marked || this.#acting || this.#unshow || !doc.hidden || doc.readyState !== "complete" ||
            channel?.requestMethod !== "GET" || !channel.requestSucceeded || !doc.getSelection()?.isCollapsed ||
            doc.querySelector('iframe,frame,object,embed,[contenteditable],textarea,input[type=password]') ||
            [...doc.querySelectorAll('audio,video')].some(media => !media.paused)) return null;
        // The tab indicator may lag behind a live track. Check this document
        // directly too, including muted tracks. The parent excludes frames.
        const manager = Cc["@mozilla.org/mediaManagerService;1"].getService(Ci.nsIMediaManagerService);
        const camera = {}, mic = {}, screen = {}, windowShare = {}, tab = {};
        manager.mediaCaptureWindowState(this.contentWindow, camera, mic, screen, windowShare, tab, {});
        if ([camera, mic, screen, windowShare, tab].some(s => s.value !== manager.STATE_NOCAPTURE)) return null;
        return [this.contentWindow.scrollX, this.contentWindow.scrollY];
      }
      case "Skink:ResumePosition":
        if (!this.#inputEpoch && this.#edited === false && !this.#marked && doc.readyState === "complete") {
          this.contentWindow.scrollTo({ left: data[0], top: data[1], behavior: "instant" });
        }
        return null;
      case "Skink:ResponseStatus":
        return this.docShell.currentDocumentChannel?.QueryInterface(Ci.nsIHttpChannel).responseStatus;
      case "Skink:SearchAddress": {
        // A page can put its search in a moment after it has loaded.
        for (let i = 0; ; i++) {
          const address = searchAddress(doc, data.words);
          if (address || i === 4) return address;
          await new Promise(done => this.contentWindow.setTimeout(done, 250));
        }
      }
      // Whether there's a page here, once some of it has been drawn.
      case "Skink:Painted":
        return this.#painted();
      case "Skink:RequestSucceeded":
        return this.docShell.currentDocumentChannel?.QueryInterface(Ci.nsIHttpChannel).requestSucceeded;
      case "Skink:Snapshot":
        return this.#snapshot(data.first);
      case "Skink:Outline": {
        const { readOutline } = ChromeUtils.importESModule("resource:///actors/SkinkOutline.sys.mjs");
        const read = await this.#withAccessibility(() => readOutline(doc, { firstRef: this.#nextRef, forSmall: data?.forSmall === true }));
        if (!read) return null;
        // Never used again: a ref from an older read finds nothing, not something else.
        this.#nextRef += read.refs.size;
        this.#outlined = new Map([...read.refs].map(([ref, { el }]) => [ref, el]));
        return { outline: read.outline, stopped: read.stopped, beside: read.beside, lists: read.lists };
      }
      case "Skink:ActTargets": {
        const { targets } = ChromeUtils.importESModule("resource:///actors/SkinkAct.sys.mjs");
        return this.#withAccessibility(() => targets(doc, data.refs.map(ref => this.#outlined.get(ref)), data.options));
      }
      case "Skink:ActStep": {
        // Both exceptions come from chrome. Losing the front page sends
        // ActStop even when doc.hidden was already true before the preview.
        const hidden = () => data.finishAfterSwitch !== true && data.aside !== true && doc.hidden;
        if (hidden()) return { ok: false, reason: "stale" };
        const { act } = ChromeUtils.importESModule("resource:///actors/SkinkAct.sys.mjs");
        const epoch = this.#inputEpoch, stops = this.#stops;
        return this.#withAccessibility(() => act(this.#outlined.get(data.step.ref), data.step, { document: doc, expect: data.expect, approved: data.approved,
          taken: () => this.#inputEpoch !== epoch, stopped: () => this.#stops !== stops, hidden, acting: on => { this.#acting = on; } }));
      }
      case "Skink:ActShow": {
        const { outline } = ChromeUtils.importESModule("resource:///actors/SkinkAct.sys.mjs");
        this.#unshow?.();
        this.#unshow = null;
        const els = (data.refs ?? []).map(ref => this.#outlined.get(ref)).filter(el => el?.isConnected);
        if (els.length) this.#unshow = outline(els, data.mayScroll === true);
        return null;
      }
      case "Skink:ActStop":
        this.#stops++;
        return null;
      case "Skink:Targets":
        return data.map(ref => this.#target(ref));
      case "Skink:Highlight":
        this.#marked = true;
        return this.#highlight(data);
      case "Skink:Act":
        return this.#act(data);
      case "Skink:Read": {
        // One extra character lets React distinguish an exact fit from a truncated read.
        const limit = 1_000_001;
        return { url: doc.documentURI, title: doc.title, selection: doc.getSelection()?.toString().slice(0, limit) ?? "", text: (doc.body?.innerText ?? "").slice(0, limit) };
      }
      // The words in the page's own menus. One in its header can greet the person.
      case "Skink:Menus": {
        // A role is a list of words, in any case.
        const header = "header, [role~=banner i]", parts = [];
        let length = 0;
        for (const menu of doc.querySelectorAll("nav, [role~=navigation i]")) {
          if (menu.closest(header) || menu.querySelector(header)) continue;
          const text = (menu.innerText ?? "").replace(/\s+/g, " ").trim();
          if (text) parts.push(text);
          length += text.length;
          if (length > data.most) break;
        }
        return parts.join("\n").slice(0, data.most);
      }
      case "Skink:Point":
        if (data.requireVisible && !data.checkOnly && doc.hidden) return null;
        this.#marked = true;
        return this.#point(data.quote, data);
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

  #refs = new Map();
  #outlined = new Map(); // ref -> element, from the latest webpane_snapshot
  #nextRef = 1;
  #unshow = null; // takes the outlines of an open question away
  #stops = 0; // steps begun before the last one are given up
  #inputEpoch = 0;

  #describe(el) {
    const tag = el.localName;
    const role = (el.getAttribute("role") || (tag === "input" ?
      (["submit", "reset", "button"].includes(el.type) ? "button" : el.type === "search" ? "searchbox" :
        ["radio", "checkbox"].includes(el.type) ? el.type : "textbox") :
      ({a:"link", textarea:"textbox", select:"combobox"}[tag] || tag)));
    const label = el.getAttribute("aria-labelledby")?.split(/\s+/)
      .map(id => this.document.getElementById(id)?.innerText).join(" ").trim();
    const name = (label || el.getAttribute("aria-label") || el.labels?.[0]?.innerText ||
      (tag === "button" || tag === "a" ? el.innerText : "") ||
      (tag === "input" && ["button","submit","reset"].includes(el.type) ? el.value : "") ||
      el.placeholder || el.title || el.name || "").replace(/\s+/g, " ").trim();
    return { role, name, type:el.type };
  }

  // A proposal can only refer to this window's most recent snapshot. Keep
  // the node in the child and check the same object on both sides of the call.
  watchSiteEffect(expected, classic) {
    const epoch = this.#inputEpoch, doc = this.document, win = this.contentWindow;
    const current = () => this.#inputEpoch === epoch && this.manager.isCurrentGlobal &&
      this.browsingContext.isActive && !doc.hidden;
    if (!current()) return null;
    if (expected === "mediaStart") {
      const active = () => [...doc.querySelectorAll("audio,video")].filter(m => !m.paused && !m.ended);
      if (active().length) return null;
      let player, time;
      return () => {
        if (!current()) return "unknown";
        const playing = active();
        if (playing.length > 1) return "unknown";
        const media = playing[0];
        if (!media || media.seeking) {
          player = null;
          return media ? null : "idle";
        }
        if (player === media && media.currentTime > time) return "mediaStarted";
        player = media;
        time = media.currentTime;
        return null;
      };
    }
    if (typeof expected !== "string" || !/^e[0-9]{1,10}$/.test(expected)) return null;
    const target = () => classic ? this.#refs.get(expected)?.el : this.#outlined.get(expected);
    const el = target();
    if (!el?.isConnected || el.ownerDocument !== doc) return null;
    const visible = () => {
      const r = el.getBoundingClientRect();
      const left = Math.max(0, r.left), right = Math.min(win.innerWidth, r.right);
      const top = Math.max(0, r.top), bottom = Math.min(win.innerHeight, r.bottom);
      if (left >= right || top >= bottom ||
          !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
      // A box in the viewport may still be clipped by a scrolling ancestor
      // or covered. Require a hit inside the target before reporting it.
      return el.contains(doc.elementFromPoint((left + right) / 2, (top + bottom) / 2));
    };
    if (visible()) return null;
    return () => {
      if (!current() || el !== target() || !el.isConnected || el.ownerDocument !== doc) return "unknown";
      return visible() ? expected : null;
    };
  }

  #snapshot(first) {
    this.#refs.clear();
    const lines = [];
    let under;
    const nodes = this.document.querySelectorAll(
      "h1,h2,h3,h4,h5,h6,a[href],button,input:not([type=hidden]),select,textarea"
    );
    for (const el of nodes) {
      if (this.#refs.size >= 1000 || lines.length >= 1500) break;
      if (!el.checkVisibility({visibilityProperty:true, opacityProperty:true}) || !el.getClientRects().length) continue;
      if (/^h[1-6]$/.test(el.localName)) {
        under = el.innerText.trim().slice(0, 160);
        lines.push("heading " + JSON.stringify(under));
        continue;
      }
      const ref = "e" + (first + this.#refs.size);
      const {role, name} = this.#describe(el);
      this.#refs.set(ref, {el, role, name, type:el.type, under, url:this.document.documentURI});
      lines.push(role.slice(0, 64) + " " + JSON.stringify(name.slice(0, 256)) + " [ref=" + ref + "]");
    }
    return {outline:lines.join("\n"), truncated:lines.length < nodes.length && (lines.length >= 1500 || this.#refs.size >= 1000)};
  }

  #target(ref) {
    const saved = this.#refs.get(ref);
    if (!saved?.el.isConnected || saved.url !== this.document.documentURI ||
        saved.el.ownerDocument !== this.document) return null;
    const {el, role, name, under} = saved;
    const current = this.#describe(el);
    if (current.role !== role || current.name !== name || current.type !== saved.type) return null;
    const {clickAlwaysAsks} = ChromeUtils.importESModule("resource:///actors/SkinkObserve.sys.mjs");
    return {role:role.slice(0, 64), name:name.slice(0, 256), under, clickAlwaysAsks:clickAlwaysAsks.call(el),
      enterAlwaysAsks:clickAlwaysAsks.call(el, "Enter")};
  }

  async #highlight(ref) {
    if (!this.#target(ref)) return false;
    const entry = this.#refs.get(ref);
    const epoch = this.#inputEpoch;
    entry.el.scrollIntoView({block:"center", behavior:"instant"});
    entry.el.animate([{outline:"3px solid #f5a623"}, {outline:"3px solid #f5a623"}], 400);
    await new Promise(resolve => this.contentWindow.setTimeout(resolve, 400));
    if (epoch !== this.#inputEpoch || entry !== this.#refs.get(ref)) return false;
    entry.epoch = epoch;
    return true;
  }

  #act(step) {
    const skip = reason => ({ok:false, reason});
    const entry = this.#refs.get(step.ref);
    if (!entry || entry.epoch !== this.#inputEpoch) return skip("stale");
    const {el} = entry;
    const win = this.contentWindow;
    const doc = this.document;
    const target = this.#target(step.ref);
    if (!target || target.role !== step.expect.role || target.name !== step.expect.name) return skip("changed");
    if (el.matches(":disabled") || el.closest("[inert],[aria-disabled=true i]")) return skip("disabled");
    if (!el.checkVisibility({visibilityProperty:true, opacityProperty:true})) return skip("covered");
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const hit = doc.elementFromPoint(x, y);
    if (hit?.closest("a[href],button,input,textarea,select,label,iframe,object,embed,[role],[tabindex]") !== el) {
      return skip("covered");
    }
    if (!step.approved && ((step.do === "type" && /[\r\n]/.test(step.text)) ||
        ((step.do === "click" || step.key === "Space") && target.clickAlwaysAsks) ||
        (step.key === "Enter" && target.enterAlwaysAsks))) return skip("now_asks");
    this.#acting = true;
    try {
      if (step.do === "click") {
        for (const type of ["mousedown", "mouseup"]) {
          win.synthesizeMouseEvent(type, x, y, {button:0, clickCount:1});
        }
      } else {
        el.focus({preventScroll:true});
        if (doc.activeElement !== el || !this.#target(step.ref)) return skip("unfocused");
        if (step.do === "type") {
          if (el.readOnly || !(el.localName === "textarea" ||
              (el.localName === "input" && ["text","search","tel","url","email","password"].includes(el.type)))) {
            return skip("not_text");
          }
          el.select();
          if (doc.activeElement !== el) return skip("unfocused");
          if (!doc.execCommand("insertText", false, step.text) || el.value !== step.text) return skip("failed");
        } else {
          const now = this.#target(step.ref);
          if (!step.approved && ((step.key === "Enter" && now.enterAlwaysAsks) ||
              (step.key === "Space" && now.clickAlwaysAsks))) return skip("now_asks");
          const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
          if (!doc.hasFocus() || !tip.beginInputTransactionForTests(win)) return skip("unfocused");
          const key = new win.KeyboardEvent("", {key:step.key === "Space" ? " " : step.key, code:step.key,
            keyCode:step.key === "Space" ? 32 : 0});
          tip.keydown(key);
          tip.keyup(key);
        }
      }
      return {ok:true};
    } finally {
      this.#acting = false;
    }
  }

  // A saved passage must still be there in full. The ordinary find allows
  // fragments, but a return to “$8” must not mark part of “$8.50”.
  #whole(range, quote) {
    if (!range) return null;
    // A line break or a table cell separates words in innerText but not in
    // the range's text. Require the same letters and the visible spelling.
    const letters = s => s.replace(/\s+/g, "");
    if (letters(range.toString()) !== letters(quote)) return null;
    const shown = this.document.body.innerText.replace(/\s+/g, " ");
    const at = shown.indexOf(quote);
    if (at < 0) return null;
    const before = shown.slice(0, at), after = shown.slice(at + quote.length);
    const word = /[\p{N}\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u;
    if ((word.test(quote[0]) && word.test(before.slice(-1))) ||
        (word.test(quote.at(-1)) && word.test(after[0] ?? ""))) return null;
    // The separator may itself be in the quotation (a sentence ending in
    // “$8.”), or just outside it. Only a following digit continues the price.
    if ((/^\p{N}/u.test(quote) && /(?:\p{N}[.,:/-]|[-−])$/u.test(before)) ||
        (/^\p{Sc}\p{N}/u.test(quote) && /[-−]$/u.test(before)) ||
        (/^[.,:/-]\p{N}/u.test(quote) && /\p{N}$/u.test(before)) ||
        (/\p{N}$/u.test(quote) && /^[.,:/-]\p{N}/u.test(after)) ||
        (/\p{N}[.,:/-]$/u.test(quote) && /^\p{N}/u.test(after))) return null;
    return quote;
  }

  #point(quote, { near, checkOnly, requireWhole = false }) {
    const doc = this.document;
    const q = fold(String(quote).split(/…|\.\.\./)[0]).trim();
    const has = el => fold(el.innerText ?? "").includes(q);
    if (!q || !doc.body || !has(doc.body)) {
      return { ok: false, error: "That passage is not on this page. Quote a shorter exact run of words." };
    }
    const found = this.#places(q, near);
    if (found.count > 1 && !found.range) {
      // The wrong one marked is worse than none.
      return { ok: false, many: true, error: "Those words are on this page more than once, so nothing new was marked. " +
        "Quote a longer exact run of words that is there only once." };
    }
    const whole = this.#whole(found.range, String(quote));
    if (requireWhole && !whole) {
      return { ok: false, error: "That passage is not on this page as it was." };
    }
    const passage = { whole, url: Services.io.createExposableURI(doc.documentURIObject).spec };
    if (checkOnly) return { ok: true, ...passage };
    let el = found.range?.commonAncestorContainer ?? doc.body;
    if (el.nodeType !== 1) el = el.parentElement;
    let range = found.range;
    if (!range) {
      // Shown in a way its letters don't tell: all of the smallest part that has it.
      for (let next; (next = [...el.children].find(has)); ) {
        el = next;
      }
      range = doc.createRange();
      range.selectNodeContents(el);
    }
    // Firefox's own find-in-page mark: it moves with the text, sits under
    // whatever covers the text, and a page can't see or change it.
    const controller = this.docShell.QueryInterface(Ci.nsIInterfaceRequestor)
      .getInterface(Ci.nsISelectionDisplay).QueryInterface(Ci.nsISelectionController);
    const mark = controller.getSelection(Ci.nsISelectionController.SELECTION_FIND);
    mark.removeAllRanges();
    mark.addRange(range);
    // The second background is for light text.
    mark.setColors("currentColor", "#f7e6a1", "currentColor", "#5c5020");
    const { SELECTION_FIND, SELECTION_ANCHOR_REGION, SCROLL_SYNCHRONOUS, SCROLL_OVERFLOW_HIDDEN, SCROLL_VERTICAL_CENTER } =
      Ci.nsISelectionController;
    this.#keepInView(range, () => controller.scrollSelectionIntoView(SELECTION_FIND, SELECTION_ANCHOR_REGION,
      SCROLL_SYNCHRONOUS | SCROLL_OVERFLOW_HIDDEN | SCROLL_VERTICAL_CENTER));
    // The address is read with the words: the person may have moved on by the
    // time the answer gets there.
    return { ok: true, lit: el.innerText.slice(0, 200), ...passage };
  }

  /**
   * Where the folded words `q` are, whatever elements and spaces they run
   * across: how many times, and the range of the one meant, if that can be told.
   * It's the only one, or the one that follows `near`, such as its heading,
   * more closely than any other does.
   */
  #places(q, near) {
    const doc = this.document;
    const { NodeFilter } = this.contentWindow;
    // For each letter that isn't a space: its text, and where in it.
    const nodes = [], offsets = [];
    const folded = new Map();
    let text = "";
    const walk = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    for (let node; (node = walk.nextNode()); ) {
      if (!node.parentElement.checkVisibility({ visibilityProperty: true })) continue;
      const { data } = node;
      for (let i = 0; i < data.length; i++) {
        let letter = folded.get(data[i]);
        if (letter === undefined) folded.set(data[i], (letter = fold(data[i]).trim()));
        text += letter;
        for (let n = 0; n < letter.length; n++) {
          nodes.push(node);
          offsets.push(i);
        }
      }
    }
    const all = words => {
      const letters = words.replace(/ /g, "");
      const starts = [];
      for (let at = letters ? text.indexOf(letters) : -1; at >= 0; at = text.indexOf(letters, at + 1)) starts.push(at);
      return { starts, length: letters.length };
    };
    const found = all(q);
    const last = start => start + found.length - 1;
    // The ones to choose from: those that pass, if any does.
    let places = found.starts;
    const prefer = test => {
      if (places.length > 1) {
        const passed = places.filter(test);
        if (passed.length) places = passed;
      }
    };
    // "$8" isn't in "$85". Not asked of writing that has no spaces between words.
    const inWord = /[\p{N}\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u;
    const joined = (one, other) => !!other && inWord.test(one) && inWord.test(other);
    const letterAt = (at, by = 0) => nodes[at].data[offsets[at] + by];
    prefer(start => !joined(letterAt(start), letterAt(start, -1)) && !joined(letterAt(last(start)), letterAt(last(start), 1)));
    // Too many to look at each one, and not words that point at anything.
    if (places.length > 200) return { count: places.length, range: null };
    prefer(start => this.#shown(nodes[start].parentElement));
    let one = places.length === 1 ? places[0] : null;
    if (one === null && places.length && near) {
      const beside = all(fold(String(near)).trim());
      const closest = starts => {
        let best = null;
        let least = Infinity;
        let next = 0;
        for (const place of places) {
          while (next < starts.length && starts[next] <= place) next++;
          // The words may be part of `near` themselves.
          const gap = next ? Math.max(0, place - (starts[next - 1] + beside.length)) : Infinity;
          if (gap > NEAR || gap > least) continue;
          best = gap < least ? place : null;
          least = gap;
        }
        return best;
      };
      // A menu can name every section on the page, right above the first one.
      const isIn = (start, what) => nodes[start].parentElement.closest(what);
      const starts = beside.starts.filter(start => !isIn(start, "nav,[role=navigation]"));
      one = closest(starts);
      // If it's a heading somewhere, that has to agree.
      const headings = starts.filter(start => isIn(start, "h1,h2,h3,h4,h5,h6,[role=heading]"));
      if (headings.length && closest(headings) !== one) one = null;
    }
    if (one === null) return { count: places.length, range: null };
    const range = doc.createRange();
    range.setStart(nodes[one], offsets[one]);
    range.setEnd(nodes[last(one)], offsets[last(one)] + 1);
    return { count: places.length, range };
  }

  /** Whether `el` can be seen once it's scrolled to: not a copy kept only for screen readers, or off to the side. */
  #shown(el) {
    const win = this.contentWindow;
    if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
    const rightToLeft = win.getComputedStyle(this.document.documentElement).direction === "rtl";
    if (!rightToLeft && el.getBoundingClientRect().right + win.scrollX <= 0) return false;
    for (let part = el; part && part !== this.document.body; part = part.parentElement) {
      const { width, height } = part.getBoundingClientRect();
      if (width > 1 && height > 1) continue;
      const { display, overflow } = win.getComputedStyle(part);
      if (display !== "contents" && display !== "inline" && overflow !== "visible") return false;
    }
    return true;
  }

  #watch = 0;

  /** Scrolls to `range`, and again if the page moves it out of view in the next 10 seconds, until the person scrolls or acts. */
  #keepInView(range, scroll) {
    const win = this.contentWindow;
    const epoch = this.#inputEpoch;
    const until = Date.now() + 10000;
    const place = () => {
      const r = range.getClientRects()[0];
      let scrolled = 0;
      for (let el = range.startContainer; el; el = el.parentNode) scrolled += el.scrollTop ?? 0;
      return r && { top: r.top, bottom: r.bottom, scrolled, inPage: r.top + scrolled };
    };
    win.clearInterval(this.#watch);
    scroll();
    let was = place();
    this.#watch = win.setInterval(() => {
      if (win.document.hidden) {
        win.clearInterval(this.#watch);
        return;
      }
      const now = place();
      const moved = now && was && Math.abs(now.inPage - was.inPage) > 1;
      // Scrolled with the passage still in its place in the page: that's the person, on the scroll bar say.
      if (!now || epoch !== this.#inputEpoch || Date.now() > until || (!moved && now.scrolled !== was?.scrolled)) {
        win.clearInterval(this.#watch);
        return;
      }
      if (moved && (now.top < 0 || now.bottom > win.innerHeight)) scroll();
      was = place();
    }, 250);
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
