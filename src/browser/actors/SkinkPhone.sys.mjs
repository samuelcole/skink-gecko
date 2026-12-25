/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Lets a phone the person has paired use the agent this window started. The
// rules are in SkinkDoor.sys.mjs; this has the port, what's kept, and the way
// to the agent.
//
// - It's off, and for now only a check with a store of its own can turn it on,
//   by how it starts Skink. No setting or profile can.
// - Even then no port is open until the person asks for a code, and none once
//   the code has run out and no phone is paired.
// - The port is on this computer only. What brings a phone to it, such as
//   Tailscale, is the person's own, and Skink never changes that.
// - What a phone may ask is decided by the agent, which has it as a guest.

import { base64, makeDoor, readRequest, textOf } from "resource:///actors/SkinkDoor.sys.mjs";
import { paths } from "resource:///actors/SkinkUIParent.sys.mjs";
import { clearInterval, clearTimeout, setInterval, setTimeout } from "resource://gre/modules/Timer.sys.mjs";

const PREFS = "skink.phone.";
const MAX_LINE = 8 * 1024 * 1024; // the agent's
const MAX_UNSENT = 8 * 1024 * 1024; // for a phone that doesn't read
const MAX_CONNECTIONS = 32;
const SLOW_MS = 15 * 1000; // to say what it wants
const BEAT_MS = 20 * 1000; // so that a phone knows it's still connected
const REASONS = { 200: "OK", 202: "Accepted", 204: "No Content", 400: "Bad Request", 403: "Forbidden" };
const FIRST = "computer-0"; // this file's own request to the agent
const METHODS = new Set(["session/load", "session/prompt", "session/cancel", "session/close", "skink/items"]);

const encoder = new TextEncoder();
function bytesOf(text) {
  const bytes = encoder.encode(text);
  let out = "";
  for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return out;
}

// Both ends of one connection, on the main thread and never waiting there.
// `got` is told what came, as a string of bytes, and `ended` once.
function wire(transport, { got, ended }) {
  const input = transport.openInputStream(0, 0, 0).QueryInterface(Ci.nsIAsyncInputStream);
  const output = transport.openOutputStream(0, 0, 0).QueryInterface(Ci.nsIAsyncOutputStream);
  const reader = Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
  reader.setInputStream(input);
  const { currentThread } = Services.tm;
  let unsent = "", waiting = false, open = true, last = false;

  // What was written waits in a pipe until the network takes it, and closing
  // the transport throws that away. So once all is `said`, only the streams are
  // closed: the transport follows by itself, or later if nobody reads.
  function close(said = false) {
    if (!open) return;
    open = false;
    for (const stream of [input, output]) stream.closeWithStatus(Cr.NS_BASE_STREAM_CLOSED);
    if (said) setTimeout(() => transport.close(Cr.NS_OK), SLOW_MS);
    else transport.close(Cr.NS_OK);
    ended();
  }
  function flush() {
    try {
      while (unsent) {
        const wrote = output.write(unsent, unsent.length);
        if (!wrote) break;
        unsent = unsent.slice(wrote);
      }
    } catch (error) {
      if (error.result !== Cr.NS_BASE_STREAM_WOULD_BLOCK) return close();
    }
    if (!unsent) return last ? close(true) : undefined;
    if (waiting) return undefined;
    waiting = true;
    return output.asyncWait({ onOutputStreamReady() {
      waiting = false;
      if (open) flush();
    } }, 0, 0, currentThread);
  }
  const listen = () => input.asyncWait({ onInputStreamReady() {
    if (!open) return;
    try {
      const size = input.available();
      if (!size) return close();
      got(reader.readBytes(size));
    } catch {
      return close();
    }
    if (open) listen();
  } }, 0, 0, currentThread);
  listen();

  return {
    close: () => close(),
    send(bytes) {
      if (!open || last) return;
      unsent += bytes;
      if (unsent.length > MAX_UNSENT) close();
      else if (!waiting) flush();
    },
    /** Closes it when all is sent. */
    finish() {
      last = true;
      if (open && !waiting) flush();
    },
  };
}

