/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The page side of learning where a site's search is (SkinkSearchParent). It's
// registered only while skink.ui.siteGuides is on.

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  fieldFromElement: "resource:///actors/SkinkObserve.sys.mjs",
  isSecretField: "resource:///actors/SkinkObserve.sys.mjs",
});

const WRITTEN = new Set(["text", "search", "textarea"]);
const PERSONAL = new Set(["password", "email", "tel", "file"]);

// What was searched for, or null if the form isn't plainly a search: one box
// with words in it, and nothing that asks about the person.
export function searchWords(form) {
  let words = null;
  for (const field of form.elements) {
    if (!["input", "textarea"].includes(field.localName)) continue;
    if (PERSONAL.has(field.type)) return null;
    // Firefox's own reading of autocomplete: a name, an address, a card.
    if (!["", "on", "off"].includes(field.getAutocompleteInfo?.()?.fieldName ?? "")) return null;
    const read = lazy.fieldFromElement(field);
    if (read && lazy.isSecretField(read)) return null;
    if (!WRITTEN.has(field.type)) continue;
    const value = field.value.replace(/\s+/g, " ").trim();
    if (!value) continue;
    if (words !== null) return null;
    words = value;
  }
  // An address, or a number alone (an order, a phone, a postcode).
  if (!words || words.length > 200 || words.includes("@") || !/\p{L}/u.test(words)) return null;
  return words;
}

export class SkinkSearchChild extends JSWindowActorChild {
  handleEvent(event) {
    // requestSubmit() fires a trusted event too, even from a page's timer.
    if (event.type !== "submit" || !event.isTrusted || !this.contentWindow.windowUtils.isHandlingUserInput) return;
    const form = event.target;
    if (form?.localName !== "form") return;
    const words = searchWords(form);
    if (words) this.sendAsyncMessage("SkinkSearch:Submitted", { words });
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
