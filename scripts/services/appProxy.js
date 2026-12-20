/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The sandbox for MCP App frames, ported from goose's acp/mcp_app_proxy.rs so
// the pinned renderer runs unchanged. A loopback proxy page (with the secret,
// which only Skink's renderer holds) holds each frame and stores the app's
// HTML for a guest page on another loopback origin. Unlike goose, each site
// gets its own guest origin, so apps from different sites share no storage.
// The guest page is served under a CSP built from the app's declared domains.
import PROXY_HTML from "goose-acp/templates/mcp_app_proxy.html";

const { NetUtil } = ChromeUtils.importESModule("resource://gre/modules/NetUtil.sys.mjs");
const { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");

const GUEST_TTL_MS = 300 * 1000;
const GUEST_MAX_ENTRIES = 64;
const SITE_MAX = 32;
const BODY_LIMIT = 16 * 1024 * 1024;
const HEAD_LIMIT = 16 * 1024;
const IDLE_MS = 30 * 1000;
const CONNECTION_MAX = 32;
const REASONS = {200: "OK", 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden",
  404: "Not Found", 405: "Method Not Allowed", 413: "Payload Too Large", 415: "Unsupported Media Type"};

function isDnsLabel(label) {
  return /^[A-Za-z0-9-]+$/.test(label) && !label.startsWith("-") && !label.endsWith("-");
}

// goose's is_valid_csp_host_source, narrowed: a site's app names hosts by
// DNS name only, never `localhost` or an IP literal. A DNS name can still
// resolve to loopback; publicGuest() stops requests that reach it.
function isHostSource(source) {
  if (!source || source === "*" || source.includes("@")) return false;
  const colon = source.lastIndexOf(":");
  let host = source;
  if (colon !== -1) {
    const port = source.slice(colon + 1);
    if (!/^\d{1,5}$/.test(port) || Number(port) > 65535) return false;
    host = source.slice(0, colon);
  }
  if (host.startsWith("*.")) host = host.slice(2);
  const labels = host.split(".");
  return labels.length > 1 && labels.every(isDnsLabel) && !/^\d+$/.test(labels.at(-1)) &&
    host.toLowerCase() !== "localhost" && !host.toLowerCase().endsWith(".localhost");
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

function concat(chunks, size) {
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) { out.set(chunk, at); at += chunk.length; }
  return out;
}

// One request per connection, answered and closed. `route` sees the request
// line and headers before any body is read, and returns either a response
// or a handler for the body it accepts.
function listen(route) {
  const server = Cc["@mozilla.org/network/server-socket;1"].createInstance(Ci.nsIServerSocket);
  server.init(-1, /* loopbackOnly */ true, -1);
  let open = 0;
  server.asyncListen({
    onSocketAccepted(_server, transport) {
      if (open >= CONNECTION_MAX) {
        transport.close(Cr.NS_BINDING_ABORTED);
        return;
      }
      open++;
      const input = transport.openInputStream(0, 0, 0).QueryInterface(Ci.nsIAsyncInputStream);
      const output = transport.openOutputStream(0, 0, 0);
      const binIn = Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
      binIn.setInputStream(input);
      let head = new Uint8Array();
      let body = null;
      let done = false;
      let sent = false;
      const close = () => {
        if (done) return;
        done = true;
        open--;
        clearTimeout(timer);
        try { input.close(); } catch {}
        try { output.close(); } catch {}
      };
      let timer = setTimeout(close, IDLE_MS);
      const send = res => {
        if (done || sent) return;
        sent = true;
        clearTimeout(timer);
        timer = setTimeout(close, IDLE_MS);
        const head = new TextEncoder().encode([`HTTP/1.1 ${res.status} ${REASONS[res.status] ?? ""}`,
          ...Object.entries(res.headers).map(([k, v]) => `${k}: ${v}`),
          `Content-Length: ${res.bytes.length}`, "Connection: close", "", ""].join("\r\n"));
        const bytes = concat([head, res.bytes], head.length + res.bytes.length);
        const source = Cc["@mozilla.org/io/arraybuffer-input-stream;1"].createInstance(Ci.nsIArrayBufferInputStream);
        source.setData(bytes.buffer, 0, bytes.length);
        try { input.close(); } catch {}
        NetUtil.asyncCopy(source, output, () => close());
      };
      const startBody = () => {
        const end = (() => {
          for (let i = 3; i < head.length; i++) {
            if (head[i - 3] === 13 && head[i - 2] === 10 && head[i - 1] === 13 && head[i] === 10) return i + 1;
          }
          return -1;
        })();
        if (end < 0) {
          if (head.length > HEAD_LIMIT) send(response(400));
          return;
        }
        if (end > HEAD_LIMIT) return send(response(400));
        const lines = new TextDecoder().decode(head.subarray(0, end)).split("\r\n");
        const [method, target] = lines[0].split(" ");
        const headers = {};
        for (const line of lines.slice(1)) {
          const i = line.indexOf(":");
          if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
        }
        const length = Number(headers["content-length"] ?? 0);
        if (!Number.isSafeInteger(length) || length < 0) return send(response(400));
        if (headers["transfer-encoding"]) return send(response(400));
        let url;
        try { url = new URL(target, "http://127.0.0.1"); }
        catch { return send(response(400)); }
        let routed;
        try { routed = route(method, url, headers, length); }
        catch { routed = response(400); }
        if (routed.status) return send(routed);
        body = {length, handle: routed.body, chunks: [head.subarray(end)], size: head.length - end};
        head = null;
        finishBody();
      };
      const finishBody = () => {
        if (body.size > body.length) return send(response(400));
        if (body.size < body.length) return;
        let res;
        try { res = body.handle(concat(body.chunks, body.size)); }
        catch { res = response(400); }
        send(res);
      };
      const wait = () => input.asyncWait({
        onInputStreamReady() {
          if (done || sent) return;
          try {
            const n = input.available();
            if (!n) { close(); return; }
            const chunk = new Uint8Array(binIn.readByteArray(n));
            if (body) {
              body.chunks.push(chunk);
              body.size += chunk.length;
              finishBody();
            } else {
              head = concat([head, chunk], head.length + chunk.length);
              startBody();
            }
          } catch {
            close();
            return;
          }
          if (!done && !sent) wait();
        },
      }, 0, 0, Services.tm.currentThread);
      wait();
    },
    onStopListening() {},
  });
  return server;
}

const noBody = (length, res) => length ? response(400) : res;

// Firefox's local-network access checks a request against the address of
// the page that makes it. A guest page is served from loopback, so on its own
// its requests to loopback or the local network are never checked. Marking
// its address public subjects them to the check, and the denied permissions
// refuse them without a prompt. The default branch keeps the list out of
// prefs.js, so a port from an earlier run is never marked public.
const PUBLIC_OVERRIDE = "network.lna.address_space.public.override";
const LOCAL_PERMISSIONS = ["loopback-network", "local-network"];

function publicGuest(principal, address, add) {
  const prefs = Services.prefs.getDefaultBranch("");
  const list = prefs.getStringPref(PUBLIC_OVERRIDE, "").split(",").map(a => a.trim()).filter(a => a && a !== address);
  if (add) list.push(address);
  prefs.setStringPref(PUBLIC_OVERRIDE, list.join(","));
  for (const type of LOCAL_PERMISSIONS) {
    if (add) {
      Services.perms.addFromPrincipal(principal, type, Ci.nsIPermissionManager.DENY_ACTION,
        Ci.nsIPermissionManager.EXPIRE_SESSION);
    } else {
      Services.perms.removeFromPrincipal(principal, type);
    }
  }
}

let proxy = null;

function startProxy() {
  const secret = crypto.randomUUID() + crypto.randomUUID();
  const sites = new Map(); // site -> {id, server, origin, guests}
  const byId = new Map();
  const expire = guests => {
    const cutoff = Date.now() - GUEST_TTL_MS;
    for (const [nonce, entry] of guests) if (entry.created <= cutoff) guests.delete(nonce);
  };

  const proxyServer = listen((method, url, headers, length) => {
    const match = /^\/site\/([0-9a-f-]{36})\/(mcp-app-proxy|mcp-app-guest)$/.exec(url.pathname);
    const site = match && byId.get(match[1]);
    if (!site) return response(404);
    if (match[2] === "mcp-app-proxy") {
      if (method !== "GET") return response(405, "", {Allow: "GET"});
      if (!equalSecret(url.searchParams.get("secret"), secret)) return response(401, "Unauthorized");
      const csp = outerCsp({
        connect: parseDomains(url.searchParams.get("connect_domains")),
        resource: parseDomains(url.searchParams.get("resource_domains")),
        frame: parseDomains(url.searchParams.get("frame_domains")),
        baseUri: parseDomains(url.searchParams.get("base_uri_domains")),
        script: parseDomains(url.searchParams.get("script_domains")),
      }, site.origin);
      return noBody(length, response(200, PROXY_HTML.replace("{{OUTER_CSP}}", () => csp),
        {"Content-Type": "text/html; charset=utf-8", "Referrer-Policy": "no-referrer"}));
    }
    if (method !== "POST") return response(405, "", {Allow: "POST"});
    // Only the proxy page stores a guest page, from its own origin, before
    // any of the body is read.
    if (headers.origin !== proxyOrigin) return response(403, "Forbidden");
    if (!/^application\/json(;|$)/i.test(headers["content-type"] ?? "")) return response(415);
    if (length > BODY_LIMIT) return response(413);
    return {body: bytes => {
      const data = JSON.parse(new TextDecoder().decode(bytes));
      if (!equalSecret(data?.secret, secret)) return response(401, "Unauthorized");
      const csp = data.csp ?? "";
      if (typeof data.html !== "string" || typeof csp !== "string" || !/^[\x20-\x7e]*$/.test(csp)) {
        return response(400, "Invalid guest");
      }
      expire(site.guests);
      if (site.guests.size >= GUEST_MAX_ENTRIES) {
        let oldest = null;
        for (const [nonce, entry] of site.guests) {
          if (!oldest || entry.created < site.guests.get(oldest).created) oldest = nonce;
        }
        site.guests.delete(oldest);
      }
      const nonce = crypto.randomUUID();
      site.guests.set(nonce, {html: data.html, csp, created: Date.now()});
      return response(200, JSON.stringify({nonce, guestUrl: `${site.origin}/mcp-app-guest?nonce=${nonce}`}),
        {"Content-Type": "application/json"});
    }};
  });
  const proxyOrigin = `http://127.0.0.1:${proxyServer.port}`;

  const forSite = key => {
    let site = sites.get(key);
    if (site) {
      sites.delete(key);
      sites.set(key, site);
      return site;
    }
    if (sites.size >= SITE_MAX) {
      const [oldKey, old] = sites.entries().next().value;
      sites.delete(oldKey);
      byId.delete(old.id);
      old.server.close();
      Services.perms.removeFromPrincipal(old.principal, "cookie");
      publicGuest(old.principal, old.address, false);
    }
    const guests = new Map();
    const server = listen((method, url, _headers, length) => {
      if (method !== "GET") return response(405, "", {Allow: "GET"});
      if (url.pathname !== "/mcp-app-guest") return response(404);
      expire(guests);
      const entry = guests.get(url.searchParams.get("nonce"));
      if (!entry) return response(404, "Guest content not found");
      return noBody(length, response(200, entry.html, {"Content-Type": "text/html; charset=utf-8",
        "Referrer-Policy": "strict-origin", ...(entry.csp && {"Content-Security-Policy": entry.csp})}));
    });
    const origin = `http://127.0.0.1:${server.port}`;
    // Cookies match by host, not port: without this, every site's guest
    // would share cookies with the others and with other loopback servers.
    const principal = Services.scriptSecurityManager.createContentPrincipalFromOrigin(origin);
    Services.perms.addFromPrincipal(principal, "cookie", Ci.nsICookiePermission.ACCESS_DENY,
      Ci.nsIPermissionManager.EXPIRE_SESSION);
    const address = `127.0.0.1:${server.port}`;
    publicGuest(principal, address, true);
    site = {id: crypto.randomUUID(), server, origin, principal, address, guests};
    sites.set(key, site);
    byId.set(site.id, site);
    return site;
  };
  return {secret, proxyServer, forSite};
}

// The proxy for one site's frames: an ACP-style address the renderer turns
// into the proxy's HTTP base, and the secret. Anything but a web origin
// shares one "app" origin; Gecko shows only sites' frames.
export function appProxy(site) {
  proxy ??= startProxy();
  let key = "app";
  try {
    const url = new URL(site);
    if (["http:", "https:"].includes(url.protocol)) key = url.origin;
  } catch {}
  const {id} = proxy.forSite(key);
  return {url: `ws://127.0.0.1:${proxy.proxyServer.port}/site/${id}`, secret: proxy.secret};
}
