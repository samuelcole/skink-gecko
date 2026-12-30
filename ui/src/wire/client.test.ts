/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { SkinkWireClient, SkinkWireError, type WireTransport } from "./client.ts";

interface FakeTransport {
  transport: WireTransport;
  sent: Array<{ id: number; action: string; args: unknown[] }>;
  respond(detail: unknown): void;
  respondRaw(text: string): void;
  respondError(id: number, error: string): void;
  listenerCount(): number;
}

function createFakeTransport(): FakeTransport {
  const sent: Array<{ id: number; action: string; args: unknown[] }> = [];
  const responders = new Set<(detail: string) => void>();
  return {
    sent,
    transport: {
      dispatchRequest(detail: string) {
        sent.push(JSON.parse(detail));
      },
      onResponse(handler) {
        responders.add(handler);
        return () => {
          responders.delete(handler);
        };
      },
    },
    respond(detail: unknown) {
      const text = JSON.stringify(detail);
      for (const handler of responders) handler(text);
    },
    respondRaw(text: string) {
      for (const handler of responders) handler(text);
    },
    respondError(id: number, error: string) {
      const text = JSON.stringify({ id, error });
      for (const handler of responders) handler(text);
    },
    listenerCount: () => responders.size,
  };
}

test("only a change of stop gives subsequent messages another choice number", () => {
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  const changes: unknown[] = [];
  client.providers.onModelRenewed((warning, choice) => changes.push([warning, choice]));
  fake.respond({ pane: "modelRenewed", args: [null, 42] });
  fake.respond({ pane: "modelRenewed", args: ["Check this offering"] });
  assert.deepEqual(changes, [[null, 42], ["Check this offering", undefined]]);
});

test("opening the picker omits the stop rather than sending a null selection", async () => {
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  const list = client.providers.answerChoices("Otari");
  const choose = client.providers.answerChoices("Otari", "Quick");
  assert.deepEqual(fake.sent.map(request => request.args), [["Otari"], ["Otari", "Quick"]]);
  for (const { id } of fake.sent) fake.respond({ id, result: { provider: "Otari", options: ["Quick"] } });
  await Promise.all([list, choose]);
});

test("a request resolves with the matching id's result", async () => {
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  const call = client.request("config");
  assert.equal(fake.sent.length, 1);
  assert.equal(fake.sent[0].action, "config");
  fake.respond({ id: fake.sent[0].id, result: { GOOSE_VERSION: "1" } });
  assert.deepEqual(await call, { GOOSE_VERSION: "1" });
});

test("a request rejects with the matching id's error", async () => {
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  const call = client.request("setupError");
  fake.respond({ id: fake.sent[0].id, error: "could not start" });
  await assert.rejects(call, (error: unknown) => {
    assert.ok(error instanceof SkinkWireError);
    assert.equal((error as Error).message, "could not start");
    return true;
  });
});

test("concurrent requests are kept apart by id, answered in any order", async () => {
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  const first = client.request("machine");
  const second = client.request("ollama");
  const third = client.request("focused");
  assert.equal(new Set(fake.sent.map(m => m.id)).size, 3);
  // Answer out of submission order.
  fake.respond({ id: fake.sent[2].id, result: true });
  fake.respond({ id: fake.sent[0].id, result: { arch: "arm64" } });
  fake.respond({ id: fake.sent[1].id, result: ["llama3"] });
  assert.deepEqual(await first, { arch: "arm64" });
  assert.deepEqual(await second, ["llama3"]);
  assert.equal(await third, true);
});

test("an unparsable response is ignored, and a later valid one still resolves", async () => {
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  const call = client.request("hasOtari");
  fake.respondRaw("{not json");
  fake.respondRaw("null");
  fake.respondRaw('"a string, not an object"');
  fake.respondRaw("42");
  fake.respond({ notAnId: true });
  fake.respond({ id: fake.sent[0].id + 999, result: "for a different request" });
  let settled = false;
  call.then(() => { settled = true; });
  await Promise.resolve();
  assert.equal(settled, false, "a malformed or unmatched response must not resolve a pending request");
  fake.respond({ id: fake.sent[0].id, result: true });
  assert.equal(await call, true);
});

