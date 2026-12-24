/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// boot()'s own tests, over a fake InProcessHost exactly like
// ui/src/wire/inProcessTransport.test.ts's — the real SkinkWireClient and
// AcpClient, run against a fake that models SkinkUIHost's "open"/
// "send"/"close"/"nextLink" actions and its channel/link pushes, with
// nothing DOM- or chrome-dependent on either side.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createInProcessTransport, type InProcessHost } from "../src/wire/inProcessTransport.ts";
import { SkinkWireClient } from "../src/wire/client.ts";
import { boot, type ConnectionPhase } from "./boot.ts";

interface Pending {
  resolve(): void;
  reject(error: Error): void;
}

function createFakeHost() {
  const calls: Array<{ action: string; args: unknown[] }> = [];
  const sent: Array<{ id: number; text: string }> = [];
  const openPending: Array<{ id: number } & Pending> = [];
  let nextLinkCount = 0;
  let deliver: ((message: unknown) => void) | null = null;

  const host: InProcessHost = {
    request(action, args) {
      calls.push({ action, args });
      switch (action) {
        case "open": {
          const id = args[0] as number;
          return new Promise<void>((resolve, reject) => {
            openPending.push({ id, resolve, reject });
          });
        }
        case "send": {
          const [id, text] = args as [number, string];
          sent.push({ id, text });
          return Promise.resolve();
        }
        case "close":
          return Promise.resolve();
        case "nextLink":
          nextLinkCount++;
          return Promise.resolve();
        default:
          return Promise.reject(new Error(`fake host: unexpected action "${action}"`));
      }
    },
    subscribe(next) {
      deliver = next;
      return () => {
        if (deliver === next) deliver = null;
      };
    },
  };

  return {
    host,
    calls,
    sent,
    get nextLinkCount() {
      return nextLinkCount;
    },
    channelId(): number {
      return calls.find(c => c.action === "open")!.args[0] as number;
    },
    resolveOpen(id: number) {
      const i = openPending.findIndex(p => p.id === id);
      openPending.splice(i, 1)[0]!.resolve();
    },
    rejectOpen(id: number, error: Error) {
      const i = openPending.findIndex(p => p.id === id);
      openPending.splice(i, 1)[0]!.reject(error);
    },
    pushChannel(id: number, type: "open" | "message" | "close" | "error", text?: unknown) {
      deliver?.({ channel: id, type, text });
    },
    /** A line as the agent itself would send it, wrapped in this channel's own push. */
    pushLine(id: number, line: unknown) {
      deliver?.({ channel: id, type: "message", text: JSON.stringify(line) });
    },
    pushIncomingLink(url: string) {
      deliver?.({ pane: "incomingLink", args: url });
    },
    pushSignInNeeded(place: string, server: string | null) {
      deliver?.({ pane: "signInNeeded", args: [place, server] });
    },
    pushAlreadyOpen() {
      deliver?.({ pane: "alreadyOpen", args: [] });
    },
  };
}

/** The request this client sent for `method`, by reading it back off the
 * fake's own `sent` log — never hardcoding AcpClient's own id counter. */
function findSent(fake: ReturnType<typeof createFakeHost>, method: string): { id: number } {
  const id = fake.channelId();
  const entry = fake.sent.find(s => s.id === id && (JSON.parse(s.text) as { method?: string }).method === method);
  if (!entry) throw new Error(`no sent request for ${method}`);
  return JSON.parse(entry.text) as { id: number };
}

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));

test("a link opens while the agent is still starting", async () => {
  const fake = createFakeHost();
  const links: string[] = [];
  const phases: ConnectionPhase[] = [];
  const handle = boot(new SkinkWireClient(createInProcessTransport(fake.host)), {
    onPhase: phase => phases.push(phase),
    onReady: () => {},
    onPermissionRequest: () => {},
    onModelState: () => {},
    onIncomingLink: url => links.push(url),
  });
  await tick();
  assert.equal(fake.nextLinkCount, 1, "links must not wait for the agent");
  fake.pushIncomingLink("https://example.com/");
  await tick();
  assert.deepEqual(links, ["https://example.com/"]);
  assert.deepEqual(phases, ["connecting"]);
  handle.dispose();
});

