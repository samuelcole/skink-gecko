/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Skink's chat view. The agent runs in goose (see SkinkAgent and SkinkGoose).
// Built on Firefox's own moz-* components, so dark mode, high contrast and
// focus handling come from them, not from hand-built CSS. Strings are in
// browser/skink.ftl.
const { SkinkAgent, OLLAMA_HOST, CHATGPT_MODEL } = ChromeUtils.importESModule("resource:///actors/SkinkAgent.sys.mjs");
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
  // A screen reader hears only what's new, through this small live region.
  const announcer = el("div", "position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap");
  announcer.setAttribute("role", "status");
  root.append(logBox, form, announcer);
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
    } else if (e.type === "ready") {
      log.querySelector("[data-onboarding]")?.remove();
      const p = line("", "var(--text-color-deemphasized)");
      doc.l10n.setAttributes(p, "skink-onboard-ready", { model: e.modelId });
      announce(doc.l10n.formatValue("skink-onboard-ready", { model: e.modelId }));
    } else if (e.type === "permission-done") {
      log.querySelector(`[data-permission="${e.id}"]`)?.querySelectorAll("moz-button").forEach(b => (b.disabled = true));
    }
  };
  // First launch: no model yet. Offer a ChatGPT sign-in, then the models Ollama has on this computer.
  const showOnboarding = async () => {
    if (log.querySelector("[data-onboarding]")) {
      return;
    }
    const card = el("moz-card", "margin:8px 0");
    card.dataset.onboarding = "true";
    const heading = el("div", "font-weight:600;margin-bottom:6px");
    doc.l10n.setAttributes(heading, "skink-onboard-heading");
    // An account goose signs in to itself, offered first, as in the Skink app.
    const account = el("div", "margin-bottom:8px");
    const signIn = el("moz-button", "", { type: "primary" });
    signIn.dataset.l10nId = "skink-onboard-chatgpt";
    const status = el("div", "margin-top:4px");
    account.append(signIn, status);
    // Every choice on the card, one at a time. A button added while one is in
    // progress (the model list can arrive after a click) starts disabled.
    const choices = [];
    let busy = false;
    const setBusy = on => {
      busy = on;
      choices.forEach(x => (x.disabled = on));
    };
    const choice = b => {
      b.disabled = busy;
      choices.push(b);
      return b;
    };
    choice(signIn);
    signIn.addEventListener("click", async () => {
      if (busy) {
        return;
      }
      setBusy(true);
      status.style.color = "";
      doc.l10n.setAttributes(status, "skink-onboard-chatgpt-waiting");
      announce(doc.l10n.formatValue("skink-onboard-chatgpt-waiting"));
      try {
        await SkinkAgent.useAccount("chatgpt_codex", CHATGPT_MODEL);
      } catch (err) {
        setBusy(false);
        status.style.color = "var(--text-color-error)";
        doc.l10n.setAttributes(status, "skink-onboard-chatgpt-failed");
        announce(doc.l10n.formatValue("skink-onboard-chatgpt-failed"));
      }
    });
    const body = el("div", "margin-bottom:6px");
    card.append(heading, account, body);
    follow(() => log.append(card));
    const models = await SkinkAgent.localModels();
    const say = models === null ? "skink-onboard-no-ollama" : models.length ? "skink-onboard-local" : "skink-onboard-no-models";
    doc.l10n.setAttributes(body, say);
    announce(doc.l10n.formatValue("skink-onboard-heading"));
    announce(doc.l10n.formatValue(say));
    if (!models?.length) {
      // Installing Ollama or downloading a model happens outside Skink: look again when asked.
      const again = choice(el("moz-button", "margin-top:4px", { type: "default" }));
      again.dataset.l10nId = "skink-onboard-check-again";
      again.addEventListener("click", () => {
        if (busy) {
          return;
        }
        card.remove();
        showOnboarding();
      });
      card.append(again);
      return;
    }
    for (const model of models) {
      const b = el("moz-button", "margin:4px 6px 0 0", { type: "default" });
      doc.l10n.setAttributes(b, "skink-onboard-use-model", { model });
      b.addEventListener("click", async () => {
        if (busy) {
          return;
        }
        setBusy(true);
        try {
          await SkinkAgent.useModel("ollama", model, [{ key: "OLLAMA_HOST", value: OLLAMA_HOST }]);
        } catch (err) {
          setBusy(false);
          const args = { model, error: String(err?.message ?? err) };
          doc.l10n.setAttributes(line("", "var(--text-color-error)"), "skink-onboard-failed", args);
          announce(doc.l10n.formatValue("skink-onboard-failed", args));
        }
      });
      card.append(choice(b));
    }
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