test("a pushed pane event reaches every subscriber until it unsubscribes", () => {
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  const seenA: unknown[] = [];
  const seenB: unknown[] = [];
  const offA = client.panes.onEvent(event => seenA.push(event));
  const offB = client.on("pane.event", args => seenB.push(args));
  fake.respond({ pane: "pane.event", args: [{ sessionId: "s1", type: "navigated", url: "https://example.com/" }] });
  assert.deepEqual(seenA, [{ sessionId: "s1", type: "navigated", url: "https://example.com/" }]);
  assert.equal(seenB.length, 1);
  offA();
  fake.respond({ pane: "pane.event", args: [{ sessionId: "s1", type: "loaded" }] });
  assert.equal(seenA.length, 1, "unsubscribed handler must not be called again");
  assert.equal(seenB.length, 2, "the other subscriber is unaffected");
  offB();
});

test("onAny delivers every pushed pane event regardless of name", () => {
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  const seen: Array<[string, unknown]> = [];
  const off = client.onAny((name, args) => seen.push([name, args]));
  fake.respond({ pane: "pane.event", args: [{ sessionId: "s1", type: "closed" }] });
  fake.respond({ pane: "incomingLink", args: "https://example.com/" });
  assert.deepEqual(seen, [
    ["pane.event", [{ sessionId: "s1", type: "closed" }]],
    ["incomingLink", "https://example.com/"],
  ]);
  off();
  fake.respond({ pane: "modelProgress", args: ["50%"] });
  assert.equal(seen.length, 2, "unsubscribed wildcard handler must not be called again");
});

test("set-view delivers the view's name", () => {
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  const seen: string[] = [];
  client.app.onSetView(view => seen.push(view));
  fake.respond({ pane: "set-view", args: ["settings"] });
  assert.deepEqual(seen, ["settings"]);
});

test("incomingLink delivers its bare string argument", () => {
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  const seen: string[] = [];
  client.links.onIncomingLink(url => seen.push(url));
  fake.respond({ pane: "incomingLink", args: "https://example.com/open-with" });
  assert.deepEqual(seen, ["https://example.com/open-with"]);
});

test("pages.call and pages.cancel deliver their session-prefixed tuples", () => {
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  const calls: unknown[] = [];
  client.pages.onCall((session, id, name, args, binding) => calls.push([session, id, name, args, binding]));
  fake.respond({ pane: "pages.call", args: ["s1", "c1", "webpane_open", { url: "https://example.com/" }, "binding-1"] });
  assert.deepEqual(calls, [["s1", "c1", "webpane_open", { url: "https://example.com/" }, "binding-1"]]);

  const cancels: unknown[] = [];
  client.pages.onCancel((session, id) => cancels.push([session, id]));
  fake.respond({ pane: "pages.cancel", args: ["s1", "c1"] });
  assert.deepEqual(cancels, [["s1", "c1"]]);
});

test("relay.gate and relay.withdraw are typed subscriptions", () => {
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  const gates: unknown[] = [];
  client.relay.onGate(gate => gates.push(gate));
  fake.respond({ pane: "relay.gate", args: [{ sessionId: "s1", requestId: "r1" }] });
  assert.deepEqual(gates, [{ sessionId: "s1", requestId: "r1" }]);

  const withdrawn: unknown[] = [];
  client.relay.onGateWithdraw(id => withdrawn.push(id));
  fake.respond({ pane: "relay.withdraw", args: ["r1"] });
  assert.deepEqual(withdrawn, ["r1"]);
});