test("success: connecting, then initialize over the channel, then ready with a client and no chat, and one initial link arm", async () => {
  const fake = createFakeHost();
  const wire = new SkinkWireClient(createInProcessTransport(fake.host));
  const phases: Array<[ConnectionPhase, string | undefined]> = [];
  const clients: unknown[] = [];
  boot(wire, {
    onPhase: (phase, message) => phases.push([phase, message]),
    onReady: client => clients.push(client),
    onPermissionRequest: () => {},
    onModelState: () => {},
    onIncomingLink: () => {},
  });
  assert.deepEqual(phases, [["connecting", undefined]]);

  await tick();
  const id = fake.channelId();
  fake.resolveOpen(id);
  await tick();
  fake.pushChannel(id, "open", { slug: "gpt-5", name: "GPT 5" });
  await tick();

  const init = findSent(fake, "initialize");
  fake.pushLine(id, { jsonrpc: "2.0", id: init.id, result: { protocolVersion: 1 } });
  await tick();

  assert.deepEqual(phases, [
    ["connecting", undefined],
    ["ready", undefined],
  ]);
  assert.equal(clients.length, 1);
  assert.ok(!fake.sent.some(s => s.text.includes("session/new")), "opening Skink starts no chat");
  assert.equal(fake.nextLinkCount, 1, "the first link is requested exactly once");
});

test("open refused with a message: that message reaches the phase, and links still arm", async () => {
  const fake = createFakeHost();
  const wire = new SkinkWireClient(createInProcessTransport(fake.host));
  const phases: Array<[ConnectionPhase, string | undefined]> = [];
  boot(wire, {
    onPhase: (phase, message) => phases.push([phase, message]),
    onReady: () => assert.fail("must not reach a session"),
    onPermissionRequest: () => {},
    onModelState: () => {},
    onIncomingLink: () => {},
  });
  await tick();
  fake.rejectOpen(fake.channelId(), new Error("Skink needs your OK to use Otari."));
  await tick();
  await tick();

  assert.deepEqual(phases, [
    ["connecting", undefined],
    ["unavailable", "Skink needs your OK to use Otari."],
  ]);
  assert.equal(fake.nextLinkCount, 1, "an unavailable agent must still arm the first link request");
});

test("open refused over a sign-in: where to sign in again comes with the message", async () => {
  const fake = createFakeHost();
  const wire = new SkinkWireClient(createInProcessTransport(fake.host));
  const phases: unknown[][] = [];
  boot(wire, {
    onPhase: (...phase) => phases.push(phase),
    onReady: () => assert.fail("must not reach a session"),
    onPermissionRequest: () => {},
    onModelState: () => {},
    onIncomingLink: () => {},
  });
  await tick();
  fake.pushSignInNeeded("otari", "https://otari.example");
  fake.rejectOpen(fake.channelId(), new Error("Skink couldn’t sign in to Otari."));
  await tick();
  await tick();

  assert.deepEqual(phases, [
    ["connecting"],
    ["unavailable", "Skink couldn’t sign in to Otari.", { place: "otari", server: "https://otari.example" }],
  ]);
});

test("open refused as another copy of Skink is open: that trying again helps comes with the message", async () => {
  const fake = createFakeHost();
  const wire = new SkinkWireClient(createInProcessTransport(fake.host));
  const phases: unknown[][] = [];
  boot(wire, {
    onPhase: (...phase) => phases.push(phase),
    onReady: () => assert.fail("must not reach a session"),
    onPermissionRequest: () => {},
    onModelState: () => {},
    onIncomingLink: () => {},
  });
  await tick();
  fake.pushAlreadyOpen();
  fake.rejectOpen(fake.channelId(), new Error("Skink is already open."));
  await tick();
  await tick();

  assert.deepEqual(phases, [["connecting"], ["unavailable", "Skink is already open.", "tryAgain"]]);
});