// One request for each connection, and then it's closed.
function serve(transport, handle, connections) {
  let bytes = "", asked = false, over = false, gone = null, beat = null;
  const slow = setTimeout(() => connection.close(), SLOW_MS);
  const connection = wire(transport, {
    got(more) {
      if (asked) return; // nothing after the one request counts
      bytes += more;
      let request;
      try {
        request = readRequest(bytes);
      } catch {
        asked = true;
        clearTimeout(slow);
        return answer({ status: 400, headers: {}, body: { error: "refused" } });
      }
      if (!request) return undefined;
      asked = true;
      bytes = "";
      clearTimeout(slow);
      return handle(request).then(answer, error => {
        console.error(error);
        connection.close();
      });
    },
    ended() {
      over = true;
      clearTimeout(slow);
      clearInterval(beat);
      connections.delete(connection);
      gone?.();
    },
  });
  connections.add(connection);

  function answer({ status, headers, body, stream }) {
    const text = body === undefined ? "" : JSON.stringify(body);
    const sent = bytesOf(text);
    connection.send([`HTTP/1.1 ${status} ${REASONS[status] ?? ""}`, ...Object.entries({ ...headers, Connection: "close",
      "X-Content-Type-Options": "nosniff", ...(stream ? { "Content-Type": "application/x-ndjson" }
        : { "Content-Type": "application/json", ...(status === 204 ? {} : { "Content-Length": sent.length }) }) })
      .map(([name, value]) => `${name}: ${value}`), "", ""].join("\r\n") + sent);
    if (!stream) return connection.finish();
    // A line for each message, and an empty one now and then.
    connection.send("\n");
    const stop = stream(line => connection.send(bytesOf(line + "\n")), () => connection.finish());
    // It may have gone while this was said.
    if (over) return stop();
    gone = stop;
    beat = setInterval(() => connection.send("\n"), BEAT_MS);
    return undefined;
  }
}

// One phone's way to the agent, as a guest with this window's key.
function guest({ socket, key, scrub }, phone, deliver, over) {
  let bytes = "", joined = false;
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(socket);
  const early = [];
  const link = wire(Cc["@mozilla.org/network/socket-transport-service;1"].getService(Ci.nsISocketTransportService).createUnixDomainTransport(file), {
    got(more) {
      bytes += more;
      const lines = bytes.split("\n");
      bytes = lines.pop();
      if (bytes.length > MAX_LINE) return link.close();
      for (const line of lines) {
        const message = JSON.parse(textOf(line));
        if (!joined) {
          if (message.id !== FIRST || message.error) return link.close();
          joined = true;
          for (const said of early.splice(0)) link.send(said);
          continue;
        }
        deliver(scrub(JSON.stringify(message)));
      }
      return undefined;
    },
    ended: over,
  });
  link.send(bytesOf(JSON.stringify({ jsonrpc: "2.0", id: FIRST, method: "initialize",
    params: { protocolVersion: 1, _meta: { skink: { key } } } }) + "\n"));
  return {
    close: link.close,
    send(line) {
      const said = JSON.parse(line);
      if (said.method !== undefined && !METHODS.has(said.method)) return;
      // Before the agent has it, so that Remove finds it.
      if (said.method === "session/prompt") writers.set(said.params?.sessionId, phone.id);
      const out = bytesOf(JSON.stringify({ ...said, jsonrpc: "2.0" }) + "\n");
      if (joined) link.send(out);
      else if (early.push(out) > 20) link.close();
    },
  };
}

const text = (name, otherwise = "") => Services.prefs.getStringPref(PREFS + name, otherwise);

function savedPhones() {
  try {
    const all = JSON.parse(text("paired", "[]"));
    return Array.isArray(all) ? all.filter(one => ["id", "name", "key"].every(part => typeof one?.[part] === "string")) : [];
  } catch {
    return [];
  }
}