test("memory.receipt is a typed subscription", () => {
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  const receipts: unknown[] = [];
  client.memory.onReceipt((messageId, records) => receipts.push([messageId, records]));
  fake.respond({ pane: "memory.receipt", args: ["m1", [{ id: "mem1" }]] });
  assert.deepEqual(receipts, [["m1", [{ id: "mem1" }]]]);
});

test("memory save failure is a signal without message contents", () => {
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  const reports: unknown[][] = [];
  const stop = client.memory.onSaveFailed((...args) => reports.push(args));
  fake.respond({ pane: "memorySaveFailed", args: ["not for display"] });
  stop();
  fake.respond({ pane: "memorySaveFailed", args: [] });
  assert.deepEqual(reports, [[]]);
});

test("chat.route and modelProgress are typed subscriptions", () => {
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  const routes: unknown[] = [];
  client.providers.onRouteReverted((session, label) => routes.push([session, label]));
  fake.respond({ pane: "chat.route", args: ["s1", "Local · Nemotron 3.5"] });
  assert.deepEqual(routes, [["s1", "Local · Nemotron 3.5"]]);

  const progress: string[] = [];
  client.providers.onModelProgress(text => progress.push(text));
  fake.respond({ pane: "modelProgress", args: ["Downloading 42%"] });
  assert.deepEqual(progress, ["Downloading 42%"]);
});

test("an agent channel delivers open, message, close and error pushes only to itself", async () => {
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  const channel = client.openAgentChannel();
  const other = client.openAgentChannel();
  assert.notEqual(channel.id, other.id);

  const events: Array<[string, unknown]> = [];
  channel.onMessage((type, text) => events.push([type, text]));
  const otherEvents: Array<[string, unknown]> = [];
  other.onMessage((type, text) => otherEvents.push([type, text]));

  const openCall = channel.open();
  assert.deepEqual(fake.sent.at(-1), { id: fake.sent.at(-1)!.id, action: "open", args: [channel.id] });
  fake.respond({ id: fake.sent.at(-1)!.id, result: undefined });
  await openCall;

  fake.respond({ channel: channel.id, type: "open", text: { slug: "gpt-5", name: "GPT 5" } });
  fake.respond({ channel: other.id, type: "open", text: false });
  assert.deepEqual(events, [["open", { slug: "gpt-5", name: "GPT 5" }]]);
  assert.deepEqual(otherEvents, [["open", false]]);

  const sendCall = channel.send('{"jsonrpc":"2.0","id":1,"method":"session/prompt"}');
  assert.deepEqual(fake.sent.at(-1), {
    id: fake.sent.at(-1)!.id, action: "send", args: [channel.id, '{"jsonrpc":"2.0","id":1,"method":"session/prompt"}'],
  });
  fake.respond({ id: fake.sent.at(-1)!.id, result: undefined });
  await sendCall;

  fake.respond({ channel: channel.id, type: "message", text: '{"jsonrpc":"2.0","id":1,"result":{}}' });
  assert.deepEqual(events.at(-1), ["message", '{"jsonrpc":"2.0","id":1,"result":{}}']);
  assert.equal(otherEvents.length, 1, "a message on one channel must not reach another");

  const closeCall = channel.close();
  fake.respond({ id: fake.sent.at(-1)!.id, result: undefined });
  await closeCall;
  fake.respond({ channel: channel.id, type: "close" });
  assert.equal(events.length, 2, "a push for a closed channel must not be delivered");

  fake.respond({ channel: other.id, type: "error" });
  assert.deepEqual(otherEvents.at(-1), ["error", undefined]);
});

