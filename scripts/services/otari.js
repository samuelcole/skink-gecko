/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { registerOtariIpc, OTARI_IPC } from "skink/otari/otariMain";
import { registerWebSearchIpc, WEB_SEARCH_IPC } from "skink/search/searchMain";

const PREF = "skink.otari.providers";
const cipher = () => Cc["@mozilla.org/security/sdr;1"].getService(Ci.nsISecretDecoderRing);
function records() {
  return new Map(JSON.parse(Services.prefs.getStringPref(PREF, "[]")));
}

export function otariKeys(encrypt = value => cipher().encryptString(value)) {
  return {
    get(api) {
      const record = records().get(api);
      if (!record?.secret) return record;
      try {
        const saved = JSON.parse(cipher().decryptString(record.secret));
        if (saved.api === api) return { ...record, ...saved };
      } catch {
        // A locked key still selects Otari. Never send this query elsewhere.
      }
      return { provider: record.provider, key: null };
    },
    set(api, {provider, key, manageUrl}) {
      const data = records();
      let secret = null;
      if (key) {
        try {
          secret = encrypt(JSON.stringify({api, key, manageUrl}));
        } catch {
          // Cancelling the primary password prompt must not reroute searches.
        }
      }
      data.delete(api);
      data.set(api, {provider, secret});
      Services.prefs.setStringPref(PREF, JSON.stringify([...data]));
    },
    delete(api) {
      const data = records();
      data.delete(api);
      Services.prefs.setStringPref(PREF, JSON.stringify([...data]));
    },
    saved() {
      return [...records().keys()].reverse();
    },
    keyed() {
      return this.saved().flatMap(api => {
        const key = this.get(api)?.key;
        return key ? [{api, key}] : [];
      });
    },
  };
}

export function otariServices(open) {
  const keys = otariKeys();
  const handlers = new Map();
  const ipc = {handle: (id, handler) => handlers.set(id, handler)};
  registerOtariIpc(ipc, open, keys);
  registerWebSearchIpc(ipc, keys, (url, init) =>
    fetch(url, {...init, credentials: "omit", redirect: "error"}));
  const routes = new Map(Object.entries(OTARI_IPC).map(([name, id]) => ["otari." + name, id]));
  routes.set("search.web", WEB_SEARCH_IPC);
  async function connectSearch(address) {
    const result = await handlers.get(OTARI_IPC.connect)(null, address, "skink");
    if (!result.ok) return result.reason === "cancelled" ? "cancelled" : "failed";
    await handlers.get(OTARI_IPC.saved)(null, result.api, result.key, "search");
    const info = await handlers.get(OTARI_IPC.keyInfo)(null, result.api);
    return info.revocable ? "connected" : "locked";
  }
  return (action, args) => {
    if (action === "otari.searchServers") return keys.saved();
    if (action === "otari.connectSearch") return connectSearch(args[0]);
    const handler = handlers.get(routes.get(action));
    if (!handler) throw new Error("Unknown Otari request");
    return handler(null, ...args);
  };
}