test("open refused with no message (a generic local failure): no message reaches the phase either", async () => {
  const fake = createFakeHost();
  const wire = new SkinkWireClient(createInProcessTransport(fake.host));
  const phases: Array<[ConnectionPhase, string | undefined]> = [];
  boot(wire, {
    onPhase: (phase, message) => phases.push([phase, message]),
    onReady: () => assert.fail("must not reach a session"),
    onPermissionRequest: () => {},
    onModelState: () => {},
    onIncomingLink: () => {},
  });
  await tick();
  // SkinkUIHost throws an empty message for this one case: nothing of its
  // own to say, so shell.tsx's own CANT_START wording is what's shown.
  fake.rejectOpen(fake.channelId(), new Error(""));
  await tick();
  await tick();

  assert.deepEqual(phases, [
    ["connecting", undefined],
    ["unavailable", undefined],
  ]);
});

test("close while connecting (before the open push) settles on unavailable, with no message", async () => {
  const fake = createFakeHost();
  const wire = new SkinkWireClient(createInProcessTransport(fake.host));
  const phases: Array<[ConnectionPhase, string | undefined]> = [];
  boot(wire, {
    onPhase: (phase, message) => phases.push([phase, message]),
    onReady: () => assert.fail("must not reach a session"),
    onPermissionRequest: () => {},
    onModelState: () => {},
    onIncomingLink: () => {},
  });
  await tick();
  // open() itself is left pending; a close push arrives on its own, exactly
  // as channelTransport.test.ts's own "opened rejects when a close or an
  // error push arrives before the open push" models it. This is the
  // transport's own synthetic message, never the host's, so it carries none.
  fake.pushChannel(fake.channelId(), "close");
  await tick();
  await tick();

  assert.deepEqual(phases, [
    ["connecting", undefined],
    ["unavailable", undefined],
  ]);
});

async function bootToReady(fake: ReturnType<typeof createFakeHost>, wire: SkinkWireClient) {
  const phases: Array<[ConnectionPhase, string | undefined]> = [];
  const handle = boot(wire, {
    onPhase: (phase, message) => phases.push([phase, message]),
    onReady: () => {},
    onPermissionRequest: () => {},
    onModelState: () => {},
    onIncomingLink: () => {},
  });
  await tick();
  const id = fake.channelId();
  fake.resolveOpen(id);
  fake.pushChannel(id, "open", { slug: "gpt-5" });
  await tick();
  fake.pushLine(id, { jsonrpc: "2.0", id: findSent(fake, "initialize").id, result: {} });
  await tick();
  return { handle, phases, id };
}

test("close after ready settles on closed, with no message", async () => {
  const fake = createFakeHost();
  const wire = new SkinkWireClient(createInProcessTransport(fake.host));
  const { phases, id } = await bootToReady(fake, wire);
  assert.deepEqual(phases.at(-1), ["ready", undefined]);

  fake.pushChannel(id, "close");
  await tick();
  assert.deepEqual(phases.at(-1), ["closed", undefined]);
});

