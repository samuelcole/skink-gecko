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
// object, not an event target.
//
// connect() checks the window it is given: the pref is on, and the window is
// a top-level chrome window showing the shell document with the system
// principal. That shuts out every other document and the shell loaded in a
// frame (from content or chrome). It is a check on the argument, so it
// guards against mistakes rather than against other chrome code, which is
// already fully privileged; content can't import this module.
//
// `config` is computed by computeSkinkConfig() (SkinkUIParent.sys.mjs),
// the function SkinkUIParent's own "config" case calls. The shell has no
// memory service yet, so it reports localMemory off. Every other action
// rejects: this host doesn't yet serve anything the chat or a pane needs
// (link handling and page layout come later).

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
  const bc = window.browsingContext;
  if (!bc || bc.isContent || bc.top !== bc) {
    throw new Error("SkinkUIHost refuses a shell that isn't a top-level chrome window");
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
      if (action === "config") return computeSkinkConfig(undefined, false);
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
