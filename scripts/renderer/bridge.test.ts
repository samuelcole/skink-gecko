/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Loads the real bridge.js (over the real ui/src/wire/client.ts) under a
// fake document/window, so goose's exact `window.electron` call sites can
// be pinned without a built renderer. Stubs goose's own two source
// imports (test-loader.mjs) and provides just enough of a browser to let
// bridge.js's top-level code run: `document`/`window` as fresh
// `EventTarget`s per test (so createDomTransport's dispatch/listen works
// unchanged), `navigator`, `location` and `localStorage`.
//
//   node --experimental-strip-types --test scripts/renderer/bridge.test.ts

import { register } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";

register("./test-loader.mjs", import.meta.url);

interface Sent {
  id: number;
  action: string;
  args: unknown[];
}

interface Rig {
  electron: Record<string, any>;
  sent: Sent[];
  respond(id: number, result: unknown): void;
  respondError(id: number, error: string): void;
  push(pane: string, args: unknown): void;
  pushChannel(channel: number, type: string, text?: unknown): void;
}

let nextCase = 0;

/** Set up a fresh fake browser, import bridge.js into it (a new module
 * instance each time, via a cache-busting query string, since bridge.js
 * is a singleton over module-scoped state otherwise), and answer its two
 * startup requests (`config`, `permissions.load`) right away so its
 * top-level awaits resolve. */
async function loadBridge(): Promise<Rig> {
  class Target extends EventTarget {}
  const doc = new Target() as unknown as Target & { documentElement: { dataset: Record<string, string> } };
  doc.documentElement = { dataset: {} };
  const win = new Target();
  const define = (name: string, value: unknown) =>
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  define("document", doc);
  define("window", win);
  // Node has its own read-only `navigator`/`location`-shaped globals since
  // v21: replace them outright rather than assign into them.
  define("navigator", { platform: "MacIntel", userAgent: "Test/1.0" });
  define("location", { reload() {} });
  define("localStorage", { getItem: () => null, setItem() {} });

  const sent: Sent[] = [];
  const autoResponses = new Map<string, unknown>([
    ["config", { GOOSE_VERSION: "0.0.0", GOOSE_WORKING_DIR: "/", isNemotron: false, localMemory: false, liveTools: [] }],
    ["permissions.load", null],
  ]);
  doc.addEventListener("SkinkRequest", (event: any) => {
    const { id, action, args } = JSON.parse(event.detail);
    sent.push({ id, action, args });
    if (!autoResponses.has(action)) return;
    const result = autoResponses.get(action);
    queueMicrotask(() => {
      win.dispatchEvent(new CustomEvent("SkinkResponse", { detail: JSON.stringify({ id, result }) }));
    });
  });
  function respond(id: number, result: unknown) {
    win.dispatchEvent(new CustomEvent("SkinkResponse", { detail: JSON.stringify({ id, result }) }));
  }
  function respondError(id: number, error: string) {
    win.dispatchEvent(new CustomEvent("SkinkResponse", { detail: JSON.stringify({ id, error }) }));
  }
  function push(pane: string, args: unknown) {
    win.dispatchEvent(new CustomEvent("SkinkResponse", { detail: JSON.stringify({ pane, args }) }));
  }
  function pushChannel(channel: number, type: string, text?: unknown) {
    win.dispatchEvent(new CustomEvent("SkinkResponse", { detail: JSON.stringify({ channel, type, text }) }));
  }

  await import("./bridge.js?case=" + nextCase++);
  return { electron: (win as any).electron, sent, respond, respondError, push, pushChannel };
}

test("window.electron.emit reaches a subscriber registered through a typed group (A1: one shared bus)", async () => {
  // Before the fix, `pages.onCall` subscribed directly to the client's own
  // internal event bus, while `window.electron.on`/`emit` used a separate
  // one fed only by Gecko pushes: a local `emit` never reached it.
  const rig = await loadBridge();
  const calls: unknown[] = [];
  rig.electron.pages.onCall((session: string, id: string, name: string, args: unknown) => {
    calls.push([session, id, name, args]);
    return { text: "ok" };
  });
  rig.electron.emit("pages.call", ["s1", "call-1", "webpane_read", {}]);
  await Promise.resolve();
  assert.deepEqual(calls, [["s1", "call-1", "webpane_read", {}]]);
});

test("a real pages.call push and a plain window.electron.on both reach the same subscribers", async () => {
  const rig = await loadBridge();
  const seenByOn: unknown[] = [];
  const seenByGroup: unknown[] = [];
  rig.electron.on("pages.call", (args: unknown) => seenByOn.push(args));
  rig.electron.pages.onCall((session: string, id: string, name: string, args: unknown) => {
    seenByGroup.push([session, id, name, args]);
    return { text: "ok" };
  });
  rig.push("pages.call", ["s1", "call-1", "webpane_read", {}]);
  await Promise.resolve();
  assert.equal(seenByOn.length, 1);
  assert.equal(seenByGroup.length, 1);
});

test("siteRelay.open forwards goose's tools argument onto the wire (R1)", async () => {
  const rig = await loadBridge();
  void rig.electron.siteRelay.open("s1", "https://example.com/", ["a-tool"]);
  const sent = rig.sent.at(-1)!;
  assert.equal(sent.action, "relay.open");
  assert.deepEqual(sent.args, ["s1", "https://example.com/", ["a-tool"]]);
});

test("webPane.open keeps goose's guestId ahead of the url on the wire", async () => {
  const rig = await loadBridge();
  void rig.electron.webPane.open("s1", 7, "https://example.com/", { by: "app" });
  const sent = rig.sent.at(-1)!;
  assert.equal(sent.action, "pane.open");
  assert.deepEqual(sent.args, ["s1", 7, "https://example.com/", { by: "app" }]);
});

test("AgentSocket dispatches an error event and sets readyState when open rejects", async () => {
  const rig = await loadBridge();
  const socket = new rig.electron.AgentSocket();
  const openRequest = rig.sent.find(s => s.action === "open" && s.args[0] === socket.channel)!;
  const events: string[] = [];
  socket.addEventListener("error", () => events.push("error"));
  rig.respondError(openRequest.id, "could not start skink-agent");
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(events, ["error"]);
  assert.equal(socket.readyState, 3);
});

test("AgentSocket does not revive after a late open push once its own open rejected", async () => {
  const rig = await loadBridge();
  const socket = new rig.electron.AgentSocket();
  const openRequest = rig.sent.find(s => s.action === "open" && s.args[0] === socket.channel)!;
  rig.respondError(openRequest.id, "could not start skink-agent");
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(socket.readyState, 3);
  // A push that still names this channel (e.g. a race with Gecko) must not
  // flip it back to "open": the client already tore the channel down.
  rig.pushChannel(socket.channel, "open", { slug: "late", name: "Late" });
  await Promise.resolve();
  assert.equal(socket.readyState, 3);
});
