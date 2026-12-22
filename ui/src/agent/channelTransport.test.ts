/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { AcpClient, AcpError } from "./connection.ts";
import { createChannelTransport, type AgentChannel } from "./channelTransport.ts";

type PushType = "open" | "message" | "close" | "error";

interface FakeChannel {
  channel: AgentChannel;
  calls: string[];
  sent: string[];
  sendFailure: Error | null;
  closeFailure: Error | null;
  push(type: PushType, text?: unknown): void;
  settleOpen(error?: Error): void;
}

function createFakeChannel(): FakeChannel {
  const calls: string[] = [];
  const sent: string[] = [];
  let handler: ((type: PushType, text: unknown) => void) | null = null;
  let settle!: { resolve(): void; reject(error: Error): void };
  const opening = new Promise<void>((resolve, reject) => {
    settle = { resolve, reject };
  });
  const fake: FakeChannel = {
    calls,
    sent,
    sendFailure: null,
    closeFailure: null,
    channel: {
      id: 1,
      open() {
        calls.push("open");
        return opening;
      },
      send(text: string) {
        calls.push("send");
        sent.push(text);
        return fake.sendFailure ? Promise.reject(fake.sendFailure) : Promise.resolve();
      },
      close() {
        calls.push("close");
        return fake.closeFailure ? Promise.reject(fake.closeFailure) : Promise.resolve();
      },
      onMessage(next) {
        calls.push("onMessage");
        handler = next;
        return () => {
          if (handler === next) handler = null;
        };
      },
    },
    push(type, text) {
      handler?.(type, text);
    },
    settleOpen(error) {
      if (error) settle.reject(error);
      else settle.resolve();
    },
  };
  return fake;
}

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));

/** Run `body` with console.error captured, since a handler's own error
 * is reported there when `reportError` isn't defined (under Node). */
function captureConsoleError(body: () => void): unknown[] {
  const errors: unknown[] = [];
  const original = console.error;
  console.error = (error: unknown) => {
    errors.push(error);
  };
  try {
    body();
  } finally {
    console.error = original;
  }
  return errors;
}

test("creating the transport registers onMessage once, then calls open", () => {
  const fake = createFakeChannel();
  createChannelTransport(fake.channel);
  assert.deepEqual(fake.calls, ["onMessage", "open"]);
});

test("each message push delivers its text, once, to every onLine handler", () => {
  const fake = createFakeChannel();
  const transport = createChannelTransport(fake.channel);
  const first: string[] = [];
  const second: string[] = [];
  transport.onLine(line => first.push(line));
  const unsubscribe = transport.onLine(line => second.push(line));

  fake.push("message", '{"jsonrpc":"2.0","id":1,"result":{}}');
  assert.deepEqual(first, ['{"jsonrpc":"2.0","id":1,"result":{}}']);
  assert.deepEqual(second, ['{"jsonrpc":"2.0","id":1,"result":{}}']);

  unsubscribe();
  fake.push("message", "next");
  assert.deepEqual(first, ['{"jsonrpc":"2.0","id":1,"result":{}}', "next"]);
  assert.deepEqual(second, ['{"jsonrpc":"2.0","id":1,"result":{}}']);
});

test("a message push whose text is not a string is ignored", () => {
  const fake = createFakeChannel();
  const transport = createChannelTransport(fake.channel);
  const lines: string[] = [];
  transport.onLine(line => lines.push(line));

  fake.push("message");
  fake.push("message", undefined);
  fake.push("message", 42);
  fake.push("message", { jsonrpc: "2.0" });
  assert.deepEqual(lines, []);
});

test("close notifies onClose exactly once, even if an error push follows", () => {
  const fake = createFakeChannel();
  const transport = createChannelTransport(fake.channel);
  let closes = 0;
  transport.onClose(() => closes++);

  fake.push("close");
  fake.push("error");
  fake.push("close");
  assert.equal(closes, 1);
});

test("error notifies onClose exactly once, even if a close push follows", () => {
  const fake = createFakeChannel();
  const transport = createChannelTransport(fake.channel);
  let closes = 0;
  transport.onClose(() => closes++);

  fake.push("error");
  fake.push("close");
  fake.push("error");
  assert.equal(closes, 1);
});

test("a close handler added after closing is called too, asynchronously, once", async () => {
  const fake = createFakeChannel();
  const transport = createChannelTransport(fake.channel);
  fake.push("close");

  let late = 0;
  transport.onClose(() => late++);
  assert.equal(late, 0, "a late handler is not called synchronously");
  await tick();
  assert.equal(late, 1);
  await tick();
  assert.equal(late, 1, "a late handler is called only once");
});

test("opened resolves on the open push, not when open() resolves", async () => {
  const fake = createFakeChannel();
  const transport = createChannelTransport(fake.channel);
  fake.settleOpen();
  await tick();

  let settled = false;
  transport.opened.then(() => (settled = true));
  await tick();
  assert.equal(settled, false, "open() resolving alone is not an open push");

  fake.push("open", { slug: "gpt-5", name: "GPT 5" });
  await transport.opened;
});