test("an agent channel never delivers twice after it closes or errors, even if the push duplicates", async () => {
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  const channel = client.openAgentChannel();
  const events: Array<[string, unknown]> = [];
  channel.onMessage((type, text) => events.push([type, text]));

  // The agent goes away on its own: Gecko pushes "close" without the
  // caller ever having called close().
  fake.respond({ channel: channel.id, type: "close" });
  assert.deepEqual(events, [["close", undefined]]);
  fake.respond({ channel: channel.id, type: "close" });
  assert.equal(events.length, 1, "a duplicate close push must not be delivered again");

  const other = client.openAgentChannel();
  const otherEvents: Array<[string, unknown]> = [];
  other.onMessage((type, text) => otherEvents.push([type, text]));
  fake.respond({ channel: other.id, type: "error" });
  fake.respond({ channel: other.id, type: "error" });
  assert.equal(otherEvents.length, 1, "a duplicate error push must not be delivered again");
});

test("openAgentChannel allocates ids from the same counter as ordinary requests, never colliding", () => {
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  const ids = new Set<number>();
  ids.add(client.nextId());
  ids.add(client.openAgentChannel().id);
  ids.add(client.nextId());
  ids.add(client.openAgentChannel().id);
  assert.equal(ids.size, 4);
});

test("dispose stops delivering further responses", async () => {
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  const seen: unknown[] = [];
  client.panes.onEvent(event => seen.push(event));
  client.dispose();
  assert.equal(fake.listenerCount(), 0);
  fake.respond({ pane: "pane.event", args: [{ sessionId: "s1", type: "closed" }] });
  assert.equal(seen.length, 0);
});

test("panes.open and panes.go keep goose's guestId in its wire position, ahead of the url", () => {
  // goose calls `window.electron.webPane.open(sessionId, guestId, url, options?)`
  // and `window.electron.webPane.go(sessionId, guestId, url)`: a fixed
  // parameter list here must keep that order so the url (and options) land
  // in the "extra"/"name" wire slots Gecko's handler reads, not the
  // unused-but-still-present "value" slot guestId occupies.
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  void client.panes.open("s1", 7, "https://example.com/", { restoring: true });
  void client.panes.go("s1", 8, "https://example.org/");
  assert.deepEqual(fake.sent[0]?.args, ["s1", 7, "https://example.com/", { restoring: true }]);
  assert.deepEqual(fake.sent[1]?.args, ["s1", 8, "https://example.org/"]);
});

test("relay.open forwards goose's tools argument instead of dropping it", () => {
  // scripts/renderer/gecko.patch always calls
  // `window.electron.siteRelay.open(sessionId, url, tools ?? undefined)`.
  // SkinkUIParent's "relay.open" case requires `!extra`: a real tools list
  // must still reach it and be refused (fail closed), not be silently
  // dropped before the wire so the open always "succeeds".
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  void client.relay.open("s1", "https://example.com/", undefined);
  void client.relay.open("s1", "https://example.com/", ["tool-a"]);
  // The fake transport round-trips through JSON, as the real one does:
  // an omitted/undefined array element becomes `null`, which is just as
  // falsy as `undefined` for Gecko's `!extra` check.
  assert.deepEqual(fake.sent[0]?.args, ["s1", "https://example.com/", null]);
  assert.deepEqual(fake.sent[1]?.args, ["s1", "https://example.com/", ["tool-a"]]);
});

test("panes.read and panes.snapshot forward goose's read-limit argument", () => {
  // Gecko's "pane.read"/"pane.snapshot" cases ignore it today, but goose
  // always calls `webPane.read(sessionId, MAX_PAGE_READ_CHARS)` and
  // `webPane.snapshot(sessionId, MAX_PAGE_READ_CHARS)`: keep sending it,
  // for parity with the original passthrough and in case Gecko starts
  // reading it.
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  void client.panes.read("s1", 20000);
  void client.panes.snapshot("s1", 20000);
  assert.deepEqual(fake.sent[0]?.args, ["s1", 20000]);
  assert.deepEqual(fake.sent[1]?.args, ["s1", 20000]);
});

