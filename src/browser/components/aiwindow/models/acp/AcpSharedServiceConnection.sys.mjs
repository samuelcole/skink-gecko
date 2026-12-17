/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// An ACP connection to Skink's shared agent service (distro/agent-service in
// the goose repo): a long-running `goose serve` that several clients use at
// once, reached over a WebSocket on loopback TLS. This is one of two
// transports AcpAgent.sys.mjs can use (see Connection in AcpAgent.sys.mjs for
// the other, a spawned subprocess speaking ACP over stdin/stdout); both
// expose the same small interface (start/request/notify/respond/register/
// closed/kill) so AcpAgent's session and turn logic doesn't need to know
// which one it has.
//
// The service's certificate is self-signed, so Gecko's networking stack
// won't trust it by default. We pin it the way Firefox's own "add security
// exception" flow does (security/manager/pki/resources/content/
// exceptionDialog.js): learn the live certificate from one connection
// attempt, then call nsICertOverrideService.rememberValidityOverride for
// exactly this host:port, temporarily (session-only, cleared with the
// browser). The difference from that flow is that we never ask a human to
// eyeball the certificate: we only override when the certificate's own
// SHA-256 fingerprint matches the one the service's supervisor already wrote
// to the discovery file when it started goose (see readDiscovery below), so
// trust comes from that local file, never from the network.

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

const lazy = XPCOMUtils.declareLazy({
  certOverrideService: () =>
    Cc["@mozilla.org/security/certoverride;1"].getService(
      Ci.nsICertOverrideService
    ),
  AcpTabTools:
    "moz-src:///browser/components/aiwindow/models/acp/AcpTabTools.sys.mjs",
  console: () =>
    console.createInstance({
      prefix: "AcpSharedService",
      maxLogLevelPref: "browser.smartwindow.acp.logLevel",
    }),
});

export const SHARED_SERVICE_PREF = "browser.smartwindow.acp.sharedService";
const DISCOVERY_DIR_PREF =
  "browser.smartwindow.acp.sharedServiceDiscoveryDir";
const DISCOVERY_DIR_ENV = "SKINK_AGENT_SERVICE_DIR";
const DISCOVERY_FILE_NAME = "agent-service.json";

function normalizeFingerprint(fingerprint) {
  return (fingerprint ?? "").replace(/[^0-9a-fA-F]/g, "").toUpperCase();
}

/**
 * Strips what shouldn't reach the console from a line before it's logged:
 * a bearer token, and a `token=` query value (this transport's own acpUrl,
 * from the discovery file, carries its token there - never logged directly,
 * but redacted here too in case a future line echoes it). Applied to every
 * line this module logs, in either direction.
 *
 * @param {string} line
 * @returns {string}
 */
