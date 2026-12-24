/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The model's Markdown as React elements. The shell is a privileged
// document and the model's words can quote a page, so nothing here ever
// becomes HTML: marked only splits the text into tokens, raw HTML shows as
// the text it is, images show their description and load nothing, and a
// link is a button that hands its address to `onLink`.

import { createElement as h, Fragment, memo, type ReactNode } from "react";
import { lexer, type Token, type Tokens } from "marked";

/** The address a link may open, or null for anything but http(s). */
function webUrl(href: string): URL | null {
  try {
    const url = new URL(href);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

/** Whether a link's words are plainly its own address, so it needs no note. */
function namesItself(text: string, url: URL): boolean {
  return !/\s/.test(text) && (webUrl(text) ?? webUrl(`https://${text}`))?.host === url.host;
}

/** The address, when that's all the words are: typed on its own, or after
 * "open". Skink-agent opens both. A plain number ("3.5") is not one, though a
 * browser would read it as 3.0.0.5. */
export function onlyAddress(words: string): string | null {
  const text = words.trim().replace(/^open\s+/i, "");
  if (!text || /\s/.test(text)) return null;
  const url = webUrl(text) ?? (/^[^/:@]+\.[^/:@.\d][^/:@.]*(\/|$)/.test(text) ? webUrl(`https://${text}`) : null);
  return url?.href ?? null;
}

/** The same for an address typed on its own, which may name a port. "open"
 * before it is a request, for Skink. Without http:// it has to end like a
 * site's name, by Firefox's own list: budget.xlsx is words. */
export function typedAddress(
  words: string,
  known = (name: string): boolean => (globalThis as { skinkPaneHost?: { knownSite?(name: string): boolean } }).skinkPaneHost?.knownSite?.(name) ?? true,
): string | null {
  const text = words.trim();
  if (!text || /\s/.test(text)) return null;
  const bare = /^[^/:@?#]+\.[^/:@.?#\d][^/:@.?#]*(:\d+)?([/?#]|$)/.test(text);
  const site = bare ? webUrl(`https://${text}`) : null;
  return (webUrl(text) ?? (site && known(site.hostname) ? site : null))?.href ?? null;
}

type OnLink = (url: string) => void;

function children(tokens: Token[] | undefined, onLink: OnLink): ReactNode[] {
  return (tokens ?? []).map((token, key) => h(Fragment, { key }, render(token, onLink)));
}

function render(token: Token, onLink: OnLink): ReactNode {
  const inner = () => children((token as { tokens?: Token[] }).tokens, onLink);
  switch (token.type) {
    case "space":
    case "def":
      return null;
    case "paragraph":
      return h("p", null, inner());
    case "heading":
      return h("h2", null, inner());
    case "strong":
      return h("strong", null, inner());
    case "em":
      return h("em", null, inner());
    case "del":
      return h("del", null, inner());
    case "codespan":
      return h("code", null, (token as Tokens.Codespan).text);
    case "code":
      return h("pre", null, h("code", null, (token as Tokens.Code).text));
    case "blockquote":
      return h("blockquote", null, inner());
    case "hr":
      return h("hr");
    case "br":
      return h("br");
    case "escape":
      return (token as Tokens.Escape).text;
    case "image":
      return (token as Tokens.Image).text;
    case "list": {
      const { ordered, start, items } = token as Tokens.List;
      return h(ordered ? "ol" : "ul", ordered && start !== "" ? { start } : null,
        items.map((item, key) => h("li", { key }, children(item.tokens, onLink))));
    }
    case "table": {
      const { header, rows } = token as Tokens.Table;
      const cells = (row: Tokens.TableCell[], tag: "th" | "td") =>
        row.map((cell, key) => h(tag, { key }, children(cell.tokens, onLink)));
      return h("table", null,
        h("thead", null, h("tr", null, cells(header, "th"))),
        h("tbody", null, rows.map((row, key) => h("tr", { key }, cells(row, "td")))));
    }
    case "link": {
      const { href, text } = token as Tokens.Link;
      const url = webUrl(href);
      if (!url) return inner();
      return h(Fragment, null,
        h("button", { type: "button", className: "skink-link", title: url.href, onClick: () => onLink(url.href) }, inner()),
        // The words are the model's; say where it really goes.
        namesItself(text, url) ? null : ` (${url.host})`);
    }
    case "text":
      return (token as Tokens.Text).tokens ? inner() : (token as Tokens.Text).text;
    default:
      return token.raw; // raw HTML included: shown, never parsed
  }
}

export const Markdown = memo(function Markdown({ text, onLink }: { text: string; onLink: OnLink }) {
  return h(Fragment, null, children(lexer(text), onLink));
});
