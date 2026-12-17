/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Skink's chat view. The agent runs in goose (see SkinkAgent and SkinkGoose).
// Built on Firefox's own moz-* components, so dark mode, high contrast and
// focus handling come from them, not from hand-built CSS. Strings are in
// browser/skink.ftl.
const { SkinkAgent, CHATGPT_MODEL, LOCAL_MODELS } = ChromeUtils.importESModule("resource:///actors/SkinkAgent.sys.mjs");
// Smart Window's own markdown-it build, shared so replies render the same way.
import { parseMarkdownBlocks } from "chrome://browser/content/aiwindow/modules/ChatMarkdownParser.mjs";
// eslint-disable-next-line import-x/no-unassigned-import
import "chrome://global/content/elements/moz-input-text.mjs";
// eslint-disable-next-line import-x/no-unassigned-import
import "chrome://global/content/elements/moz-button.mjs";
// eslint-disable-next-line import-x/no-unassigned-import
import "chrome://global/content/elements/moz-card.mjs";

export function mountChat(doc, root) {
  const el = (tag, css, props = {}) => Object.assign(doc.createElementNS("http://www.w3.org/1999/xhtml", tag), props, { style: css });
  const loc = (tag, css, l10nId, props = {}) => {
    const e = el(tag, css, props);
    e.dataset.l10nId = l10nId;
    return e;
  };
  // min-height:0 lets the log shrink and scroll; a flex item otherwise grows with its content and pushes the input out of view.
  const logBox = loc("div", "flex:1;min-height:0;overflow:auto;padding:12px;font:14px system-ui;line-height:1.45", "skink-chat-log", { className: "log" });
  // Not a live region: on macOS, Gecko announces a live region's whole subtree on
  // every change, so a growing transcript would be read from the top each time.
  // It's a named region to navigate to; new content is announced through `announce`.
  logBox.setAttribute("role", "region");
  const form = el("form", "flex:none;display:flex;align-items:flex-end;gap:6px;padding:8px;border-top:1px solid var(--border-color-deemphasized)");
  const input = loc("moz-input-text", "flex:1", "skink-chat-input", { name: "q" });
  const send = loc("moz-button", "", "skink-chat-send", { type: "primary" });
  const stop = loc("moz-button", "", "skink-chat-stop", { className: "stop" });
  form.append(input, send, stop);
  // The model that answers, and a way to change it (hidden until goose has one).
  const modelBar = el("div", "flex:none;padding:0 8px 8px;display:flex;align-items:center");
  const modelButton = el("moz-button", "", { type: "ghost", size: "small", hidden: true });
  // Settings sit beside it, on the right.
  const settingsButton = loc("moz-button", "margin-inline-start:auto", "skink-chat-settings", { type: "ghost", size: "small" });
  modelBar.append(modelButton, settingsButton);
  // A screen reader hears only what's new, through this small live region.
  const announcer = el("div", "position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap");
  announcer.setAttribute("role", "status");
  root.append(logBox, form, modelBar, announcer);
  root.style.cssText += ";display:flex;flex-direction:column;min-height:0;overflow:hidden";
  const log = root.querySelector(".log");
  // The reply being streamed: its element, its markdown so far, and the blocks already drawn.
  let reply = null;
  // One row per live tool call, so a later failure can mark the row that's already shown.
  const toolRows = new Map();
  const sanitizer = new Sanitizer();
  // Everything announced in one frame goes out together, so a reply that ends
  // because a tool call began isn't cut off by the tool row's announcement.
  // A piece can be a promise (a Fluent string still resolving); it keeps its
  // place, and batches go out one after another, in the order things happened.
  let toAnnounce = [];
  let speaking = Promise.resolve();
  const announce = text => {
    if (!text) {
      return;
    }
    if (!toAnnounce.length) {
      doc.defaultView.requestAnimationFrame(() => {
        const batch = toAnnounce;
        toAnnounce = [];
        speaking = speaking.then(async () => {
          const pieces = (await Promise.all(batch)).filter(Boolean);
          // Emptying first means the same text twice is still announced twice.
          announcer.textContent = "";
          await new Promise(r => doc.defaultView.requestAnimationFrame(r));
          announcer.textContent = pieces.join("\n");
        });
      });
    }
    toAnnounce.push(text);
  };
  // Follow new text only while the user is at the bottom, so reading back isn't interrupted.
  const follow = change => {
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    change();
    if (atBottom) {
      log.scrollTop = log.scrollHeight;
    }
  };
  const line = (text, color = "inherit") => {
    const p = doc.createElement("p");
    p.style.cssText = `margin:6px 0;white-space:pre-wrap;color:${color}`;
    p.textContent = text;
    follow(() => log.append(p));
    return p;
  };
  // A reply's text is markdown. A streamed token can change the block it lands in
  // (closing a bold run, say), so redraw from the first block that changed; the
  // blocks before it stay as drawn. One block renders to exactly one element.
  const draw = r => {
    r.pending = false;
    const next = parseMarkdownBlocks(r.markdown).map(b => b.html);
    let same = 0;
    while (same < r.blocks.length && same < next.length && r.blocks[same] === next[same]) {
      same++;
    }
    while (r.el.children.length > same) {
      r.el.lastElementChild.remove();
    }
    for (const html of next.slice(same)) {
      const scratch = el("div", "");
      scratch.setHTML(html, { sanitizer });
      r.el.append(scratch.firstElementChild ?? el("div", ""));
    }
    r.blocks = next;
  };
  // At most one redraw per frame, however fast the chunks come.
  const schedule = r => {
    if (!r.pending) {
      r.pending = true;
      doc.defaultView.requestAnimationFrame(() => r.pending && follow(() => draw(r)));
    }
  };
  const view = e => {
    // Anything but a chunk ends the reply on screen: draw what's still waiting,
    // and let a screen reader read it, once, now that it's whole.
    if (e.type !== "chunk" && reply) {
      if (reply.pending) {
        follow(() => draw(reply));
      }
      // Only what hasn't been read yet: an error or note can arrive mid-reply,
      // and the rest of the reply still follows it.
      const text = reply.el.textContent;
      announce(text.slice(reply.spoken).trim());
      reply.spoken = text.length;
    }
    if (e.type === "turn") {
      const p = line("", "var(--text-color-deemphasized)");
      doc.l10n.setAttributes(p, e.who === "timer" ? "skink-chat-timer-said" : "skink-chat-you-said", { text: e.text });
      // The user knows what they typed; a turn a timer started is news to them.
      if (e.who === "timer") {
        announce(doc.l10n.formatValue("skink-chat-timer-said", { text: e.text }));
      }
      reply = null;
    } else if (e.type === "tool") {
      const p = line("→ " + e.title[0].toUpperCase() + e.title.slice(1), "var(--text-color-deemphasized)");
      announce(p.textContent);
      if (e.id) {
        toolRows.set(e.id, p);
      }
      reply = null;
    } else if (e.type === "tool-failed") {
      const p = toolRows.get(e.id);
      if (p && !p.dataset.failed) {
        p.dataset.failed = "true";
        p.textContent += " — failed";
        announce(p.textContent);
        p.style.color = "var(--text-color-error)";
      }
    } else if (e.type === "chunk") {
      if (!reply) {
        reply = { el: el("div", "margin:6px 0"), markdown: "", blocks: [], pending: false, spoken: 0 };
        follow(() => log.append(reply.el));
      }
      reply.markdown += e.text;
      schedule(reply);
    } else if (e.type === "end") {
      reply = null;
    } else if (e.type === "error") {
      line(e.text, "var(--text-color-error)");
      announce(e.text);
    } else if (e.type === "note") {
      line(e.text, "var(--text-color-deemphasized)");
      announce(e.text);
    } else if (e.type === "permission") {
      permissionCard(e);
      announce(doc.l10n.formatValue("skink-chat-permission-wants", { action: e.title }));
      reply = null;
    } else if (e.type === "onboarding") {
      showOnboarding();
      reply = null;
    } else if (e.type === "developer-mode") {
      const toggle = log.querySelector("[data-settings] moz-toggle");
      if (toggle) {
        toggle.pressed = e.on;
        toggle.disabled = false;
      }
    } else if (e.type === "model") {
      showModel(e.modelId);
    } else if (e.type === "ready") {
      log.querySelector("[data-onboarding]")?.remove();
      showModel(e.modelId);
      const p = line("", "var(--text-color-deemphasized)");
      // The plain name when Skink knows one, not a download ID.
      const model = LOCAL_MODELS.find(m => m.spec === e.modelId)?.name ?? e.modelId;
      doc.l10n.setAttributes(p, "skink-onboard-ready", { model });
      announce(doc.l10n.formatValue("skink-onboard-ready", { model }));
    } else if (e.type === "permission-done") {
      log.querySelector(`[data-permission="${e.id}"]`)?.querySelectorAll("moz-button").forEach(b => (b.disabled = true));
    }
  };
  // First launch: no model yet. The Skink app's three choices, in its words:
  // Online (Otari), On this computer (goose's own engine), Your account (ChatGPT).
  const plainName = modelId => LOCAL_MODELS.find(m => m.spec === modelId)?.name ?? modelId;
  let currentModel = null;
  const showModel = modelId => {
    currentModel = plainName(modelId);
    doc.l10n.setAttributes(modelButton, "skink-chat-model", { model: currentModel });
    modelButton.hidden = !modelId;
  };
  settingsButton.addEventListener("click", () => showSettings());
  const showSettings = async () => {
    const open = log.querySelector("[data-settings]");
    if (open) {
      open.scrollIntoView({ block: "nearest" });
      return;
    }
    const card = el("moz-card", "margin:8px 0");
    card.dataset.settings = "true";
    const heading = el("div", "font-weight:600;margin-bottom:8px");
    doc.l10n.setAttributes(heading, "skink-settings-heading");
    const developer = el("moz-toggle", "margin-bottom:8px", { disabled: true });
    developer.dataset.l10nAttrs = "label, description";
    doc.l10n.setAttributes(developer, "skink-settings-developer");
    const status = el("div", "margin-bottom:6px;color:var(--text-color-error)", { hidden: true });
    const done = loc("moz-button", "", "skink-settings-done", { type: "default" });
    done.addEventListener("click", () => card.remove());
    card.append(heading, developer, status, done);
    log.append(card);
    card.scrollIntoView({ block: "nearest" });
    developer.addEventListener("toggle", async () => {
      const on = developer.pressed;
      developer.disabled = true;
      status.hidden = true;
      try {
        await SkinkAgent.setDeveloperMode(on);
        announce(doc.l10n.formatValue(on ? "skink-settings-developer-on" : "skink-settings-developer-off"));
      } catch (e) {
        // The switch then shows what was saved (the "developer-mode" event).
        console.error("Skink couldn't change Developer mode:", e);
        doc.l10n.setAttributes(status, "skink-settings-failed");
        status.hidden = false;
      } finally {
        developer.disabled = false;
      }
    });
    try {
      developer.pressed = await SkinkAgent.developerMode();
      developer.disabled = false;
    } catch (e) {
      console.error("Skink couldn't read Developer mode:", e);
      doc.l10n.setAttributes(status, "skink-settings-unread");
      status.hidden = false;
    }
  };
  // A model is already set up: the same choice, with a way to keep the current one.
  modelButton.addEventListener("click", () => showOnboarding({ change: true }));
  const showOnboarding = ({ change = false } = {}) => {
    if (log.querySelector("[data-onboarding]")) {
      return;
    }
    const card = el("moz-card", "margin:8px 0");
    card.dataset.onboarding = "true";
    const text = (l10nId, args, css = "margin-bottom:6px") => {
      const d = el("div", css);
      doc.l10n.setAttributes(d, l10nId, args);
      return d;
    };
    const heading = text("skink-onboard-heading", undefined, "font-weight:600;margin-bottom:8px");
    card.append(heading);
    if (change && currentModel) {
      const keep = el("moz-button", "margin-bottom:8px", { type: "default" });
      doc.l10n.setAttributes(keep, "skink-onboard-keep", { model: currentModel });
      keep.addEventListener("click", () => card.remove());
      card.append(keep);
    }
    announce(doc.l10n.formatValue("skink-onboard-heading"));
    // Every choice on the card, one at a time. A button added while one is in
    // progress starts disabled.
    const choices = [];
    let busy = false;
    const setBusy = on => {
      busy = on;
      choices.forEach(x => (x.disabled = on));
    };
    const choice = (l10nId, type, args) => {
      const b = el("moz-button", "margin-top:4px", { type });
      doc.l10n.setAttributes(b, l10nId, args);
      b.disabled = busy;
      choices.push(b);
      return b;
    };
    const status = (into, l10nId, args, error = false) => {
      into.style.color = error ? "var(--text-color-error)" : "";
      doc.l10n.setAttributes(into, l10nId, args);
      announce(doc.l10n.formatValue(l10nId, args));
    };

    // Your account: goose signs in to ChatGPT itself.
    const account = el("div", "margin-bottom:12px");
    const signIn = choice("skink-onboard-chatgpt", "primary");
    const accountStatus = el("div", "margin-top:4px");
    account.append(text("skink-onboard-account-title", undefined, "font-weight:600"), text("skink-onboard-account-line"), signIn, accountStatus);
    signIn.addEventListener("click", async () => {
      if (busy) {
        return;
      }
      setBusy(true);
      status(accountStatus, "skink-onboard-chatgpt-waiting");
      try {
        await SkinkAgent.useAccount("chatgpt_codex", CHATGPT_MODEL);
      } catch (err) {
        setBusy(false);
        status(accountStatus, "skink-onboard-chatgpt-failed", undefined, true);
      }
    });

    // On this computer: the model Skink suggests for this Mac, downloaded by goose.
    const local = el("div", "margin-bottom:12px");
    const localStatus = el("div", "margin-top:4px");
    local.append(text("skink-onboard-local-title", undefined, "font-weight:600"));
    const suggestion = SkinkAgent.localSuggestion();
    const gb = bytes => (bytes / 1024 ** 3).toFixed(1);
    if (suggestion.kind === "too-small") {
      local.append(text("skink-onboard-local-too-small"));
    } else if (suggestion.kind === "low-disk") {
      local.append(text("skink-onboard-local-low-disk", { model: suggestion.model.name, size: gb(suggestion.neededBytes) }));
    } else {
      const { model } = suggestion;
      local.append(text("skink-onboard-local-line", { size: gb(model.downloadBytes) }));
      const use = choice("skink-onboard-local-use", "default", { model: model.name });
      const cancel = el("moz-button", "margin:4px 0 0 6px", { type: "default", hidden: true });
      cancel.dataset.l10nId = "skink-onboard-local-cancel";
      cancel.addEventListener("click", () => SkinkAgent.cancelDownload());
      local.append(use, cancel, localStatus);
      use.addEventListener("click", async () => {
        if (busy) {
          return;
        }
        setBusy(true);
        cancel.hidden = false;
        status(localStatus, "skink-onboard-local-starting");
        let lastPercent = -1;
        try {
          await SkinkAgent.useLocalModel(model.spec, ({ bytesDownloaded, totalBytes }) => {
            const percent = totalBytes ? Math.floor((100 * bytesDownloaded) / totalBytes) : 0;
            // Spoken every 10%, shown on every update.
            localStatus.style.color = "";
            doc.l10n.setAttributes(localStatus, "skink-onboard-local-progress", { percent, size: gb(model.downloadBytes) });
            if (Math.floor(percent / 10) !== Math.floor(lastPercent / 10)) {
              announce(doc.l10n.formatValue("skink-onboard-local-progress", { percent, size: gb(model.downloadBytes) }));
            }
            lastPercent = percent;
          });
        } catch (err) {
          cancel.hidden = true;
          setBusy(false);
          const cancelled = String(err?.message) === "cancelled";
          status(localStatus, cancelled ? "skink-onboard-local-cancelled" : "skink-onboard-failed", { model: model.name, error: String(err?.message ?? err) }, !cancelled);
        }
      });
    }
    // Online: hosted Otari, offered once it answers.
    const online = el("div", "margin-bottom:12px");
    card.append(online, local, account);
    follow(() => log.append(card));
    SkinkAgent.findOtari().then(otari => {
      if (!otari || otari.mode === "none" || !card.isConnected) {
        return;
      }
      const connect = choice("skink-onboard-online-connect", "primary");
      const cancel = el("moz-button", "margin:4px 0 0 6px", { type: "default", hidden: true });
      cancel.dataset.l10nId = "skink-onboard-online-cancel";
      cancel.addEventListener("click", () => SkinkAgent.cancelOtari());
      const onlineStatus = el("div", "margin-top:4px");
      online.append(
        text("skink-onboard-online-title", undefined, "font-weight:600"),
        text("skink-onboard-online-line", { operator: "Mozilla.ai" }),
        connect,
        cancel,
        onlineStatus
      );
      connect.addEventListener("click", async () => {
        if (busy) {
          return;
        }
        setBusy(true);
        cancel.hidden = false;
        status(onlineStatus, "skink-onboard-online-waiting");
        try {
          await SkinkAgent.useOtari(otari);
        } catch (err) {
          cancel.hidden = true;
          setBusy(false);
          const reason = String(err?.message);
          if (reason === "cancelled") {
            onlineStatus.textContent = "";
          } else {
            const message = {
              "no-tools": "skink-onboard-online-no-model",
              "no-models": "skink-onboard-online-no-model",
              timeout: "skink-onboard-online-timeout",
              busy: "skink-onboard-online-busy",
            }[reason] ?? "skink-onboard-online-failed";
            status(onlineStatus, message, undefined, true);
          }
        }
      });
    });
  };
  // goose waits here for the user before running a tool it may not run on its own.
  const permissionCard = e => {
    const card = el("moz-card", "margin:8px 0");
    card.dataset.permission = String(e.id);
    const ask = el("div", "margin-bottom:6px");
    doc.l10n.setAttributes(ask, "skink-chat-permission-wants", { action: e.title });
    card.append(ask);
    // allow_* reads as this session's own safe default (primary); reject_* as
    // the one that undoes it (destructive). "Always" variants are plain so the
    // one-time choice stays visually the main action.
    const ORDER = { allow_once: 0, allow_always: 1, reject_once: 2, reject_always: 3 };
    const L10N = { allow_once: "skink-chat-allow-once", allow_always: "skink-chat-allow-always", reject_once: "skink-chat-deny", reject_always: "skink-chat-deny-always" };
    const TYPE = { allow_once: "primary", allow_always: "default", reject_once: "destructive", reject_always: "default" };
    for (const o of [...e.options].sort((a, b) => (ORDER[a.kind] ?? 9) - (ORDER[b.kind] ?? 9))) {
      const b = el("moz-button", "margin-inline-end:6px", { type: TYPE[o.kind] ?? "default" });
      if (L10N[o.kind]) {
        b.dataset.l10nId = L10N[o.kind];
      } else {
        // An option goose added that Skink doesn't know: show goose's own name for it.
        b.label = o.name;
      }
      b.addEventListener("click", () => {
        // Fluent puts a moz-button's text in its slot, not its label; drop the
        // id first so a later translation pass can't take the tick back off.
        delete b.dataset.l10nId;
        if (b.label) {
          b.label = "✓ " + b.label;
        } else {
          b.textContent = "✓ " + b.textContent;
        }
        SkinkAgent.answer(e.id, o.id);
      });
      card.append(b);
    }
    follow(() => log.append(card));
  };
  SkinkAgent.views.add(view);
  doc.defaultView.addEventListener("unload", () => SkinkAgent.views.delete(view));
  form.addEventListener("submit", ev => {
    ev.preventDefault();
    if (input.value.trim()) {
      SkinkAgent.prompt(input.value.trim());
      input.value = "";
    }
  });
  // moz-button doesn't submit a form on its own (it has no native button type).
  send.addEventListener("click", () => form.requestSubmit());
  stop.addEventListener("click", () => SkinkAgent.cancel());
  // A link in a reply must not navigate this chrome document; open http(s) in a
  // pane instead, and ignore anything else. Neither markdown-it nor the
  // sanitizer drops chrome: or resource: links, so this check is what stops them.
  // A middle-click arrives as auxclick, not click.
  const onLink = ev => {
    if (ev.type === "auxclick" && ev.button !== 1) {
      return;
    }
    const a = ev.target.closest("a");
    if (!a || !a.href) {
      return;
    }
    ev.preventDefault();
    if (/^https?:$/i.test(a.protocol)) {
      SkinkAgent.openLink(a.href);
    }
  };
  log.addEventListener("click", onLink);
  log.addEventListener("auxclick", onLink);
  SkinkAgent.start();
}
