/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown, onlyAddress, typedAddress } from "./markdown.ts";

const html = (text: string) => renderToStaticMarkup(createElement(Markdown, { text, onLink() {} }));

test("lists, bold and italics are formatted", () => {
  assert.equal(html("Look for:\n\n1.  **A game:** like *Mario Kart*.\n2.  A gift card."),
    "<p>Look for:</p><ol start=\"1\"><li><strong>A game:</strong> like <em>Mario Kart</em>.</li><li>A gift card.</li></ol>");
  assert.equal(html("plain words"), "<p>plain words</p>");
  assert.equal(html("`a < b`"), "<p><code>a &lt; b</code></p>");
});

test("HTML from the model or a page is shown as text, never as elements", () => {
  for (const text of ["<img src=x onerror=alert(1)>", "hi <script>alert(1)</script> there", "<b>bold</b>",
    "<div>\n\n**x**\n\n</div>"]) {
    assert.doesNotMatch(html(text), /<(img|script|b|div)\b/, text);
  }
});

test("images load nothing", () => {
  assert.equal(html("![a cat](https://example.com/cat.png)"), "<p>a cat</p>");
});

test("a link says where it goes, and only web addresses are links", () => {
  assert.match(html("[your bank](https://evil.example/x)"), /<button[^>]*title="https:\/\/evil\.example\/x"[^>]*>your bank<\/button> \(evil\.example\)/);
  assert.match(html("https://example.com/a"), /<button[^>]*>https:\/\/example\.com\/a<\/button><\/p>/);
  assert.match(html("[www.example.com/a](https://www.example.com/a)"), /<\/button><\/p>/);
  for (const label of ["paypal.com - evil.example", "https://paypal.com@evil.example", "https://paypal.com/evil.example"]) {
    assert.match(html(`[${label}](https://evil.example/)`), /<\/button> \(evil\.example\)/, label);
  }
  for (const href of ["javascript:alert(1)", "chrome://browser/content/", "file:///etc/passwd", "data:text/html,x",
    "https://user:pass@example.com/", "/relative"]) {
    assert.equal(html(`[words](${href})`), "<p>words</p>", href);
  }
});

test("an address typed on its own goes to a page, and anything else is words", () => {
  for (const [typed, url] of [["nytimes.com", "https://nytimes.com/"], [" example.org:8080/a?b=1.2#c ", "https://example.org:8080/a?b=1.2#c"],
    ["example.org?q=a.b", "https://example.org/?q=a.b"], ["http://localhost:3000", "http://localhost:3000/"]] as const) {
    assert.equal(typedAddress(typed), url, typed);
  }
  for (const words of ["", "open nytimes.com", "3.5", "v1.5/2", "me@example.org", "note:this.that", "javascript:alert(1)", "https://user:pass@example.org/", "file:///etc/hosts"]) {
    assert.equal(typedAddress(words), null, words);
  }
  const known = (name: string) => name.endsWith(".com");
  assert.equal(typedAddress("nytimes.com", known), "https://nytimes.com/");
  assert.equal(typedAddress("budget.xlsx", known), null, "a file's name");
  assert.equal(typedAddress("https://budget.xlsx", known), "https://budget.xlsx/", "said to be an address");
});

test("words that are only an address, and nothing else", () => {
  assert.equal(onlyAddress("https://example.org/a"), "https://example.org/a");
  assert.equal(onlyAddress(" open example.org/a "), "https://example.org/a");
  assert.equal(onlyAddress("Open http://127.0.0.1:80/a"), "http://127.0.0.1/a");
  for (const words of ["", "open", "hello", "is it example.org", "example.org or example.com", "javascript:alert(1)", "me@example.org", "3.5", "open 10.5", "1.5/2",
    "https://user:pass@example.org/"]) {
    assert.equal(onlyAddress(words), null, words);
  }
});