// This computer's own key, made when it's first needed. A phone knows it from the picture.
let mine = null;
const computerKey = () => mine ??= (async () => {
  const curve = { name: "ECDSA", namedCurve: "P-256" };
  let saved = JSON.parse(text("key", "null"));
  if (!saved) {
    const pair = await crypto.subtle.generateKey(curve, true, ["sign", "verify"]);
    saved = await crypto.subtle.exportKey("jwk", pair.privateKey);
    Services.prefs.setStringPref(PREFS + "key", JSON.stringify(saved));
    Services.prefs.savePrefFile(null);
  }
  const { kty, crv, x, y } = saved;
  const open = await crypto.subtle.importKey("jwk", { kty, crv, x, y }, curve, true, ["verify"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", open));
  return { key: base64(raw), sign: await crypto.subtle.importKey("jwk", saved, curve, false, ["sign"]),
    print: base64(new Uint8Array(await crypto.subtle.digest("SHA-256", raw))) };
})();

let share = null; // the agent phones share now: { socket, key, scrub }
let starting = null; // the socket of the agent that's wanted
let print = ""; // the fingerprint of this computer's key
let door = null;
let server = null;
let watch = null;
let shown = null; // the picture of the code on show: { size, path, until }
let address = ""; // what the picture says
const writers = new Map(); // task -> the phone that wrote in it last
const connections = new Set();
const told = new Set();
const tell = () => told.forEach(listener => listener());

function stopListening() {
  server?.close();
  server = null;
  clearInterval(watch);
  watch = null;
  for (const connection of [...connections]) connection.close();
}

// The port is open just while somebody could come in by it.
function settle() {
  if (!share || !door?.needed()) return stopListening();
  if (server) return undefined;
  const socket = Cc["@mozilla.org/network/server-socket;1"].createInstance(Ci.nsIServerSocket);
  socket.init(Services.prefs.getIntPref(PREFS + "port", 47615), /* this computer only */ true, -1);
  socket.asyncListen({
    onSocketAccepted(_socket, transport) {
      if (connections.size >= MAX_CONNECTIONS) transport.close(Cr.NS_ERROR_ABORT);
      else serve(transport, request => door.handle(request).finally(() => {
        // A code that was used, or a phone that has come.
        if (request.path === "/pair" || request.path === "/open") tell();
      }), connections);
    },
    onStopListening() {},
  });
  server = socket;
  watch = setInterval(settle, 5000); // a code runs out, and so does a visit
  return undefined;
}

export const SkinkPhone = {
  get on() {
    return Services.env.get("SKINK_TEST_PHONE") === "1" && !!paths().testRoot && Services.prefs.getBoolPref(PREFS + "enabled", false) && !!text("site") && !!text("address");
  },

  /** For an agent that's about to start: the socket it shares itself on, in a
   * folder that it makes for this user alone, and the key to that. */
  newShare() {
    const random = [...crypto.getRandomValues(new Uint8Array(32))].map(byte => byte.toString(16).padStart(2, "0")).join("");
    return { folder: PathUtils.join(PathUtils.tempDir, "skink-" + random.slice(0, 12)), key: random.slice(12),
      get socket() { return PathUtils.join(this.folder, "agent"); } };
  },

  /** The agent runs. `scrub` takes out what no client of it should see. */
  async started({ socket, key }, scrub) {
    starting = socket;
    const computer = await computerKey();
    if (starting !== socket) return; // stopped meanwhile
    share = { socket, key, scrub };
    print = computer.print;
    door ??= makeDoor({ crypto, origin: text("site"), host: text("address"), computer, login: text("login"), phones: savedPhones(),
      async save(phones) {
        Services.prefs.setStringPref(PREFS + "paired", JSON.stringify(phones));
        Services.prefs.savePrefFile(null); // a phone that was removed stays out after a crash
      },
      enter: (phone, deliver, over) => guest(share, phone, deliver, over) });
    try {
      settle();
    } catch (error) {
      console.error(error); // another program has the port; Settings says so when it's asked for
    }
    tell();
  },

  stopped({ socket, folder }) {
    if (starting === socket) starting = null;
    if (share?.socket === socket) {
      share = null;
      door?.close();
      shown = null;
      stopListening();
      tell();
    }
    IOUtils.remove(folder, { recursive: true, ignoreAbsent: true }).catch(() => {});
  },

  /** For Settings, or null when it's off. */
  state() {
    if (!this.on) return null;
    if (!door?.codeOn()) shown = null; // used, or run out
    return { ready: !!share, phones: door?.phones().map(({ id, name, since, here }) => ({ id, name, since, here })) ?? [], code: shown };
  },

  /** Shows a new code. Its picture holds the address and the code after "#",
   * which a browser never sends to the site. */
  add() {
    if (!this.on || !share) throw new Error("Not now");
    const { code, until } = door.newCode();
    try {
      settle();
    } catch {
      door.noCode();
      throw Object.assign(new Error("Port taken"), { name: "SkinkPortTaken" });
    }
    const { qrcode } = ChromeUtils.importESModule("moz-src:///third_party/js/qrcode/qrcode.mjs", { global: "current" });
    const picture = qrcode(0, "M");
    address = `${text("site")}/phone#${text("address")}/${code}/${print}`;
    picture.addData(address);
    picture.make();
    const size = picture.getModuleCount();
    let path = "";
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (picture.isDark(y, x)) path += `M${x} ${y}h1v1h-1z`;
    shown = { size, path, until };
    return this.state();
  },

  cancel() {
    door?.noCode();
    shown = null;
    settle();
    return this.state();
  },

  /** The phone that wrote in this task last, if it may still. */
  wrote: session => writers.get(session) ?? null,

  /** Also what the phone started ends: `stop` gets the tasks it wrote in. */
  async remove(id, stop) {
    const done = door?.remove(id);
    const theirs = [...writers].filter(([, phone]) => phone === id).map(([session]) => session);
    for (const session of theirs) writers.delete(session);
    stop(theirs);
    settle();
    tell();
    await done;
    return this.state();
  },

  /** What the picture on show says, for checks. */
  address: () => (door?.codeOn() ? address : ""),

  /** Calls `listener` when a phone was added or has come. Returns how to stop that. */
  watch(listener) {
    told.add(listener);
    return () => told.delete(listener);
  },
};
