/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export const { setTimeout, clearTimeout, setInterval, clearInterval } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
const base64url = bytes => ChromeUtils.base64URLEncode(bytes, {pad: false});

export function randomBytes(length) {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return {
    toString(encoding) {
      if (encoding === "hex") return bytes.toHex();
      if (encoding === "base64url") return base64url(bytes);
      throw new Error("Unexpected random byte encoding");
    },
  };
}

export function createHash(algorithm) {
  if (algorithm !== "sha256") throw new Error("Expected PKCE SHA-256");
  const hash = Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash);
  hash.init(hash.SHA256);
  return {
    update(value) {
      const bytes = new TextEncoder().encode(value);
      hash.update(bytes, bytes.length);
      return this;
    },
    digest() {
      return base64url(Uint8Array.from(hash.finish(false), c => c.charCodeAt(0)));
    },
  };
}

// Only the loopback callback used by the pinned Otari OAuth flow.
export function createServer(callback) {
  const { HttpServer } = ChromeUtils.importESModule("chrome://remote/content/server/httpd.sys.mjs");
  const server = new HttpServer();
  server.registerPathHandler("/", (request, response) => {
    callback({headers: {host: request.getHeader("Host")}, url: "/?" + request.queryString}, {
      writeHead(status, headers = {}) {
        response.setStatusLine(request.httpVersion, status, status === 200 ? "OK" : "Rejected");
        for (const [name, value] of Object.entries(headers)) response.setHeader(name, value, false);
        return {end(body) { if (body) response.write(body); }};
      },
    });
  });
  let reject;
  return {
    once(event, handler) {
      if (event !== "error") throw new Error("Unexpected listener");
      reject = handler;
    },
    listen(port, host, ready) {
      if (port !== 0 || host !== "127.0.0.1") throw new Error("Expected loopback");
      try { server.start(-1); ready(); } catch (error) { reject(error); }
    },
    address: () => ({port: server.identity.primaryPort}),
    closeAllConnections() { server.stop(() => {}); },
    close() {},
  };
}

export function timeoutSignal(ms) {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}
