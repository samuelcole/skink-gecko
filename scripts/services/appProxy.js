/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The sandbox for MCP App frames, ported from goose's acp/mcp_app_proxy.rs so
// the pinned renderer runs unchanged. Two loopback servers give two origins:
// the proxy page (with the secret, which only Skink's renderer holds) and the
// guest page that holds the app's HTML. The proxy page's CSP comes from the
// app's declared domains, and the guest page is served under it.
import PROXY_HTML from "goose-acp/templates/mcp_app_proxy.html";

const GUEST_TTL_MS = 300 * 1000;
const GUEST_MAX_ENTRIES = 64;
const BODY_LIMIT = 16 * 1024 * 1024;
const HEAD_LIMIT = 64 * 1024;
const REASONS = {200: "OK", 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden",
  404: "Not Found", 405: "Method Not Allowed", 413: "Payload Too Large"};

function isDnsLabel(label) {
  return /^[A-Za-z0-9-]+$/.test(label) && !label.startsWith("-") && !label.endsWith("-");
}

function isIpv4(host) {
  const parts = host.split(".");
  return parts.length === 4 && parts.every(p => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}

// goose's is_valid_csp_host_source, without IPv6 literals.
function isHostSource(source) {
  if (!source || source === "*" || source.includes("@")) return false;
  const colon = source.lastIndexOf(":");
  let host = source;
  if (colon !== -1) {
    const port = source.slice(colon + 1);
    if (!/^\d{1,5}$/.test(port) || Number(port) > 65535) return false;
    host = source.slice(0, colon);
  }
  if (!host) return false;
  if (host.startsWith("*.")) host = host.slice(2);
  if (host.toLowerCase() === "localhost" || isIpv4(host)) return true;
  return host.includes(".") && host.split(".").every(label => isDnsLabel(label));
}

// goose's normalize_csp_source: an origin or host source, or nothing.
export function normalizeCspSource(raw) {
  const source = raw.trim();
  if (!source || /[\s;,"']/.test(source)) return null;
  const split = source.indexOf("://");
  if (split !== -1) {
    const scheme = source.slice(0, split).toLowerCase();
    if (!["http", "https", "ws", "wss"].includes(scheme)) return null;
    const authority = source.slice(split + 3).split(/[/?#]/)[0];
    return isHostSource(authority) ? `${scheme}://${authority.toLowerCase()}` : null;
  }
  return isHostSource(source) ? source.toLowerCase() : null;
}

export function parseDomains(value) {
  return value ? value.split(",").map(normalizeCspSource).filter(Boolean) : [];
}

// goose's build_outer_csp.
export function outerCsp({connect = [], resource = [], frame = [], baseUri = [], script = []}, guestOrigin) {
  const list = items => items.length ? " " + items.join(" ") : "";
  const resources = list(resource);
  const scripts = list(script);
  return [
    "default-src 'none'",
    `script-src 'self' 'unsafe-inline'${resources}${scripts}`,
    `script-src-elem 'self' 'unsafe-inline'${resources}${scripts}`,
    `style-src 'self' 'unsafe-inline'${resources}`,
    `style-src-elem 'self' 'unsafe-inline'${resources}`,
    `connect-src 'self'${list(connect)}`,
    `img-src 'self' data: blob:${resources}`,
    `font-src 'self'${resources}`,
    `media-src 'self' data: blob:${resources}`,
    `frame-src 'self' ${guestOrigin}${list(frame)}`,
    "object-src 'none'",
    "form-action 'none'",
    `base-uri 'self'${list(baseUri)}`,
  ].join("; ");
}

function response(status, body = "", headers = {}) {
  const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
  return {status, bytes, headers: {"Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...headers}};
}

function equalSecret(a, b) {
  if (typeof a !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// One request per connection, answered and closed.
function listen(handle) {
  const server = Cc["@mozilla.org/network/server-socket;1"].createInstance(Ci.nsIServerSocket);
  server.init(-1, /* loopbackOnly */ true, -1);
  server.asyncListen({
    onSocketAccepted(_server, transport) {
      const input = transport.openInputStream(0, 0, 0).QueryInterface(Ci.nsIAsyncInputStream);
      const output = transport.openOutputStream(Ci.nsITransport.OPEN_BLOCKING, 0, 0);
      const binIn = Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
      binIn.setInputStream(input);
      const binOut = Cc["@mozilla.org/binaryoutputstream;1"].createInstance(Ci.nsIBinaryOutputStream);
      binOut.setOutputStream(output);
      const chunks = [];
      let size = 0;
      let done = false;
      const close = () => {
        done = true;
        try { input.close(); output.close(); } catch {}
      };
      const send = res => {
        const head = [`HTTP/1.1 ${res.status} ${REASONS[res.status] ?? ""}`,
          ...Object.entries(res.headers).map(([k, v]) => `${k}: ${v}`),
          `Content-Length: ${res.bytes.length}`, "Connection: close", "", ""].join("\r\n");
        try {
          binOut.writeByteArray(new TextEncoder().encode(head));
          binOut.writeByteArray(res.bytes);
        } catch {}
        close();
      };
      const parse = () => {
        const buf = new Uint8Array(size);
        let at = 0;
        for (const chunk of chunks) { buf.set(chunk, at); at += chunk.length; }
        let end = -1;
        for (let i = 3; i < buf.length; i++) {
          if (buf[i - 3] === 13 && buf[i - 2] === 10 && buf[i - 1] === 13 && buf[i] === 10) { end = i + 1; break; }
        }
        if (end < 0) {
          if (buf.length > HEAD_LIMIT) send(response(400));
          return;
        }
        const lines = new TextDecoder().decode(buf.subarray(0, end)).split("\r\n");
        const [method, target] = lines[0].split(" ");
        const headers = {};
        for (const line of lines.slice(1)) {
          const i = line.indexOf(":");
          if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
        }
        const length = Number(headers["content-length"] ?? 0);
        if (!Number.isSafeInteger(length) || length < 0 || length > BODY_LIMIT) {
          send(response(413));
          return;
        }
        if (buf.length < end + length) return;
        let url;
        try { url = new URL(target, "http://127.0.0.1"); }
        catch { send(response(400)); return; }
        let res;
        try { res = handle(method, url, headers, buf.subarray(end, end + length)); }
        catch { res = response(400); }
        send(res);
      };
      const wait = () => input.asyncWait({
        onInputStreamReady() {
          if (done) return;
          let n;
          try { n = input.available(); } catch { close(); return; }
          if (!n) { close(); return; }
          const chunk = new Uint8Array(binIn.readByteArray(n));
          chunks.push(chunk);
          size += chunk.length;
          if (size > BODY_LIMIT + HEAD_LIMIT) { send(response(413)); return; }
          parse();
          if (!done) wait();
        },
      }, 0, 0, Services.tm.currentThread);
      wait();
    },
    onStopListening() {},
  });
  return server;
}

let proxy = null;

export function appProxy() {
  if (proxy) return proxy;
  const secret = crypto.randomUUID() + crypto.randomUUID();
  const guests = new Map();
  const expire = () => {
    const cutoff = Date.now() - GUEST_TTL_MS;
    for (const [nonce, entry] of guests) if (entry.created <= cutoff) guests.delete(nonce);
  };

  const guestServer = listen((method, url) => {
    if (method !== "GET") return response(405, "", {Allow: "GET"});
    if (url.pathname !== "/mcp-app-guest") return response(404);
    expire();
    const entry = guests.get(url.searchParams.get("nonce"));
    if (!entry) return response(404, "Guest content not found");
    return response(200, entry.html, {"Content-Type": "text/html; charset=utf-8",
      "Referrer-Policy": "strict-origin", ...(entry.csp && {"Content-Security-Policy": entry.csp})});
  });
  const guestOrigin = `http://127.0.0.1:${guestServer.port}`;

  const proxyServer = listen((method, url, headers, body) => {
    if (url.pathname === "/mcp-app-proxy") {
      if (method !== "GET") return response(405, "", {Allow: "GET"});
      if (!equalSecret(url.searchParams.get("secret"), secret)) return response(401, "Unauthorized");
      const csp = outerCsp({
        connect: parseDomains(url.searchParams.get("connect_domains")),
        resource: parseDomains(url.searchParams.get("resource_domains")),
        frame: parseDomains(url.searchParams.get("frame_domains")),
        baseUri: parseDomains(url.searchParams.get("base_uri_domains")),
        script: parseDomains(url.searchParams.get("script_domains")),
      }, guestOrigin);
      return response(200, PROXY_HTML.replace("{{OUTER_CSP}}", csp),
        {"Content-Type": "text/html; charset=utf-8", "Referrer-Policy": "no-referrer"});
    }
    if (url.pathname === "/mcp-app-guest") {
      if (method !== "POST") return response(405, "", {Allow: "POST"});
      // Only the proxy page stores a guest page, from its own origin.
      if (headers.origin !== proxyOrigin) return response(403, "Forbidden");
      const data = JSON.parse(new TextDecoder().decode(body));
      if (!equalSecret(data?.secret, secret)) return response(401, "Unauthorized");
      const csp = data.csp ?? "";
      if (typeof data.html !== "string" || typeof csp !== "string" || !/^[\x20-\x7e]*$/.test(csp)) {
        return response(400, "Invalid guest");
      }
      expire();
      if (guests.size >= GUEST_MAX_ENTRIES) {
        let oldest = null;
        for (const [nonce, entry] of guests) if (!oldest || entry.created < guests.get(oldest).created) oldest = nonce;
        guests.delete(oldest);
      }
      const nonce = crypto.randomUUID();
      guests.set(nonce, {html: data.html, csp, created: Date.now()});
      return response(200, JSON.stringify({nonce, guestUrl: `${guestOrigin}/mcp-app-guest?nonce=${nonce}`}),
        {"Content-Type": "application/json"});
    }
    return response(404);
  });
  const proxyOrigin = `http://127.0.0.1:${proxyServer.port}`;

  // The renderer turns this ACP-style address into the proxy's HTTP base.
  proxy = {url: `ws://127.0.0.1:${proxyServer.port}`, secret};
  return proxy;
}