function redact(line) {
  return line
    .replace(/Bearer [\w-]+/g, "Bearer <redacted>")
    .replace(/([?&]token=)[^&\s"]+/gi, "$1<redacted>");
}

// A test-only re-export, the same pattern AcpAgent.sys.mjs's
// _redactForTesting uses, for a direct check of what gets stripped before
// any line reaches the console.
export const _redactForTesting = redact;

function home() {
  return Services.dirsvc.get("Home", Ci.nsIFile).path;
}

/**
 * Where to find the discovery file the shared agent service's supervisor
 * writes (distro/agent-service/lib/discovery.mjs in the goose repo, same
 * shape and default: resolveDiscoveryDir's own fallback there). Checks must
 * set either the pref or SKINK_AGENT_SERVICE_DIR to a throwaway directory;
 * production code (the agent picker, detecting whether Skink's
 * shared service is on this Mac) leaves both unset and gets this real
 * default instead.
 */
function discoveryDir() {
  const fromPref = Services.prefs.getStringPref(DISCOVERY_DIR_PREF, "");
  if (fromPref) {
    return fromPref;
  }
  const fromEnv = Services.env.get(DISCOVERY_DIR_ENV);
  if (fromEnv) {
    return fromEnv;
  }
  return PathUtils.join(home(), "Library", "Application Support", "Skink");
}

/**
 * Whether the shared agent service's discovery file exists - detection only,
 * no connection attempt and no secret read.
 *
 * @returns {Promise<boolean>}
 */
export async function isAvailable() {
  try {
    return await IOUtils.exists(
      PathUtils.join(discoveryDir(), DISCOVERY_FILE_NAME)
    );
  } catch {
    return false;
  }
}

/**
 * Reads and validates the discovery file. Mirrors the shape
 * distro/agent-service/lib/discovery.mjs's readDiscoveryFile checks, so a
 * file the supervisor wrote validates the same way on both sides.
 *
 * @returns {Promise<{acpUrl: string, secret: string, certFingerprint: string, goosePid: number}>}
 */
async function readDiscovery() {
  const path = PathUtils.join(discoveryDir(), DISCOVERY_FILE_NAME);
  let data;
  try {
    data = JSON.parse(await IOUtils.readUTF8(path));
  } catch (e) {
    throw new Error(`could not read the shared agent service's discovery file at ${path}: ${e}`);
  }
  if (
    !data ||
    data.version !== 1 ||
    typeof data.acpUrl !== "string" ||
    typeof data.secret !== "string" ||
    typeof data.certFingerprint !== "string" ||
    typeof data.goosePid !== "number"
  ) {
    throw new Error(`${path} is not a usable discovery file`);
  }
  return data;
}

function statusUrlFor(acpUrl) {
  const url = new URL(acpUrl);
  const scheme = url.protocol === "wss:" ? "https:" : "http:";
  return `${scheme}//${url.hostname}:${url.port}/status`;
}

/**
 * GETs statusUrl with XMLHttpRequest, so we can read the live TLS
 * certificate off the request's channel the way
 * security/manager/pki/resources/content/exceptionDialog.js's checkCert
 * does, whether or not the request itself succeeds.
 *
 * @returns {Promise<{ok: boolean, cert: nsIX509Cert|null}>}
 */
function probeCertificate(statusUrl) {
  return new Promise(resolve => {
    const req = new XMLHttpRequest();
    const finish = () => {
      const cert = req.channel?.securityInfo?.serverCert ?? null;
      resolve({ ok: req.status === 200, cert });
    };
    req.open("GET", statusUrl);
    req.onload = finish;
    req.onerror = finish;
    req.send(null);
  });
}

/**
 * Pins the service's certificate for exactly statusUrl's host and port, but
 * only when the live certificate's SHA-256 fingerprint matches
 * expectedFingerprint (from the discovery file, never from the network).
 * Throws rather than widening trust on a mismatch.
 */
async function ensurePinned(statusUrl, expectedFingerprint) {
  const { ok, cert } = await probeCertificate(statusUrl);
  if (ok) {
    // Already trusted (an earlier call in this session pinned it).
    return;
  }
  if (!cert) {
    throw new Error(
      `could not reach ${statusUrl} and no certificate was offered to pin`
    );
  }
  if (
    normalizeFingerprint(cert.sha256Fingerprint) !==
    normalizeFingerprint(expectedFingerprint)
  ) {
    throw new Error(
      `the shared agent service's certificate does not match the fingerprint in its discovery file; refusing to trust it`
    );
  }
  const url = new URL(statusUrl);
  // Session-only: this override never outlives the browser, and never
  // widens past this one host:port.
  lazy.certOverrideService.rememberValidityOverride(
    url.hostname,
    Number(url.port),
    {},
    cert,
    /* aTemporary */ true
  );
  const recheck = await probeCertificate(statusUrl);
  if (!recheck.ok) {
    throw new Error(
      `pinned ${url.hostname}:${url.port}'s certificate but still could not reach ${statusUrl}`
    );
  }
}

// Chrome JS can't construct WebSocket directly (bug 784686: it needs a
// window). We keep one windowless browser alive for the module's lifetime,
// as services/fxaccounts/FxAccountsPairingChannel.sys.mjs does, and take its
// WebSocket constructor.
let windowlessWebSocket = null;
function getWebSocketConstructor() {
  if (!windowlessWebSocket) {
    const browser = Services.appShell.createWindowlessBrowser(true);
    windowlessWebSocket = browser.document.defaultView.WebSocket;
    // Keep the browser referenced so it, and the WebSocket constructor it
    // owns, aren't garbage collected out from under us.
    getWebSocketConstructor.browser = browser;
  }
  return windowlessWebSocket;
}

function openSocket(url) {
  const WebSocketCtor = getWebSocketConstructor();
  return new Promise((resolve, reject) => {
    const ws = new WebSocketCtor(url);
    const onOpen = () => {
      cleanup();
      resolve(ws);
    };
    const onError = () => {
      cleanup();
      reject(new Error(`could not open a WebSocket to the shared agent service`));
    };
    const cleanup = () => {
      ws.removeEventListener("open", onOpen);
      ws.removeEventListener("error", onError);
    };
    ws.addEventListener("open", onOpen, { once: true });
    ws.addEventListener("error", onError, { once: true });
  });
}

/**
 * One ACP connection to the shared agent service, over a pinned WebSocket.
 * Same public shape as AcpAgent.sys.mjs's Connection (the subprocess
 * transport), so sessionFor/runTurn there don't need to know which transport
 * they have.
 */
export class SharedServiceConnection {
  #ws = null;
  #nextId = 0;
  #waiting = new Map();
  #sessions = new Map();
  closed = false;

  static async start() {
    const discovery = await readDiscovery();
    await ensurePinned(statusUrlFor(discovery.acpUrl), discovery.certFingerprint);
    const conn = new SharedServiceConnection();
    conn.#ws = await openSocket(discovery.acpUrl);
    conn.#ws.addEventListener("message", event => conn.#onMessage(event.data));
    conn.#ws.addEventListener("close", () => conn.#onExit());
    const init = await conn.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
      clientInfo: { name: "firefox-smart-window", version: "0" },
    });
    conn.agentCapabilities = init.agentCapabilities ?? {};
    return conn;
  }

  #onMessage(raw) {
    // Each WebSocket text frame should be one JSON-RPC message, but parse
    // defensively: fall back to newline-delimited messages in one frame, the
    // shape the subprocess transport uses, in case the server ever batches.
    let lines;
    try {
      JSON.parse(raw);
      lines = [raw];
    } catch {
      lines = raw.split("\n").map(line => line.trim()).filter(Boolean);
    }
    for (const line of lines) {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        lazy.console.warn("not JSON from the shared agent service", line.slice(0, 200));
        continue;
      }
      lazy.console.debug("<", redact(line).slice(0, 600));
      this.#dispatch(msg);
    }
  }

  #dispatch(msg) {
    if (msg.method) {
      this.#onAgentMessage(msg);
    } else if (this.#waiting.has(msg.id)) {
      const { resolve, reject } = this.#waiting.get(msg.id);
      this.#waiting.delete(msg.id);
      if (msg.error) {
        reject(Object.assign(new Error(msg.error.message), { acp: msg.error }));
      } else {
        resolve(msg.result);
      }
    }
  }

  #onExit() {
    this.closed = true;
    for (const { reject } of this.#waiting.values()) {
      reject(new Error("the shared agent service closed the connection"));
    }
    this.#waiting.clear();
    for (const session of this.#sessions.values()) {
      lazy.AcpTabTools.revoke(session.tools?.token);
      session.onUpdate({ sessionUpdate: "_agent_exited" });
    }
  }

  #send(obj) {
    const line = JSON.stringify({ jsonrpc: "2.0", ...obj });
    lazy.console.debug(">", redact(line).slice(0, 600));
    this.#ws.send(line);
  }

  request(method, params) {
    if (this.closed) {
      return Promise.reject(new Error("the shared agent service connection is closed"));
    }
    const id = ++this.#nextId;
    this.#send({ id, method, params });
    return new Promise((resolve, reject) => this.#waiting.set(id, { resolve, reject }));
  }

  notify(method, params) {
    if (!this.closed) {
      this.#send({ method, params });
    }
  }

  respond(id, result) {
    this.#send({ id, result });
  }

  register(sessionId, session) {
    this.#sessions.set(sessionId, session);
  }

  /** Drops a session this connection no longer owns - see AcpAgent.sys.mjs's
   * sessionFor and onConversationDeleted, the only callers. */
  unregister(sessionId) {
    this.#sessions.delete(sessionId);
  }

  /** A test-only seam: how many sessions this connection still routes
   * messages to. */
  sessionCountForTesting() {
    return this.#sessions.size;
  }

  async #onAgentMessage(msg) {
    const session = this.#sessions.get(msg.params?.sessionId);
    if (msg.method === "session/update") {
      session?.onUpdate(msg.params.update);
      return;
    }
    if (msg.method === "session/request_permission" && session) {
      let outcome;
      try {
        outcome = await session.onPermission(msg.params);
      } catch (err) {
        // Whatever broke, the agent's request still needs an answer: never
        // leave it hanging, and never let a bug here answer as an allow.
        lazy.console.error("onPermission failed; refusing the request", err);
        outcome = { outcome: "cancelled" };
      }
      this.respond(msg.id, { outcome });
      return;
    }
    if (msg.id != null) {
      this.#send({
        id: msg.id,
        error: { code: -32601, message: `Not offered: ${msg.method}` },
      });
    }
  }

  kill() {
    try {
      this.#ws?.close();
    } catch {
      // Already closed.
    }
  }
}
