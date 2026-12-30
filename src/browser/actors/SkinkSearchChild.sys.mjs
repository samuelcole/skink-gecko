/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The page side of learning where a site's search is (SkinkSearchParent). It's
// registered only while skink.ui.siteGuides is on.

const WRITTEN = new Set(["text", "search", "textarea"]);
const PERSONAL = new Set(["password", "email", "tel", "file"]);
// Also typed into, though never what a search looks for.
const FILLED = new Set(["number", "url", "date", "datetime-local", "month", "week", "time"]);
// A sign-in may ask for the name alone, first, in a plain box.
const SIGN_IN = /user|log-?_?in|sign-?_?in|e-?mail|phone|passw|member/i;

// What was searched for, or null if the form isn't plainly a search: one box
// with words in it, and nothing that asks about the person.
export function searchWords(form) {
  let words = null;
  for (const field of form.elements) {
    if (!["input", "textarea"].includes(field.localName)) continue;
    // hasBeenTypePassword is Firefox's own: "Show password" makes one plain text.
    if (PERSONAL.has(field.type) || field.hasBeenTypePassword) return null;
    // Firefox's own reading of autocomplete: a name, an address, a card.
    if (!["", "on", "off"].includes(field.getAutocompleteInfo?.()?.fieldName ?? "")) return null;
    if (FILLED.has(field.type) && field.value !== field.defaultValue) return null;
    if (!WRITTEN.has(field.type)) continue;
    const value = field.value.replace(/\s+/g, " ").trim();
    if (!value) continue;
    if (words !== null || SIGN_IN.test(field.name) || SIGN_IN.test(field.id)) return null;
    words = value;
  }
  // An address, or a number alone (an order, a phone, a card).
  if (!words || words.length > 200 || words.includes("@") || !/\p{L}/u.test(words)) return null;
  return words;
}

export class SkinkSearchChild extends JSWindowActorChild {
  handleEvent(event) {
    // requestSubmit() fires a trusted event too, even from a page's timer.
    if (event.type !== "submit" || !event.isTrusted || !this.contentWindow.windowUtils.isHandlingUserInput) return;
    // A private search must stay in the page, even before the parent checks it.
    if (this.browsingContext.usePrivateBrowsing !== false) return;
    const form = event.target;
    if (form?.localName !== "form") return;
    // Without words too: an earlier search on this page isn't waited for any more.
    this.sendAsyncMessage("SkinkSearch:Submitted", { words: searchWords(form) });
  }

  // How the page that came up was served: the channel can't be seen from the
  // parent.
  receiveMessage({ name }) {
    if (name !== "SkinkSearch:Served") return null;
    const channel = this.docShell.currentDocumentChannel;
    if (!(channel instanceof Ci.nsIHttpChannel)) return null;
    return {
      status: channel.responseStatus,
      fromInternet: channel.loadInfo.ipAddressSpace === Ci.nsILoadInfo.Public,
    };
  }
}
