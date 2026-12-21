/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The in-process host for the new UI's shell (src/browser/base/content/
// skink/next/shell.xhtml, behind skink.ui.next). Unlike SkinkUIChild/
// SkinkUIParent's JSWindowActor wire for the old skink.xhtml's
// content-process chat document (a CustomEvent, a message manager, a
// process boundary and a JSON-stringified detail in between), the shell is
// itself a system-principal chrome document: it reaches this module
// directly with ChromeUtils.importESModule, and connect() hands it a plain
// object, not an event target. connect() refuses any caller that isn't
// that document's own window, so nothing else can get a host from it.
//
// `config` is computed by computeSkinkConfig() (SkinkUIParent.sys.mjs),
// the exact function SkinkUIParent's own "config" case calls, so the two
// can never drift. Every other action rejects: this host does not yet
// serve anything the chat or a pane needs (SKK-430, SKK-438, ...).

import { computeSkinkConfig } from "resource:///actors/SkinkUIParent.sys.mjs";

const SHELL_DOCUMENT_URI = "chrome://browser/content/skink/next/shell.xhtml";

/**
 * @param {Window} window - the chrome window calling in; must be the new
 *   UI's shell document itself, with the system principal.
 * @returns {{request(action: string, args: unknown[]): Promise<unknown>,
 *   subscribe(deliver: (message: unknown) => void): () => void}}
 */
export function connect(window) {
  if (!Services.prefs.getBoolPref("skink.ui.next", false)) {
    throw new Error("SkinkUIHost refuses to connect while skink.ui.next is off");
  }
  const document = window?.document;
  if (document?.documentURI !== SHELL_DOCUMENT_URI) {
    throw new Error("SkinkUIHost refuses a caller that isn't the new UI's own shell document");
  }
  if (!document.nodePrincipal?.isSystemPrincipal) {
    throw new Error("SkinkUIHost refuses a caller without the system principal");
  }

  // Nothing pushes a message today (no pane, no agent socket); kept so a
  // later action can deliver one through the same shape the DOM transport
  // uses ({pane, args} / {channel, type, text}), without changing this
  // module's own interface.
  const listeners = new Set();

  return {
    async request(action) {
      if (action === "config") return computeSkinkConfig();
      throw new Error(`"${action}" is not available in the new UI yet`);
    },
    subscribe(deliver) {
      listeners.add(deliver);
      return () => {
        listeners.delete(deliver);
      };
    },
  };
}
