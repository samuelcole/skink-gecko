/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export class SkinkUIChild extends JSWindowActorChild {
  #disconnected = false;

  didDestroy() {
    this.#disconnected = true;
  }

  async handleEvent(event) {
    if (this.#disconnected) return;
    if (this.document.documentURIObject.specIgnoringRef !== "resource://skink-ui/index.html") return;
    if (event.type === "pagehide") {
      this.#disconnected = true;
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

  receiveMessage({ name, data }) {
    if (name === "WillReload") this.#disconnected = true;
    if (this.#disconnected) return false;
    if (this.document.documentURIObject.specIgnoringRef !== "resource://skink-ui/index.html") return false;
    if (name === "VoiceContext" || name === "VoiceSubmit") {
      const win = this.contentWindow;
      const session = Cu.waiveXrays(win).electron.currentChat;
      if (name === "VoiceContext") return session;
      if (session !== data.session) return "changed";
      const field = [...this.document.querySelectorAll('[data-testid=chat-input]')].find(el => el.getClientRects().length);
      if (field?.value) return "draft";
      if (!field || field.disabled) return "busy";
      const event = new win.CustomEvent("SkinkSpeech", { detail: JSON.stringify(data), cancelable: true });
      return win.dispatchEvent(event) ? "busy" : "accepted";
    }
    if (name === "BrowserApproval" || name === "WithdrawApproval") {
      const api = Cu.waiveXrays(this.contentWindow).electron;
      if (name === "WithdrawApproval") return api.withdrawApproval(data);
      return api.approveBrowserAction(JSON.stringify(data));
    }
    if (name === "VoiceAllowed") {

      const { session, origin } = data;
      const api = Cu.waiveXrays(this.contentWindow).electron;
      const prefs = JSON.parse(api.permissions.getItem("skink.acting") || "{}");
      if (data.agent && (api.currentChat !== session || !api.agentMayDrivePane?.(session))) return false;
      if (data.automatic && api.currentLevel?.(session, origin) !== 4) return false;
      return [3, 4].includes(prefs.origins?.[origin]?.ceiling ?? prefs.ceiling ?? 3) &&
        [3, 4].includes(api.currentLevel?.(session, origin));
    }
    this.deliver(data);
  }

  deliver(data) {
    // A provider switch can tear down this document while sendQuery is pending.
    if (this.#disconnected) return;
    const win = this.contentWindow;
    if (win) win.dispatchEvent(new win.CustomEvent("SkinkResponse", { detail: JSON.stringify(data) }));
  }
}