test("opened rejects when the open push carries false", async () => {
  const fake = createFakeChannel();
  const transport = createChannelTransport(fake.channel);
  fake.settleOpen();
  fake.push("open", false);
  await assert.rejects(transport.opened, Error);
});

test("opened rejects when open() rejects", async () => {
  const fake = createFakeChannel();
  const transport = createChannelTransport(fake.channel);
  fake.settleOpen(new Error("no agent"));
  await assert.rejects(transport.opened, /no agent/);
});

test("opened rejects when a close or an error push arrives before the open push", async () => {
  const closed = createFakeChannel();
  const closedTransport = createChannelTransport(closed.channel);
  closed.push("close");
  await assert.rejects(closedTransport.opened, Error);

  const errored = createFakeChannel();
  const erroredTransport = createChannelTransport(errored.channel);
  errored.push("error");
  await assert.rejects(erroredTransport.opened, Error);
});

test("opened rejects when close() is called before the open push", async () => {
  const fake = createFakeChannel();
  const transport = createChannelTransport(fake.channel);
  await transport.close();
  await assert.rejects(transport.opened, Error);
});

test("an unobserved opened rejection is not reported as unhandled", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);
  try {
    const fake = createFakeChannel();
    createChannelTransport(fake.channel);
    fake.settleOpen(new Error("no agent"));
    await tick();
    await tick();
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("send passes the line to the channel", () => {
  const fake = createFakeChannel();
  const transport = createChannelTransport(fake.channel);
  transport.send('{"jsonrpc":"2.0","id":1,"method":"initialize"}');
  assert.deepEqual(fake.sent, ['{"jsonrpc":"2.0","id":1,"method":"initialize"}']);
});

test("a rejected send counts as the connection closing", async () => {
  const fake = createFakeChannel();
  const transport = createChannelTransport(fake.channel);
  let closes = 0;
  transport.onClose(() => closes++);

  fake.sendFailure = new Error("gone");
  transport.send("one");
  await tick();
  assert.equal(closes, 1);
  assert.equal(fake.calls.at(-1), "close", "an agent no one listens to is stopped");

  fake.push("close");
  await tick();
  assert.equal(closes, 1, "a later close push does not notify again");
});

test("after closing, send does nothing", () => {
  const fake = createFakeChannel();
  const transport = createChannelTransport(fake.channel);
  fake.push("close");
  transport.send("after close");
  assert.deepEqual(fake.sent, []);
});

test("close() calls the channel's close, swallows its rejection, and notifies onClose once", async () => {
  const fake = createFakeChannel();
  const transport = createChannelTransport(fake.channel);
  let closes = 0;
  transport.onClose(() => closes++);
  fake.closeFailure = new Error("already gone");

  transport.close();
  await tick();
  assert.equal(closes, 1);
  assert.equal(fake.calls.filter(call => call === "close").length, 1);

  transport.close();
  await tick();
  assert.equal(closes, 1, "a second close does not notify again");
});

test("one throwing handler does not stop the others, for lines or for close", async () => {
  const fake = createFakeChannel();
  const transport = createChannelTransport(fake.channel);
  const lines: string[] = [];
  let closes = 0;
  transport.onLine(() => {
    throw new Error("line handler");
  });
  transport.onLine(line => lines.push(line));
  transport.onClose(() => {
    throw new Error("close handler");
  });
  transport.onClose(() => closes++);

  const errors = captureConsoleError(() => {
    fake.push("message", "hello");
    fake.push("close");
  });
  assert.deepEqual(lines, ["hello"]);
  assert.equal(closes, 1);
  assert.equal(errors.length, 2);
});

test("a real AcpClient over the adapter does an initialize round trip, and its pending request rejects on close", async () => {
  const fake = createFakeChannel();
  const transport = createChannelTransport(fake.channel);
  const client = new AcpClient(transport);

  fake.settleOpen();
  fake.push("open", { slug: "gpt-5" });
  await transport.opened;

  const initializing = client.initialize({ protocolVersion: 1 });
  const request = JSON.parse(fake.sent[0]) as { id: number; method: string };
  assert.equal(request.method, "initialize");
  fake.push("message", JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: 1 } }));
  assert.deepEqual(await initializing, { protocolVersion: 1 });

  const pending = client.listSessions();
  fake.push("close");
  await assert.rejects(pending, AcpError);
});

test("a refused or failed open closes the connection, so a waiting AcpClient request rejects", async () => {
  for (const fail of [
    (fake: FakeChannel) => fake.push("open", false),
    (fake: FakeChannel) => fake.settleOpen(new Error("no agent")),
  ]) {
    const fake = createFakeChannel();
    const transport = createChannelTransport(fake.channel);
    let closes = 0;
    transport.onClose(() => closes++);
    const client = new AcpClient(transport);
    const outcome = client.initialize().then(() => "resolved", error => error);
    fail(fake);
    await tick();
    await tick();
    assert.equal(closes, 1);
    assert.ok((await Promise.race([outcome, tick().then(() => "still waiting")])) instanceof AcpError);
  }
});
