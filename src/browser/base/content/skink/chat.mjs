/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Skink's chat view. The agent runs in goose (see SkinkAgent and SkinkGoose).
const { SkinkAgent } = ChromeUtils.importESModule("resource:///actors/SkinkAgent.sys.mjs");
// Smart Window's own markdown-it build, shared so replies render the same way.
import { parseMarkdownBlocks } from "chrome://browser/content/aiwindow/modules/ChatMarkdownParser.mjs";

export function mountChat(doc, root) {
  const el = (tag, css, props = {}) => Object.assign(doc.createElementNS("http://www.w3.org/1999/xhtml", tag), props, { style: css });
  // min-height:0 lets the log shrink and scroll; a flex item otherwise grows with its content and pushes the input out of view.
  const logBox = el("div", "flex:1;min-height:0;overflow:auto;padding:12px;font:14px system-ui;line-height:1.45", { className: "log" });
  const form = el("form", "flex:none;display:flex;gap:6px;padding:8px;border-top:1px solid #ccc");
  const input = el("input", "flex:1;font:14px system-ui;padding:6px", { name: "q", placeholder: "Ask Skink", autocomplete: "off" });
  const stop = el("button", "", { type: "button", className: "stop", textContent: "Stop" });
  form.append(input, stop);
  root.append(logBox, form);
  root.style.cssText += ";display:flex;flex-direction:column;min-height:0;overflow:hidden;color:#222;background:#fbfaf7";
  const log = root.querySelector(".log");
  // The reply being streamed: its element, its markdown so far, and the blocks already drawn.
  let reply = null;
  // One row per live tool call, so a later failure can mark the row that's already shown.
  const toolRows = new Map();
  const sanitizer = new Sanitizer();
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
    // Anything but a chunk ends the reply on screen: draw what's still waiting.
    if (e.type !== "chunk" && reply?.pending) {
      follow(() => draw(reply));
    }
    if (e.type === "turn") {
      line((e.who === "timer" ? "⏰ " : "You: ") + e.text, "#555");
      reply = null;
    } else if (e.type === "tool") {
      const p = line("→ " + e.title[0].toUpperCase() + e.title.slice(1), "#8a6d00");
      if (e.id) {
        toolRows.set(e.id, p);
      }
      reply = null;
    } else if (e.type === "tool-failed") {
      const p = toolRows.get(e.id);
      if (p && !p.dataset.failed) {
        p.dataset.failed = "true";
        p.textContent += " — failed";
        p.style.color = "#b00";
      }
    } else if (e.type === "chunk") {
      if (!reply) {
        reply = { el: el("div", "margin:6px 0"), markdown: "", blocks: [], pending: false };
        follow(() => log.append(reply.el));
      }
      reply.markdown += e.text;
      schedule(reply);
    } else if (e.type === "end") {
      reply = null;
    } else if (e.type === "error") {
      line(e.text, "#b00");
    } else if (e.type === "note") {
      line(e.text, "#555");
    } else if (e.type === "permission") {
      permissionCard(e);
      reply = null;
    } else if (e.type === "permission-done") {
      log.querySelector(`[data-permission="${e.id}"]`)?.querySelectorAll("button").forEach(b => (b.disabled = true));
    }
  };
  // goose waits here for the user before running a tool it may not run on its own.
  const permissionCard = e => {
    const card = el("div", "margin:8px 0;padding:8px;border:1px solid #d9c27a;border-radius:6px;background:#fff8e1");
    card.dataset.permission = String(e.id);
    card.append(el("div", "margin-bottom:6px", { textContent: "Skink wants to " + e.title + "." }));
    const order = { allow_once: 0, allow_always: 1, reject_once: 2, reject_always: 3 };
    const LABELS = { allow_once: "Allow once", allow_always: "Always allow", reject_once: "Deny", reject_always: "Always deny" };
    for (const o of [...e.options].sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9))) {
      const b = el("button", "margin-inline-end:6px", { type: "button", textContent: LABELS[o.kind] ?? o.name });
      b.addEventListener("click", () => {
        b.textContent = "✓ " + b.textContent;
        SkinkAgent.answer(e.id, o.id);
      });
      card.append(b);
    }
    follow(() => log.append(card));
  };
  SkinkAgent.views.add(view);
  doc.defaultView.addEventListener("unload", () => SkinkAgent.views.delete(view));
  root.querySelector("form").addEventListener("submit", ev => {
    ev.preventDefault();
    const q = root.querySelector("input");
    if (q.value.trim()) {
      SkinkAgent.prompt(q.value.trim());
      q.value = "";
    }
  });
  root.querySelector(".stop").addEventListener("click", () => SkinkAgent.cancel());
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