test("a failure after the channel opens (initialize rejects) closes the transport too, and settles on unavailable with no message", async () => {
  const fake = createFakeHost();
  const wire = new SkinkWireClient(createInProcessTransport(fake.host));
  const phases: Array<[ConnectionPhase, string | undefined]> = [];
  boot(wire, {
    onPhase: (phase, message) => phases.push([phase, message]),
    onReady: () => assert.fail("must not reach a session"),
    onPermissionRequest: () => {},
    onModelState: () => {},
    onIncomingLink: () => {},
  });
  await tick();
  const id = fake.channelId();
  fake.resolveOpen(id);
  fake.pushChannel(id, "open", { slug: "gpt-5" });
  await tick();
  const init = findSent(fake, "initialize");
  fake.pushLine(id, { jsonrpc: "2.0", id: init.id, error: { code: -32000, message: "the agent crashed on initialize" } });
  await tick();
  await tick();

  // An ACP-level error, never SkinkWireError (it never goes through
  // SkinkWireClient.request() at all): shell.tsx's own CANT_START is what
  // shows, not the agent's own words about its own crash.
  assert.deepEqual(phases.at(-1), ["unavailable", undefined]);
  assert.ok(fake.calls.some(c => c.action === "close" && c.args[0] === id), "a failure after open must still close the channel");
});

test("link re-arming: ready, then each incoming link is reported and re-arms the next request", async () => {
  const fake = createFakeHost();
  const wire = new SkinkWireClient(createInProcessTransport(fake.host));
  const links: string[] = [];
  const handle = boot(wire, {
    onPhase: () => {},
    onReady: () => {},
    onPermissionRequest: () => {},
    onModelState: () => {},
    onIncomingLink: url => links.push(url),
  });
  await tick();
  const id = fake.channelId();
  fake.resolveOpen(id);
  fake.pushChannel(id, "open", { slug: "gpt-5" });
  await tick();
  fake.pushLine(id, { jsonrpc: "2.0", id: findSent(fake, "initialize").id, result: {} });
  await tick();
  assert.equal(fake.nextLinkCount, 1);

  fake.pushIncomingLink("https://example.com/one");
  await tick();
  assert.deepEqual(links, ["https://example.com/one"]);
  assert.equal(fake.nextLinkCount, 2, "an incoming link must re-arm the next request");

  fake.pushIncomingLink("https://example.com/two");
  await tick();
  assert.deepEqual(links, ["https://example.com/one", "https://example.com/two"]);
  assert.equal(fake.nextLinkCount, 3);
  handle.dispose();
});

test("link re-arming also works while the agent is unavailable: an incoming link still surfaces and re-arms", async () => {
  const fake = createFakeHost();
  const wire = new SkinkWireClient(createInProcessTransport(fake.host));
  const links: string[] = [];
  boot(wire, {
    onPhase: () => {},
    onReady: () => assert.fail("must not reach a session"),
    onPermissionRequest: () => {},
    onModelState: () => {},
    onIncomingLink: url => links.push(url),
  });
  await tick();
  fake.rejectOpen(fake.channelId(), new Error("no local model is set"));
  await tick();
  await tick();
  assert.equal(fake.nextLinkCount, 1, "unavailable must still arm the first request");

  fake.pushIncomingLink("https://example.com/opened-while-unavailable");
  await tick();
  assert.deepEqual(links, ["https://example.com/opened-while-unavailable"]);
  assert.equal(fake.nextLinkCount, 2, "a link opened while unavailable must still be shown, not lost");
});

test("onReady carries the model state initialize's own result named, and a later push reaches onModelState in order", async () => {
  const fake = createFakeHost();
  const wire = new SkinkWireClient(createInProcessTransport(fake.host));
  const models: unknown[] = [];
  let readyModel: unknown;
  boot(wire, {
    onPhase: () => {},
    onReady: (_client, model) => {
      readyModel = model;
    },
    onModelState: state => models.push(state),
    onPermissionRequest: () => {},
    onIncomingLink: () => {},
  });
  await tick();
  const id = fake.channelId();
  fake.resolveOpen(id);
  fake.pushChannel(id, "open", { slug: "gpt-5" });
  await tick();
  const init = findSent(fake, "initialize");
  fake.pushLine(id, {
    jsonrpc: "2.0",
    id: init.id,
    result: { protocolVersion: 1, _meta: { skink: { model: { state: "loading" } } } },
  });
  await tick();
  assert.deepEqual(readyModel, { state: "loading" }, "onReady must carry initialize's own model state");
  assert.deepEqual(models, [], "no push yet");

  fake.pushLine(id, { jsonrpc: "2.0", method: "_skink/model", params: { state: "ready" } });
  await tick();
  assert.deepEqual(models, [{ state: "ready" }]);

  fake.pushLine(id, { jsonrpc: "2.0", method: "_skink/model", params: { state: "failed", reason: "load_failed" } });
  await tick();
  assert.deepEqual(models, [{ state: "ready" }, { state: "failed", reason: "load_failed" }], "pushes apply in arrival order");
});