test("a rejected agent-channel open tears the channel down, like the old sockets.delete", async () => {
  // The original bridge.js removed a socket from its lookup map as soon as
  // it saw "close"/"error" come back, from any source — including its own
  // failed open/send, which bridge.js turns into a synthetic "error" by
  // catching the rejection. If the client's channel entry survives a
  // locally-rejected open, a push that arrives late for the same (stale)
  // channel id can still be delivered.
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  const channel = client.openAgentChannel();
  const seen: Array<[string, unknown]> = [];
  channel.onMessage((type, text) => seen.push([type, text]));
  const opened = channel.open();
  fake.respondError(fake.sent[0]!.id, "could not start");
  await assert.rejects(opened);
  // A push that still names this channel must not reach a listener that
  // thinks the channel is live after its open failed.
  fake.respond({ channel: channel.id, type: "open", text: { slug: "late", name: "Late" } });
  assert.deepEqual(seen, [], "a push for a channel whose open failed must not be delivered");
});

test("a rejected agent-channel send also tears the channel down", async () => {
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  const channel = client.openAgentChannel();
  const seen: Array<[string, unknown]> = [];
  channel.onMessage((type, text) => seen.push([type, text]));
  const sending = channel.send("hello");
  fake.respondError(fake.sent[0]!.id, "socket gone");
  await assert.rejects(sending);
  fake.respond({ channel: channel.id, type: "message", text: "late" });
  assert.deepEqual(seen, [], "a push for a channel whose send failed must not be delivered");
});

test("a throwing named listener does not stop a pushed event from reaching the others", () => {
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  const seen: unknown[] = [];
  client.panes.onEvent(() => {
    throw new Error("boom");
  });
  client.panes.onEvent(event => seen.push(event));
  assert.doesNotThrow(() => {
    fake.respond({ pane: "pane.event", args: [{ sessionId: "s1", type: "closed" }] });
  });
  assert.equal(seen.length, 1);
});

test("a throwing wildcard listener does not stop a pushed event from reaching the others", () => {
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  const seen: unknown[] = [];
  client.onAny(() => {
    throw new Error("boom");
  });
  client.onAny((name, args) => seen.push([name, args]));
  client.panes.onEvent(event => seen.push(event));
  assert.doesNotThrow(() => {
    fake.respond({ pane: "pane.event", args: [{ sessionId: "s1", type: "closed" }] });
  });
  assert.equal(seen.length, 2);
});

test("a listener added while an event is being emitted is not visited for that emit", () => {
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  const seen: unknown[] = [];
  client.panes.onEvent(() => {
    client.panes.onEvent(event => seen.push(["late", event]));
  });
  fake.respond({ pane: "pane.event", args: [{ sessionId: "s1", type: "closed" }] });
  assert.equal(seen.length, 0, "a listener added mid-dispatch must wait for the next push");
  fake.respond({ pane: "pane.event", args: [{ sessionId: "s1", type: "closed" }] });
  assert.equal(seen.length, 1);
});

test("a listener that unsubscribes another mid-dispatch skips it, like a real EventTarget", () => {
  const fake = createFakeTransport();
  const client = new SkinkWireClient(fake.transport);
  const seen: string[] = [];
  let stopLate: () => void;
  client.panes.onEvent(() => stopLate());
  stopLate = client.panes.onEvent(() => seen.push("late"));
  client.panes.onEvent(() => seen.push("after"));
  fake.respond({ pane: "pane.event", args: [{ sessionId: "s1", type: "closed" }] });
  assert.deepEqual(seen, ["after"], "a listener removed mid-dispatch, before its own turn, must not run");
});

test("a choice says yes only when there's a yes", () => {
  const { transport, sent } = createFakeTransport();
  const client = new SkinkWireClient(transport);
  void client.providers.chooseProvider("local", undefined, 3);
  void client.providers.chooseProvider("otari", "https://otari.example", 4, true);
  // JSON would send a missing yes as null, which the window refuses.
  assert.deepEqual(sent.map(request => request.args), [["local", null, 3], ["otari", "https://otari.example", 4, true]]);
});
