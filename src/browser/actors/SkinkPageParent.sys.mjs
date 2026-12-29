/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Skink spike: reports the user's own input on the page to SkinkAgent, so it
// can yield to a takeover. Page tool lookup and calls go through PageActions
// now (ui/actors/PageActionsParent.sys.mjs); this actor no longer carries them.

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  SkinkAgent: "resource:///actors/SkinkAgent.sys.mjs",
});

const scopes = new Map([
  ["model:prompt", "send prompts to a model"],
  ["model:tools", "use tools with a model"],
  ["mcp:tools.list", "list tools"],
  ["mcp:tools.call", "call tools"],
]);

// A decision belongs to one chat document. It never enables a model or tool.
class PagePermissions {
  decisions = new Map();

  revoke() {
    this.decisions.clear();
    this.prompt?.remove();
  }

  async answer(browser, origin, data, current) {
    const list = data?.kind === "list";
    const names = list ? [...scopes.keys()] : data?.scopes;
    if (!Array.isArray(names) || !names.length || names.length > scopes.size ||
        [...names].some(name => !scopes.has(name))) return null;
    if (!list) {
      if (data.kind !== "request" || this.prompt || typeof data.reason !== "string" ||
          data.reason.length > 256) return null;
      const requested = [...new Set(names)].filter(name => !this.decisions.has(name));
      if (requested.length && !names.some(name => this.decisions.get(name) === "denied")) {
        const actions = requested.map(name => scopes.get(name)).join(", ");
        const reason = data.reason.replace(/[\x00-\x1f\x7f<>\u202a-\u202e\u2066-\u2069{}]/g, " ").trim();
        const message = `Allow <> to ${actions} for this page? This records permission only.` +
          (reason ? ` The site says: “\u2068${reason}\u2069”` : "");
        const allow = await new Promise(resolve => {
          this.prompt = browser.ownerDocument.defaultView.PopupNotifications.show(browser, "skink-agent",
            message, null,
            {label:"Allow for this page", accessKey:"A", callback:() => resolve(true)},
            [{label:"Don’t allow", accessKey:"D", callback:() => resolve(false)}],
            {name:origin, removeOnDismissal:true, eventCallback:event => {
              if (event === "removed") resolve(false);
            }});
        });
        this.prompt = null;
        if (!current()) return null;
        for (const name of requested) this.decisions.set(name, allow ? "granted-once" : "denied");
      }
    }
    const result = Object.fromEntries(names.map(name => [name, this.decisions.get(name) ?? "not-granted"]));
    const status = list ? {origin} : {granted:names.every(name => result[name] === "granted-once")};
    return {...status, scopes:result, allowedTools:[]};
  }
}

export class SkinkPageParent extends JSWindowActorParent {
  observe() {
    const enabled = !!this.browsingContext.top.embedderElement?.skinkChat?.owner?.localMemory &&
      JSON.parse(Services.prefs.getStringPref("skink.ui.skinkMemory", "null"))?.backend === "milamem";
    return this.sendQuery("Skink:Observe", {enabled});
  }

  receiveMessage({ name, data }) {
    const browser = this.browsingContext.top.embedderElement;
    if (!browser) {
      return;
    }
    if (name === "Skink:Permissions") {
      const chat = browser.skinkChat;
      const current = () => chat && chat.browser === browser && browser.isConnected &&
        this.manager === browser.browsingContext.currentWindowGlobal &&
        chat.documentId === String(this.manager.innerWindowId) &&
        chat.host.selected() === browser && browser.docShellIsActive;
      if (!current()) return null;
      const principal = this.manager.documentPrincipal;
      const uri = browser.currentURI;
      if (!["http", "https"].includes(uri.scheme) || !principal.isOriginPotentiallyTrustworthy ||
          principal.originNoSuffix !== uri.prePath) return null;
      const permissions = chat.permissions ??= new PagePermissions();
      return permissions.answer(browser, uri.prePath, data, () => current() && chat.permissions === permissions);
    }
    if (name === "Skink:EpisodeEdited") {
      // Navigation can already have replaced the sender. A late edit may
      // disable observation in this pane, never add a step to the new page.
      if (browser.browsingContext?.usePrivateBrowsing === false) browser.skinkChat?.episodeEdited?.(data?.episode);
      return;
    }
    if (name === "Skink:Observed") {
      const chat = browser.skinkChat;
      if (chat?.observeStep) {
        if (this.manager === browser.browsingContext.currentWindowGlobal &&
            browser.browsingContext.usePrivateBrowsing === false) chat.observeStep(this.manager, data);
        return;
      }
      if (!chat?.owner?.localMemory || this.manager !== browser.browsingContext.currentWindowGlobal ||
          chat.documentId !== String(this.manager.innerWindowId) ||
          JSON.parse(Services.prefs.getStringPref("skink.ui.skinkMemory", "null"))?.backend !== "milamem") return;
      const url = new URL(browser.currentURI.spec);
      if (!["http:", "https:"].includes(url.protocol) || this.manager.documentPrincipal.originNoSuffix !== url.origin) return;
      const now = Date.now();
      if (!this.start || now - this.start >= 1000) {
        this.start = now;
        this.count = 0;
      }
      if (++this.count > 20) return;
      const { sanitizeIncomingPayload } = ChromeUtils.importESModule("resource:///actors/SkinkObserve.sys.mjs");
      const action = sanitizeIncomingPayload(data);
      if (!action) return;
      const title = url.search || url.hash || url.username || url.password ? "" : browser.contentTitle.slice(0, 256);
      chat.event("observed", {action:{...action, by:"user", at:now, url:url.origin + url.pathname, title}});
      return;
    }
    if (name === "Skink:Input") {
      lazy.SkinkAgent.userInput(browser, String(data?.kind));
    }
  }
}
