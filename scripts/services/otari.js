/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { otariEndpoints, otariRequestApi, parseOtariAddress } from "skink/otari/otariAddress";
import { dropOtariKey, registerOtariIpc, OTARI_IPC } from "skink/otari/otariMain";
import { registerWebSearchIpc, WEB_SEARCH_IPC } from "skink/search/searchMain";

const PREF = "skink.otari.providers";
const cipher = () => Cc["@mozilla.org/security/sdr;1"].getService(Ci.nsISecretDecoderRing);
// Behind a primary password that hasn't been given. The keys are there.
function locked() {
  const token = Cc["@mozilla.org/security/internalkeytoken;1"].createInstance(Ci.nsIPKCS11Token);
  return token.hasPassword && !token.isLoggedIn;
}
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
      return { provider: record.provider, key: null, unreadable: locked() ? "locked" : "damaged" };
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
      // A new key that can't be saved never replaces one that is.
      if (!secret && (provider === "chat" || (key && data.get(api)?.secret))) return;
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
      // Only search sign-ins may route queries away from the default provider.
      return [...records()].filter(([, record]) => record.provider !== "chat").map(([api]) => api).reverse();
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
  async function signIn(address, provider) {
    if (provider === "chat") {
      const parsed = parseOtariAddress(address);
      if (!parsed.ok) return "failed";
      // Bare addresses normally probe /models. That must wait for chat consent.
      address = parsed.origin + (parsed.prefix || "/api/v1");
    }
    // Otari may refuse a key saved before its API moved. Signing in again keeps
    // that record's address, so the chats kept under it stay. The old key goes
    // only once the new one is saved.
    const old = provider === "chat" && otariRequestApi(address) !== address ? records().get(address) : null;
    if (old) {
      try {
        cipher().encryptString("check"); // or a locked store would lose both keys
      } catch {
        return "locked";
      }
    } else if (provider === "chat" && records().has(address)) return "failed";
    const result = await handlers.get(OTARI_IPC.connect)(null, address, "skink");
    if (!result.ok) return result.reason === "cancelled" ? "cancelled" : "failed";
    // A new key that isn't kept would go on working at Otari, unseen.
    const drop = why => {
      const { origin, prefix } = parseOtariAddress(result.api);
      void dropOtariKey(otariEndpoints(origin, prefix), result.key);
      return why;
    };
    if (!old && records().has(result.api)) return drop("failed");
    await handlers.get(OTARI_IPC.saved)(null, result.api, result.key, old?.provider ?? provider);
    return keys.get(result.api)?.key === result.key ? "connected" : drop("locked");
  }
  return (action, args) => {
    if (action === "otari.searchServers") return keys.saved();
    if (action === "otari.useChatForSearch") {
      const data = records();
      const record = data.get(args[0]);
      if (record?.provider !== "chat" || !record.secret || keys.saved().length) return "failed";
      // Changing the encrypted secret would revoke the active chat.
      record.provider = "search";
      Services.prefs.setStringPref(PREF, JSON.stringify([...data]));
      return "connected";
    }
    if (action === "otari.connectSearch") return signIn(args[0], "search");
    if (action === "otari.connectChat") return signIn(args[0], "chat");
    if (action === "otari.chatServers") {
      return [...records()].filter(([, record]) => record.provider === "chat").map(([api]) => api);
    }
    const handler = handlers.get(routes.get(action));
    if (!handler) throw new Error("Unknown Otari request");
    return handler(null, ...args);
  };
}