test("a model state push delivered in the same synchronous burst as initialize's own reply is never dropped", async () => {
  const fake = createFakeHost();
  const wire = new SkinkWireClient(createInProcessTransport(fake.host));
  const models: unknown[] = [];
  let readyModel: unknown;
  boot(wire, {
    onPhase: () => {},
    onReady: (_client, model) => {
      readyModel = model;
    },
    onModelState: state => models.push(state),
    onPermissionRequest: () => {},
    onIncomingLink: () => {},
  });
  await tick();
  const id = fake.channelId();
  fake.resolveOpen(id);
  fake.pushChannel(id, "open", { slug: "gpt-5" });
  await tick();
  const init = findSent(fake, "initialize");
  // Both lines delivered synchronously, back to back, with no await in
  // between: exactly a fast-failing load's own race, where the agent
  // answers initialize and pushes _skink/model in the same read. Nothing
  // here has resumed the pending `client.initialize()` promise yet, since
  // that always needs a microtask turn even once its own line is in.
  fake.pushLine(id, {
    jsonrpc: "2.0",
    id: init.id,
    result: { protocolVersion: 1, _meta: { skink: { model: { state: "loading" } } } },
  });
  fake.pushLine(id, { jsonrpc: "2.0", method: "_skink/model", params: { state: "failed", reason: "model_missing" } });
  await tick();

  assert.deepEqual(readyModel, { state: "failed", reason: "model_missing" },
    "onReady must carry the push's own state, not the stale one initialize's result named");
  assert.deepEqual(models, [], "the push onReady already carried must not also be replayed through onModelState");
});

test("an agent that carries no model state at all in initialize's result reads as ready", async () => {
  const fake = createFakeHost();
  const wire = new SkinkWireClient(createInProcessTransport(fake.host));
  let readyModel: unknown;
  boot(wire, {
    onPhase: () => {},
    onReady: (_client, model) => {
      readyModel = model;
    },
    onModelState: () => {},
    onPermissionRequest: () => {},
    onIncomingLink: () => {},
  });
  await tick();
  const id = fake.channelId();
  fake.resolveOpen(id);
  fake.pushChannel(id, "open", { slug: "gpt-5" });
  await tick();
  fake.pushLine(id, { jsonrpc: "2.0", id: findSent(fake, "initialize").id, result: {} });
  await tick();
  assert.deepEqual(readyModel, { state: "ready" });
});

test("dispose before the sequence settles stops it from reaching ready, and is idempotent", async () => {
  const fake = createFakeHost();
  const wire = new SkinkWireClient(createInProcessTransport(fake.host));
  const phases: ConnectionPhase[] = [];
  const handle = boot(wire, {
    onPhase: phase => phases.push(phase),
    onReady: () => assert.fail("a disposed boot must never reach a session"),
    onPermissionRequest: () => {},
    onModelState: () => {},
    onIncomingLink: () => {},
  });
  await tick();
  const id = fake.channelId();
  handle.dispose();
  handle.dispose();
  fake.resolveOpen(id);
  fake.pushChannel(id, "open", { slug: "gpt-5" });
  await tick();
  await tick();
  assert.deepEqual(phases, ["connecting"], "a disposed boot must not report any later phase");
});
