/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export class SkinkUIChild extends JSWindowActorChild {
  async handleEvent(event) {
    if (this.document.documentURIObject.specIgnoringRef !== "resource://skink-ui/index.html") return;
    if (event.type === "pagehide") {
      this.sendAsyncMessage("Disconnect");
      return;
    }
    if (event.target !== this.document || typeof event.detail !== "string") return;
    const { id, action, args } = JSON.parse(event.detail);
    if (!Number.isSafeInteger(id) || !Array.isArray(args)) return;
    try {
      const { result, error } = await this.sendQuery("Request", { action, args });
      this.deliver({ id, result, error });
    } catch {
      this.deliver({ id, error: "Skink could not complete " + action });
    }
  }

  receiveMessage({ data }) {
    this.deliver(data);
  }

  deliver(data) {
    const win = this.contentWindow;
    if (win) win.dispatchEvent(new win.CustomEvent("SkinkResponse", { detail: JSON.stringify(data) }));
  }
}
