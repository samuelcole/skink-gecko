/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// TaskList over the real AcpClient and a small in-memory agent that keeps
// the same rules the real one does: one turn at a time, no load, new
// session or removal during it, and one chat per item.

import { test } from "node:test";
import assert from "node:assert/strict";
import { AcpClient, type Item, type LineTransport, type Suggestion } from "../src/agent/connection.ts";
import { NO_MODEL, itemOf, needsYou, TaskList, unsentIn } from "./list.ts";

type Message = { id?: number; method: string; params: Record<string, any> };

function fakeAgent(seed: Partial<Item>[] = [], model: "loading" | "ready" | "failed" = "ready", offers: string[] = [],
                   askForModel?: () => Promise<boolean | string>, choice?: number) {
  let deliver: (line: string) => void = () => {};
  let closed: (...args: any[]) => void = () => {};
  let count = 0;
  const items: Item[] = seed.map(item => ({
    identifier: `i${++count}`, created_at: "", updated_at: "", state: "open", ...item,
  }));
  const suggestions: Suggestion[] = offers.map((text, i) => ({
    identifier: `g${i + 1}`, source: "first_day", created_at: "", text,
  }));
  const sent: Message[] = [];
  let turn: { id: number; sessionId: string } | null = null;
  let sessions = 0;
  // What else was asked in a conversation that's loaded, and if it's known, that it was typed.
  const history: (string | { typed: string })[] = [];
  let failures: object[] = [];
  let slowReads = false; // the list is answered later than changes to it
  const refused = new Map<string, object>(); // prompts the agent gets, and fails
  const out = (message: object) => deliver(JSON.stringify({ jsonrpc: "2.0", ...message }));
  const task = (sessionId: string, status: string) =>
    out({ method: "_skink/task", params: { sessionId, task: { identifier: "t", status } } });
  const say = (sessionId: string, sessionUpdate: string, text: string, typed = false) =>
    out({ method: "session/update", params: { sessionId, update: { sessionUpdate, content: { type: "text", text }, ...(typed ? { _meta: { skink: { typed } } } : {}) } } });

  function answer({ id, method, params }: Message): object | undefined {
    if (method === "session/cancel") {
      if (turn?.sessionId === params.sessionId) finish("");
      return;
    }
    if (method === "session/prompt") {
      assert.equal(turn, null, "the agent refuses a second turn");
      turn = { id: id!, sessionId: params.sessionId };
      say(params.sessionId, "user_message_chunk", params.prompt[0].text);
      task(params.sessionId, "running");
      const error = refused.get(params.prompt[0].text);
      if (error) {
        turn = null;
        out({ id, error });
      }
      return;
    }
    if (method === "session/new" || method === "session/load") {
      assert.equal(turn, null, `${method} during a turn`);
      if (method === "session/new") return { sessionId: `s${++sessions}` };
      say(params.sessionId, "user_message_chunk", "earlier question");
      say(params.sessionId, "agent_message_chunk", "earlier answer");
      for (const words of history) {
        const typed = typeof words !== "string";
        say(params.sessionId, "user_message_chunk", typed ? words.typed : words, typed);
        say(params.sessionId, "agent_message_chunk", "Something went wrong.");
      }
      task(params.sessionId, "idle");
      return {};
    }
    if (method === "skink/suggestions") {
      if (params.action === undefined) return { suggestions: suggestions.slice(0, 3) };
      const [taken] = suggestions.splice(suggestions.findIndex(other => other.identifier === params.id), 1);
      return params.action === "accept" ? answer({ method: "skink/items", params: { action: "add", text: taken!.text } }) : {};
    }
    assert.equal(method, "skink/items");
    if (params.query !== undefined) {
      assert.equal(params.archived, true);
      return { items: items.filter(item => item.state === "archived" && item.text!.includes(params.query)) };
    }
    if (params.action === undefined) return { items: items.filter(item => item.state !== "archived") };
    if (params.action === "add") {
      const item = { identifier: `i${++count}`, created_at: "", updated_at: "", state: "open", text: params.text, ...(params.typed ? { typed: true } : {}) } as Item;
      items.push(item);
      return { item };
    }
    const item = items.find(other => other.identifier === params.id)!;
    if (params.action === "remove") {
      assert.equal(turn, null, "a removal during a turn");
      items.splice(items.indexOf(item), 1);
      return {};
    }
    const { action: _action, id: _id, ...change } = params;
    Object.assign(item, change);
    return { item };
  }

  function finish(text: string) {
    const { id, sessionId } = turn!;
    turn = null;
    if (text) say(sessionId, "agent_message_chunk", text);
    const item = items.find(other => other.sessionId === sessionId);
    if (item) Object.assign(item, { status: text ? "idle" : "cancelled", result: text });
    task(sessionId, text ? "idle" : "cancelled");
    out({ id, result: { stopReason: text ? "end_turn" : "cancelled" } });
  }

  let onLoad: (() => void) | undefined;
  const transport: LineTransport = {
    send(line) {
      const message = JSON.parse(line) as Message;
      sent.push(message);
      const read = message.method === "skink/items" && message.params.action === undefined;
      const soon = slowReads && read ? (then: () => void) => setTimeout(then, 2) : queueMicrotask;
      soon(() => {
        if (failures.length) {
          out({ id: message.id, error: failures.shift() });
          return;
        }
        if (message.method === "session/load") onLoad?.();
        const result = answer(message);
        if (result) out({ id: message.id, result });
      });
    },
    onLine(handler) {
      deliver = handler;
      return () => {};
    },
    onClose(handler) {
      closed = handler;
      return () => {};
    },
    close() {},
  };
  const list = new TaskList(new AcpClient(transport), "/work", model, askForModel, choice);
  return {
    list, items, suggestions, sent, finish, refused, history,
    duringLoad: (fn: () => void) => { onLoad = fn; },
    die: () => closed(),
    readSlowly: () => { slowReads = true; },
    failNext(...errors: object[]) {
      failures = errors;
    },
    methods: () => sent.filter(m => !["skink/items", "skink/suggestions"].includes(m.method)).map(m => m.method),
    prompts: () => sent.filter(m => m.method === "session/prompt").map(m => m.params.prompt[0].text),
  };
}

const settle = () => new Promise<void>(resolve => setTimeout(resolve, 5));

test("editing and ticking off change the agent's list and never start a chat", async () => {
  const { list, items, methods } = fakeAgent([{ text: "fold the laundry" }]);
  await list.start();
  await list.edit("i1", "fold the towels");
  await list.edit("i1", "  ");
  assert.equal(items[0]!.text, "fold the towels");
  await list.tick("i1", true);
  assert.equal(list.getSnapshot().items![0]!.state, "done");
  await list.tick("i1", false);
  await list.archive("i1");
  assert.equal(items[0]!.state, "open", "unticked before it left, so it stays");
  await list.tick("i1", true);
  await list.archive("i1");
  assert.equal(items[0]!.state, "archived");
  assert.deepEqual(list.getSnapshot().items, []);
  assert.deepEqual(methods(), []);
});

test("an item ticked off just before the last close leaves the list at the next start", async () => {
  const { list, items } = fakeAgent([{ text: "a", state: "done" }, { text: "b" }]);
  await list.start();
  assert.equal(items[0]!.state, "archived");
  assert.deepEqual(list.getSnapshot().items!.map(item => item.text), ["b"]);
});

test("text the agent can't take is caught here, with a message and nothing sent", async () => {
  const { list, items, sent } = fakeAgent();
  await list.start();
  await list.ask("half an emoji \ud83e");
  await settle();
  assert.equal(items[0]!.text, "half an emoji \ufffd");
  const before = sent.filter(m => m.params.action).length;
  assert.equal(await list.ask("é".repeat(3000)), null);
  assert.match(list.getSnapshot().error!, /too long/);
  assert.equal(sent.filter(m => m.params.action).length, before);
  await list.ask("short");
  assert.equal(list.getSnapshot().error, null, "the next change that works clears it");
});

test("items run one at a time, in order, each in its own chat", async () => {
  const { list, items, finish, prompts } = fakeAgent([{ text: "first" }, { text: "second" }]);
  await list.start();
  const one = list.run("i1");
  const two = list.run("i2");
  assert.equal(await list.run("i2"), null, "already waiting");
  await settle();
  assert.deepEqual([list.getSnapshot().running, list.getSnapshot().queued], ["i1", ["i2"]]);
  assert.equal(list.getSnapshot().items![0]!.status, "running");
  assert.equal(items[0]!.sessionId, "s1", "linked before it's sent, so a crash can't lose it");
  finish("done one");
  assert.equal(await one, true);
  await settle();
  assert.deepEqual([list.getSnapshot().running, list.getSnapshot().queued], ["i2", []]);
  finish("done two");
  await two;
  assert.deepEqual(prompts(), ["first", "second"]);
  assert.deepEqual(list.getSnapshot().items!.map(item => [item.sessionId, item.result]), [["s1", "done one"], ["s2", "done two"]]);
  assert.equal(list.conversation("i1")!.getSnapshot().turns[0]!.text, "done one");
});

test("tasks added faster than they're saved are all on the list, in order, and each runs once", async () => {
  const { list, items, finish, prompts } = fakeAgent();
  await list.start();
  const asked = [list.ask("a", true), list.ask("b", true), list.ask("c")];
  assert.deepEqual(await Promise.all(asked), [true, true, true]);
  await settle();
  assert.deepEqual(items.map(item => item.text), ["a", "b", "c"]);
  assert.equal(list.getSnapshot().open, "i3");
  assert.deepEqual([list.getSnapshot().running, list.getSnapshot().queued], ["i1", ["i2", "i3"]]);
  for (let n = 0; n < 3; n++) {
    finish("done");
    await settle();
  }
  assert.deepEqual(prompts(), ["a", "b", "c"]);
});

test("tasks added together open and start in the order they were typed, whichever is read first", async () => {
  const { list, readSlowly } = fakeAgent();
  await list.start();
  const order: string[] = [];
  const show = list.show.bind(list);
  list.show = id => { order.push(id!); return show(id); };
  readSlowly();
  await Promise.all([list.ask("a"), list.ask("b"), list.ask("c")]);
  assert.deepEqual(order, ["i1", "i2", "i3"]);
  assert.equal(list.getSnapshot().open, "i3");
  assert.deepEqual([list.getSnapshot().running, list.getSnapshot().queued], ["i1", ["i2", "i3"]]);
});

for (const kind of ["typed", "suggested"]) {
  test(`a ${kind} task opens and starts, though the list is read again meanwhile`, async () => {
    const { list, items, prompts, finish } = fakeAgent([], "ready", ["b"]);
    await list.start();
    await settle();
    const asked = kind === "typed" ? list.ask("b") : list.accept("g1");
    // What another task does reads the list too, and overtakes the new one's read.
    for (let n = 0; n < 40; n++) {
      await null;
      if (items.length === 1) void list.refresh();
    }
    assert.equal(await asked, true);
    await settle();
    assert.deepEqual(prompts(), ["b"]);
    assert.equal(list.getSnapshot().open, "i1");
    finish("done");
    await settle();
    assert.deepEqual(prompts(), ["b"]);
  });
}

test("a follow-up to an older chat loads it first, so its page tools are bound again", async () => {
  const { list, finish, methods } = fakeAgent([{ text: "first" }, { text: "second" }]);
  await list.start();
  for (const id of ["i1", "i2"]) {
    void list.run(id);
    await settle();
    finish("ok");
    await settle();
  }
  void list.run("i2", "more");
  await settle();
  finish("ok");
  await settle();
  void list.run("i1", "and this");
  await settle();
  finish("ok");
  await settle();
  assert.deepEqual(methods(), ["session/new", "session/prompt", "session/new", "session/prompt", "session/prompt",
    "session/load", "session/prompt"]);
});

test("opening an item from an earlier launch loads its chat once, after any running turn", async () => {
  const { list, finish, methods } = fakeAgent([{ text: "now" }, { text: "old", sessionId: "s9" }]);
  await list.start();
  void list.run("i1");
  await settle();
  const shown = list.show("i2");
  await settle();
  assert.equal(list.getSnapshot().open, "i2");
  assert.equal(list.conversation("i2"), null, "waits for the turn to finish");
  assert.equal(list.opening("s9"), true);
  finish("ok");
  await shown;
  assert.equal(list.opening("s9"), false);
  assert.deepEqual(list.conversation("i2")!.getSnapshot().turns.map(turn => turn.text), ["earlier answer"]);
  await list.show(null);
  await list.show("i2");
  assert.equal(methods().filter(method => method === "session/load").length, 1);
});

test("stopping, ticking off or removing an item ends its run, waiting or not", async () => {
  const { list, items, prompts } = fakeAgent([{ text: "a" }, { text: "b" }, { text: "c" }, { text: "d" }]);
  await list.start();
  const runs = ["i1", "i2", "i3"].map(id => list.run(id));
  await settle();
  list.stop("i2");
  await list.tick("i3", true);
  const removed = list.remove("i1");
  assert.deepEqual(list.getSnapshot().removing, ["i1"]);
  assert.equal(await removed, true);
  assert.deepEqual((await Promise.all(runs)).slice(1), [null, null]);
  assert.deepEqual(prompts(), ["a"]);
  assert.deepEqual(items.map(item => item.text), ["b", "c", "d"]);
  assert.deepEqual([list.getSnapshot().running, list.getSnapshot().queued, list.getSnapshot().removing], [null, [], []]);
});

test("an item stopped before its chat exists is never sent", async () => {
  const { list, prompts } = fakeAgent([{ text: "a" }]);
  await list.start();
  const ran = list.run("i1");
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(list.getSnapshot().running, "i1");
  list.stop("i1");
  await ran;
  assert.deepEqual(prompts(), []);
  assert.equal(list.getSnapshot().running, null);
});

test("words the browser kept from the agent come back as never sent", async () => {
  const { list, refused } = fakeAgent([{ text: "a" }]);
  await list.start();
  refused.set("kept back", { code: -32603, message: "Not sent.", data: { reason: "not_sent" } });
  refused.set("went wrong", { code: -32603, message: "No.", data: { reason: "turn_failed" } });
  assert.equal(await list.run("i1", "kept back"), null);
  assert.equal(list.getSnapshot().runErrors["i1"], "Not sent.");
  assert.equal(await list.run("i1", "went wrong"), false);
});

test("what the browser asks about is on show until its run is over", async () => {
  const { list, finish } = fakeAgent([{ text: "a" }]);
  await list.start();
  const ran = list.run("i1", "send this");
  await settle();
  assert.equal(list.getSnapshot().asking, null);
  list.asks("s1");
  assert.equal(list.getSnapshot().asking?.text, "send this");
  list.asks(null);
  assert.equal(list.getSnapshot().asking?.text, "send this", "no gap after a yes");
  finish("Done.");
  await ran;
  assert.equal(list.getSnapshot().asking, null);
});

test("words asked about come back when Skink's AI closes meanwhile", async () => {
  const { list, die } = fakeAgent([{ text: "a", sessionId: "s1" }]);
  await list.start();
  const ran = list.run("i1", "send this");
  await settle();
  list.asks("s1");
  die();
  assert.equal(await ran, null);
  assert.equal(list.getSnapshot().asking, null);
});

test("an item the browser asks about waits for the person, until that's over", async () => {
  const { list } = fakeAgent([{ text: "a", sessionId: "s1", status: "running" }, { text: "b" }]);
  await list.refresh();
  const statuses = () => list.getSnapshot().items!.map(item => item.status);
  const before = statuses();
  list.asks(list.getSnapshot().items![0]!.sessionId!);
  assert.equal(statuses()[0], "waiting");
  assert.equal(statuses()[1], before[1]);
  await list.refresh();
  assert.equal(statuses()[0], "waiting", "a new read of the list doesn't end the question");
  list.asks(null);
  assert.deepEqual(statuses(), before);
});

test("a follow-up stopped while waiting stays stopped when another is queued after it", async () => {
  const { list, finish, prompts } = fakeAgent([{ text: "long" }, { text: "b" }]);
  await list.start();
  void list.run("i1");
  await settle();
  const stopped = list.run("i2", "stopped");
  list.stop("i2");
  assert.equal(await Promise.race([stopped, settle().then(() => "still waiting")]), null,
    "given back at once, not once the other item is done");
  const wanted = list.run("i2", "wanted");
  finish("ok");
  await settle();
  finish("ok");
  assert.deepEqual([await stopped, await wanted], [null, true]);
  assert.deepEqual(prompts(), ["long", "wanted"]);
});

test("working on a ticked-off item puts it back, so it can't leave the list mid-run", async () => {
  const { list, items, finish } = fakeAgent([{ text: "a" }]);
  await list.start();
  await list.tick("i1", true);
  void list.run("i1");
  await list.archive("i1");
  await settle();
  await list.archive("i1");
  assert.deepEqual([items[0]!.state, list.getSnapshot().running], ["open", "i1"]);
  finish("ok");
  await settle();
  assert.equal(list.getSnapshot().items![0]!.state, "open");
});

test("finishing from the conversation stops the work, ticks the item off and goes back to the list", async () => {
  const { list, items, prompts } = fakeAgent([]);
  await list.start();
  await list.ask("a");
  await settle();
  const id = list.getSnapshot().open!;
  await list.finish(id);
  await settle();
  assert.deepEqual([items[0]!.state, list.getSnapshot().open, list.getSnapshot().running], ["done", null, null]);
  assert.deepEqual(list.getSnapshot().unseen, []);
  await list.tick(id, false);
  await settle();
  assert.deepEqual([items[0]!.state, prompts()], ["open", ["a"]], "undo doesn't start it again");
});

test("an open item needs the person unless Skink is on it, or it waits its turn", async () => {
  const { list, finish } = fakeAgent([{ text: "a" }, { text: "b" }, { text: "never run" }, { text: "ticked", state: "archived" }]);
  await list.start();
  const marks = () => {
    const state = list.getSnapshot();
    return state.items!.map(item => needsYou(item, state));
  };
  void list.run("i1");
  void list.run("i2");
  await settle();
  assert.deepEqual(marks().slice(0, 3), [false, false, true]);
  finish("an answer");
  await settle();
  assert.deepEqual(marks().slice(0, 3), [true, false, true], "an answer is waiting for the person");
  list.stop("i2");
  await settle();
  assert.deepEqual(marks().slice(0, 3), [true, true, true], "stopped, so nobody is on it");
  const removed = list.remove("i3");
  assert.equal(marks()[2], false, "on its way out");
  await removed;
  await list.show("i1");
  await list.show(null);
  assert.equal(marks()[0], true, "looking isn't dealing with it");
  await list.tick("i1", true);
  assert.equal(marks()[0], false);
  const [item] = list.getSnapshot().items!;
  const asking = { ...list.getSnapshot(), running: item!.identifier };
  assert.equal(needsYou({ ...item!, state: "open", status: "waiting" }, asking), true, "a question for the person");
});

test("only a full disk gets the advice to free space when saving a task", async () => {
  const { list, failNext } = fakeAgent([{ text: "a" }]);
  await list.start();
  const message = "Unsupported or failed agent request";
  for (const reason of [undefined, "no_space"]) {
    failNext({ code: -32603, message, data: { reason } });
    await list.finish("i1");
    const device = navigator.platform.startsWith("Mac") ? "this Mac" : "this device";
    assert.equal(list.getSnapshot().error, reason ? `Skink couldn’t save that. Free up some space on ${device}, then try again.` : message);
  }
});

test("a full disk during removal says what couldn't be removed", async () => {
  const { list, failNext } = fakeAgent([{ text: "a" }]);
  await list.start();
  failNext({ code: -32603, message: "no", data: { reason: "no_space" } });
  assert.equal(await list.remove("i1"), false);
  assert.match(list.getSnapshot().error!, /^Skink couldn’t remove that\. Free up some space/);
  assert.equal(await list.remove("i1"), true);
});

test("a failed completion doesn't turn an oversized reply into a retry", async () => {
  const { list, failNext } = fakeAgent([{ text: "a", sessionId: "s9" }]);
  await list.start();
  await list.show("i1");
  assert.equal(await list.run("i1", "x".repeat(4097)), null);
  failNext({ code: -32603, message: "no", data: { reason: "no_space" } });
  await list.finish("i1");
  assert.equal(list.getSnapshot().runErrors.i1, "That's too long to send. Try a shorter version.");
  assert.match(list.getSnapshot().error!, /Free up some space/);
  await list.run("i1", "x".repeat(4097));
  assert.equal(list.getSnapshot().error, null, "the earlier save failure mustn't hide a new warning");
  await list.finish("i1");
  await list.tick("i1", false);
  assert.equal(list.getSnapshot().runErrors.i1, "That's too long to send. Try a shorter version.", "undo restores the draft too");
});

test("an item that couldn't be finished stays on show, with the reason", async () => {
  const { list, items, failNext } = fakeAgent([{ text: "a" }]);
  await list.start();
  await list.show("i1");
  failNext({ code: -32603, message: "no" });
  await list.finish("i1");
  assert.deepEqual([items[0]!.state, list.getSnapshot().open, list.getSnapshot().error], ["open", "i1", "no"]);
});

test("a conversation that failed to load is tried again when it's reopened", async () => {
  const { list, failNext } = fakeAgent([{ text: "old", sessionId: "s9" }]);
  await list.start();
  failNext({ code: -32602, message: "unreadable" });
  await list.show("i1");
  assert.equal(list.getSnapshot().error, "unreadable");
  assert.equal(list.opening("s9"), false, "a failed load isn't still opening");
  assert.equal(list.conversation("i1"), null);
  await list.show(null);
  await list.show("i1");
  assert.equal(list.conversation("i1")!.getSnapshot().turns.length, 1);
});

test("a failed load doesn't clear a second open still in line", async () => {
  const { list, failNext } = fakeAgent([{ text: "old", sessionId: "s9" }]);
  await list.start();
  failNext({ code: -32602, message: "unreadable" });
  const first = list.show("i1");
  const second = list.show("i1");
  await first;
  assert.equal(list.opening("s9"), true);
  await second;
  assert.equal(list.opening("s9"), false);
  assert.equal(list.conversation("i1")!.getSnapshot().turns.length, 1);
});

test("a change's own error isn't replaced by the reread after it failing too", async () => {
  const { list, failNext } = fakeAgent([{ text: "a" }]);
  await list.start();
  failNext({ code: -32603, message: "the change" }, { code: -32603, message: "the reread" });
  assert.equal(await list.edit("i1", "b"), false);
  assert.equal(list.getSnapshot().error, "the change");
});

test("asking adds the item, opens it and starts it, or keeps the text if it can't", async () => {
  const { list, finish, prompts, failNext } = fakeAgent([]);
  await list.start();
  assert.equal(await list.ask("  who won? "), true);
  const { items, open } = list.getSnapshot();
  assert.deepEqual([items!.length, items![0]!.text, open], [1, "who won?", items![0]!.identifier]);
  await settle();
  assert.deepEqual([prompts(), list.getSnapshot().running], [["who won?"], open]);
  // A second one waits, and is the one on show.
  assert.equal(await list.ask("next"), true);
  const second = list.getSnapshot();
  assert.deepEqual([second.queued, second.open], [[second.items![1]!.identifier], second.items![1]!.identifier]);
  finish("ok");
  await settle();
  finish("ok");
  await settle();
  assert.deepEqual(prompts(), ["who won?", "next"]);
  await list.show(null);
  assert.equal(await list.ask("  "), true);
  failNext({ code: -32603, message: "no" });
  assert.equal(await list.ask("lost?"), null);
  assert.deepEqual([list.getSnapshot().items!.length, list.getSnapshot().open, list.getSnapshot().error], [2, null, "no"]);
});

test("staying on the list starts the item too, and says when it's ready until it's opened", async () => {
  const { list, finish, prompts } = fakeAgent([]);
  await list.start();
  assert.equal(await list.ask("who won?", true), true);
  await settle();
  const id = list.getSnapshot().items![0]!.identifier;
  assert.deepEqual([prompts(), list.getSnapshot().open, list.getSnapshot().unseen], [["who won?"], null, []]);
  finish("ok");
  await settle();
  assert.deepEqual(list.getSnapshot().unseen, [id]);
  await list.show(id);
  assert.deepEqual(list.getSnapshot().unseen, []);
});

test("a new failure replaces an old message", async () => {
  const { list, failNext } = fakeAgent([{ text: "a" }]);
  await list.start();
  failNext({ code: -32603, message: "the old one" });
  assert.equal(await list.edit("i1", "b"), false);
  failNext({ code: -32603, message: "the new one" });
  await list.refresh();
  assert.equal(list.getSnapshot().error, "the new one");
});

test("removing an item waits for another one's run instead of failing", async () => {
  const { list, items, finish } = fakeAgent([{ text: "a" }, { text: "b" }]);
  await list.start();
  void list.run("i1");
  await settle();
  const removed = list.remove("i2");
  await settle();
  assert.equal(items.length, 2);
  finish("ok");
  assert.equal(await removed, true);
  assert.deepEqual(items.map(item => item.text), ["a"]);
});

test("closing during session load withdraws the hand-back before it can be sent", async () => {
  const { list, duringLoad, prompts } = fakeAgent([{ text: "a", sessionId: "old" }]);
  await list.start();
  duringLoad(() => list.closedPage("i1"));
  const back = list.handBack("i1");
  await settle();
  assert.deepEqual(prompts(), []);
  await back;
});

test("closing the last page cancels a waiting hand-back but keeps an ordinary reply", async () => {
  const { list, finish, prompts } = fakeAgent([{ text: "a" }, { text: "b" }], "loading");
  await list.start();
  const back = list.handBack("i1");
  const reply = list.run("i2", "another question");
  list.closedPage("i1");
  list.closedPage("i2");
  assert.deepEqual(list.getSnapshot().modelWaiting, ["i2"]);
  list.setModelState("ready");
  await settle();
  assert.deepEqual(prompts(), ["another question"]);
  finish("done");
  await Promise.all([back, reply]);
});

for (const loading of [false, true]) {
  test(`closing the last page keeps a follow-up behind a waiting hand-back${loading ? " while the model loads" : ""}`, async () => {
    const { list, finish, prompts, sent } = fakeAgent([{ text: "a", sessionId: "s9" }, { text: "b" }], loading ? "loading" : undefined);
    await list.start();
    const returned: string[] = [];
    list.returned = (_id, text) => { returned.push(text); };
    void list.run("i2");
    await settle();
    void list.handBack("i1");
    list.sendNext("i1", "something else");
    await settle();
    list.closedPage("i1");
    if (loading) list.setModelState("ready");
    await settle();
    finish("ok");
    await settle();
    assert.deepEqual([prompts(), returned], [["b", "something else"], []]);
    assert.deepEqual(sent.filter(m => m.method === "session/prompt").map(m => m.params.sessionId), ["s1", "s9"]);
    finish("done");
    await settle();
    assert.deepEqual([list.getSnapshot().running, list.getSnapshot().next], [null, {}]);
  });
}

test("a close reply retains its original page version while the local model loads", async () => {
  const { list, finish, sent } = fakeAgent([{ url: "https://example.org" }], "loading");
  await list.start();
  const reply = list.run("i1", "close this page", undefined, 42);
  list.setModelState("ready");
  await settle();
  assert.equal(sent.find(m => m.method === "session/prompt")!.params.closeVersion, 42);
  finish("closed");
  await reply;
});

test("a run while the model is loading waits, says so, and starts by itself once the model is ready, in order", async () => {
  const { list, finish, prompts } = fakeAgent([{ text: "a" }, { text: "b" }], "loading");
  await list.start();
  const first = list.run("i1");
  const second = list.run("i2");
  await settle();
  assert.deepEqual(list.getSnapshot().modelWaiting, ["i1", "i2"], "held here, not sent to the agent yet");
  assert.deepEqual([list.getSnapshot().running, list.getSnapshot().queued], [null, []]);
  assert.deepEqual(prompts(), []);

  list.setModelState("ready");
  await settle();
  assert.deepEqual(list.getSnapshot().modelWaiting, [], "moved into the ordinary chain");
  assert.equal(list.getSnapshot().running, "i1");
  finish("done one");
  assert.equal(await first, true);
  await settle();
  assert.equal(list.getSnapshot().running, "i2");
  finish("done two");
  assert.equal(await second, true);
  assert.deepEqual(prompts(), ["a", "b"]);
});

test("show, edit, tick and remove keep working on an item while it waits for the model", async () => {
  const { list, items } = fakeAgent([{ text: "a" }], "loading");
  await list.start();
  const ran = list.run("i1");
  await settle();
  assert.deepEqual(list.getSnapshot().modelWaiting, ["i1"]);
  await list.show("i1");
  assert.equal(list.getSnapshot().open, "i1", "opening it works even though it has no chat yet");
  await list.edit("i1", "a, edited");
  assert.equal(items[0]!.text, "a, edited");
  await list.tick("i1", true);
  assert.equal(list.getSnapshot().items![0]!.state, "done");
  await list.tick("i1", false);
  assert.equal(await list.remove("i1"), true);
  assert.deepEqual(items, []);
  assert.deepEqual(list.getSnapshot().modelWaiting, [], "removed from the model queue along with everything else");
  assert.equal(await ran, null);
});

test("stop takes a run out of the model queue instead of ever sending it", async () => {
  const { list, prompts } = fakeAgent([{ text: "a" }], "loading");
  await list.start();
  const ran = list.run("i1");
  await settle();
  list.stop("i1");
  assert.equal(await ran, null);
  assert.deepEqual(list.getSnapshot().modelWaiting, []);
  list.setModelState("ready");
  await settle();
  assert.deepEqual(prompts(), [], "a stopped run must never reach the agent, even once the model is ready");
});

test("a failed load still lets a waiting run reach the agent, for its own retry", async () => {
  const { list, finish, prompts } = fakeAgent([{ text: "a" }], "loading");
  await list.start();
  const ran = list.run("i1");
  await settle();
  assert.deepEqual(list.getSnapshot().modelWaiting, ["i1"]);
  list.setModelState("failed");
  await settle();
  assert.deepEqual(list.getSnapshot().modelWaiting, []);
  assert.equal(list.getSnapshot().running, "i1", "a failed load is no reason to hold it back; the agent decides");
  finish("worked anyway");
  assert.equal(await ran, true);
  assert.deepEqual(prompts(), ["a"]);
});

test("run() goes straight to the agent once the model is already ready or already failed, with no wait", async () => {
  for (const model of ["ready", "failed"] as const) {
    const { list, finish, prompts } = fakeAgent([{ text: "a" }], model);
    await list.start();
    void list.run("i1");
    await settle();
    assert.deepEqual(list.getSnapshot().modelWaiting, []);
    assert.equal(list.getSnapshot().running, "i1");
    finish("ok");
    await settle();
    assert.deepEqual(prompts(), ["a"]);
  }
});

test("the agent's reasons become messages a person can read, and a failed run frees the queue", async () => {
  const agent = fakeAgent([{ text: "a" }]);
  const { list, failNext, finish } = agent;
  const unreadable = { code: -32603, message: "x", data: { reason: "items_unreadable" } };
  failNext(unreadable, unreadable); // the suggestions, then the list
  await list.start();
  assert.match(list.getSnapshot().error!, /can't read your list/);
  assert.equal(list.getSnapshot().items, null, "never shown as an empty list");
  await list.start();
  failNext({ code: -32603, message: "x", data: { reason: "other_provider" } });
  assert.equal(await list.remove("i1"), false);
  assert.match(list.getSnapshot().error!, /different AI worked on this task. Switch back to it/);
  assert.deepEqual(list.getSnapshot().removing, []);
  const bannerBefore = list.getSnapshot().error;
  failNext({ code: -32603, message: "no session" });
  assert.equal(await list.run("i1"), null);
  assert.equal(list.getSnapshot().running, null);
  assert.deepEqual(list.getSnapshot().runErrors, { i1: "no session" }, "a run's own failure shows on the item, not the shared banner");
  assert.equal(list.getSnapshot().error, bannerBefore, "the shared banner is untouched by a run's own failure");
  void list.run("i1");
  await settle();
  assert.deepEqual(list.getSnapshot().runErrors, {}, "the next run clears the item's own failure");
  finish("ok");
  await settle();
  assert.equal(list.getSnapshot().items![0]!.result, "ok");
});

test("turn_failed becomes a plain-language message, on the item, cleared by Stop too", async () => {
  const { list, failNext } = fakeAgent([{ text: "a" }]);
  await list.start();
  failNext({ code: -32000, message: "Unsupported or failed agent request", data: { reason: "turn_failed" } });
  assert.equal(await list.run("i1"), null);
  assert.deepEqual(list.getSnapshot().runErrors, { i1: "This didn't work. Try again." });
  assert.equal(list.getSnapshot().error, null, "never the shared banner");

  // Stop, even on an item that isn't running, waiting its turn or waiting
  // for the model right now, still clears its own last failure.
  list.stop("i1");
  assert.deepEqual(list.getSnapshot().runErrors, {});
});

test("a service that said no is named, and marked as not worth trying again", async () => {
  const { list, failNext } = fakeAgent([{ text: "a" }]);
  await list.start();
  const refuse = async (reason: string, provider?: string, otariOrigin?: string) => {
    failNext({ code: -32603, message: "raw words from the service", data: { reason, provider, otariOrigin } });
    assert.equal(await list.run("i1"), null);
    const { runErrors, refusals } = list.getSnapshot();
    return [runErrors.i1, refusals.i1];
  };
  assert.deepEqual(await refuse("model_refused"), ["The AI turned this down.", "request"]);
  list.ai = "Otari";
  assert.deepEqual(await refuse("model_refused"), ["Otari turned this down.", "request"]);
  assert.deepEqual(await refuse("key_refused"), ["Otari needs you to sign in again.", { place: "otari", server: "" }]);
  const server = "https://eu.api.otari.ai";
  assert.deepEqual(await refuse("key_refused", "Otari", server), ["Otari needs you to sign in again.", { place: "otari", server }]);
  assert.deepEqual(await refuse("limit_reached"),
    ["Otari turned this down because of a request limit. Try again later, or choose another AI.", "limit"]);
  assert.deepEqual(await refuse("otari_credit", "Otari"), ["Otari says there isn't enough credit for this request.", "request"]);
  assert.deepEqual(await refuse("otari_credit", "ChatGPT"), ["ChatGPT turned this down.", "request"]);
  // The host knows which provider took the turn, even after a change of default.
  assert.deepEqual(await refuse("key_refused", "ChatGPT", server), ["ChatGPT needs you to sign in again.", { place: "chatgpt", server: null }]);
  assert.deepEqual(await refuse("limit_reached", "ChatGPT"),
    ["ChatGPT turned this down because of a request limit. Try again later, or choose another AI.", "limit"]);
  list.ai = "ChatGPT";
  assert.deepEqual(await refuse("key_refused"), ["ChatGPT needs you to sign in again.", { place: "chatgpt", server: null }]);
  assert.deepEqual(await refuse("turn_failed"), ["This didn't work. Try again.", undefined]);
  assert.deepEqual(await refuse("context_too_long"), ["That was too much for the AI to read at once. Try asking for less.", undefined]);
  assert.equal((await refuse("constructor"))[1], undefined);
  // Another AI may take it.
  await refuse("model_refused");
  list.chose(1);
  assert.deepEqual([list.getSnapshot().runErrors, list.getSnapshot().refusals], [{}, {}]);
  await refuse("key_refused");
  list.stop("i1");
  assert.deepEqual([list.getSnapshot().runErrors, list.getSnapshot().refusals], [{}, {}]);
});

test("trying again sends what didn't work, once, and not the task's first words", async () => {
  const { list, refused, prompts, finish, sent } = fakeAgent([{ text: "first" }]);
  await list.start();
  const first = list.run("i1");
  await settle();
  finish("an answer");
  await first;
  // Older hosts ignore the optional subtype and still offer another AI.
  const no = { code: -32603, message: "raw words", data: { reason: "model_refused", refusal: "otari_credit" } };
  refused.set("and then?", no);
  const box: unknown[] = [];
  list.retaken = (id, text) => box.push(["out", id, text]);
  list.returned = (id, text, shown) => box.push(["back", id, text, shown]);
  await list.run("i1", "and then?");
  assert.equal(list.getSnapshot().refusals.i1, "request");
  assert.equal(list.getSnapshot().runErrors.i1, "The AI turned this down.");
  list.chose(1);
  // It's in the box too, so it leaves that, and comes back if it fails again.
  assert.equal(await list.again("i1"), false);
  assert.deepEqual(box.splice(0), [["out", "i1", "and then?"], ["back", "i1", "and then?", true]]);
  refused.clear();
  const again = list.again("i1");
  await settle();
  assert.deepEqual(prompts(), ["first", "and then?", "and then?", "and then?"]);
  assert.deepEqual(sent.filter(m => m.method === "session/prompt").map(m => m.params.retry),
    [undefined, undefined, true, true]);
  finish("another");
  await again;
  assert.deepEqual(box.splice(0), [["out", "i1", "and then?"]]);
  // Pressed twice, it goes once. Stopped, it can go again.
  const pressed = [list.goOn("i1"), list.goOn("i1"), list.look("i1")];
  await settle();
  list.stop("i1");
  assert.deepEqual((await Promise.all(pressed)).slice(1), [null, null]);
  assert.deepEqual(prompts().slice(4), ["Go on"]);
  assert.equal(sent.filter(m => m.method === "session/prompt").at(-1)?.params.typed, false);
  const more = list.again("i1");
  await settle();
  finish("more");
  await more;
  assert.deepEqual(prompts().slice(4), ["Go on", "Go on"]);
  const written = list.run("i1", "Go on");
  await settle();
  assert.equal(sent.filter(m => m.method === "session/prompt").at(-1)?.params.typed, true);
  finish("more");
  await written;
  assert.deepEqual(box, [], "a press isn't in any box");
});

test("a reply that's tried again leaves its box at once, and comes back if it's stopped", async () => {
  const { list, refused, prompts, finish } = fakeAgent([{ text: "one" }, { text: "two" }]);
  await list.start();
  const box: unknown[] = [];
  list.retaken = (id, text) => box.push(["out", id, text]);
  list.returned = (id, text) => box.push(["back", id, text]);
  refused.set("and then?", { code: -32603, message: "No.", data: { reason: "turn_failed" } });
  assert.equal(await list.run("i2", "and then?"), false);
  refused.clear();
  const first = list.run("i1");
  await settle();
  // It has to wait for the other task, and Return in that box would send it too.
  const waits = list.again("i2");
  assert.deepEqual(box.splice(0), [["out", "i2", "and then?"]]);
  assert.equal(await list.again("i2"), null);
  assert.deepEqual(box, [], "a second press does nothing");
  list.stop("i2");
  assert.equal(await waits, null);
  assert.deepEqual(box.splice(0), [["back", "i2", "and then?"]]);
  const again = list.again("i2");
  finish("an answer");
  await first;
  await settle();
  finish("another");
  assert.equal(await again, true);
  assert.deepEqual(box, [["out", "i2", "and then?"]]);
  assert.deepEqual(prompts(), ["and then?", "one", "and then?"]);
});

test("trying again after a restart sends the conversation's last message", async () => {
  const restarted = async (words: string[], opened = true, typed = true) => {
    const asked = words.map(text => (typed ? { typed: text } : text));
    const { list, sent, prompts, finish, history } = fakeAgent([{ text: "first, edited", sessionId: "s9", status: "failed" }]);
    await list.start();
    history.push(...asked);
    if (opened) await list.show("i1");
    const out: string[] = [];
    list.retaken = (_id, text) => out.push(text);
    const again = list.again("i1");
    await settle();
    finish("an answer");
    await again;
    // With nothing to say who typed it, what's in the box stays.
    assert.deepEqual(out, typed ? words.slice(-1) : [], "it leaves the box");
    assert.equal(sent.find(m => m.method === "session/prompt")!.params.typed, typed && !!words.length);
    return prompts();
  };
  // With one message, that's the task's own text, which may have changed.
  assert.deepEqual(await restarted([]), ["first, edited"]);
  assert.deepEqual(await restarted(["and then?"]), ["and then?"]);
  assert.deepEqual(await restarted(["and then?"], true, false), ["and then?"]);
  assert.deepEqual(await restarted(["and then?", "and after that?"]), ["and after that?"]);
  // From its row, with the conversation not loaded yet.
  assert.deepEqual(await restarted(["and then?"], false), ["and then?"]);
});

test("an item waiting for the model isn't marked, but one whose run failed is", async () => {
  const { list, failNext } = fakeAgent([{ text: "a" }], "loading");
  await list.start();
  const marked = (id: string) => {
    const state = list.getSnapshot();
    return needsYou(state.items!.find(item => item.identifier === id)!, state);
  };
  const ran = list.run("i1");
  await settle();
  assert.deepEqual(list.getSnapshot().modelWaiting, ["i1"]);
  assert.equal(marked("i1"), false, "waiting for the model is Skink's own to do, not the person's");

  failNext({ code: -32000, message: "Unsupported or failed agent request", data: { reason: "turn_failed" } });
  list.setModelState("ready");
  assert.equal(await ran, null);
  assert.deepEqual(list.getSnapshot().runErrors, { i1: "This didn't work. Try again." });
  assert.equal(marked("i1"), true, "a failed run needs the person's attention");
});

const offered = (list: TaskList) => list.getSnapshot().suggestions.map(suggestion => suggestion.text);

test("suggestions are asked for before anything can be added, and aren't items until accepted", async () => {
  const { list, sent } = fakeAgent([], "ready", ["pasta", "news", "book"]);
  void list.start();
  await list.ask("my own");
  await settle();
  assert.deepEqual([sent[0]!.method, sent[0]!.params], ["skink/suggestions", {}]);
  assert.deepEqual(offered(list), ["pasta", "news", "book"]);
  assert.deepEqual(list.getSnapshot().items!.map(item => item.text), ["my own"]);
});

test("starting a suggestion works like starting an item you typed", async () => {
  const { list, items, prompts, finish } = fakeAgent([], "ready", ["pasta", "news"]);
  await list.start();
  await settle();
  void list.accept("g1");
  assert.deepEqual(offered(list), ["pasta", "news"], "it stays where it is until its task is there");
  list.subscribe(() => {
    const { items: now, suggestions } = list.getSnapshot();
    assert.equal(suggestions.some(({ text }) => text === "pasta"), !now!.some(({ text }) => text === "pasta"), "one or the other, never both or neither");
  });
  assert.equal(await list.accept("g1"), false, "a second click doesn't start it twice");
  await settle();
  assert.deepEqual(items.map(item => item.text), ["pasta"]);
  assert.equal(list.getSnapshot().open, items[0]!.identifier);
  assert.deepEqual(prompts(), ["pasta"]);
  finish("Here's one.");
  await settle();
  assert.equal(list.getSnapshot().running, null);
});

test("dismissing a suggestion removes it, starts nothing, and lets the next one in", async () => {
  const { list, items, suggestions, methods } = fakeAgent([], "ready", ["a", "b", "c", "d"]);
  await list.start();
  await settle();
  assert.equal(await list.dismiss("g2"), true);
  await settle();
  assert.deepEqual(offered(list), ["a", "c", "d"]);
  assert.equal(suggestions.length, 3);
  assert.deepEqual([items, methods()], [[], []]);
});

test("a suggestion that couldn't be started or dismissed comes back, with the reason", async () => {
  const { list, failNext, methods } = fakeAgent([], "ready", ["pasta"]);
  await list.start();
  await settle();
  for (const change of [() => list.accept("g1"), () => list.dismiss("g1")]) {
    failNext({ code: -32603, message: "x", data: { reason: "items_unreadable" } });
    assert.equal(await change(), false);
    await settle();
    assert.deepEqual(offered(list), ["pasta"]);
    assert.match(list.getSnapshot().error!, /can't read your list/);
  }
  assert.deepEqual(methods(), []);
});

test("an agent that can't give suggestions still gives the list, with no error", async () => {
  const { list, failNext } = fakeAgent([{ text: "mine" }]);
  failNext({ code: -32601, message: "Unsupported" });
  await list.start();
  await settle();
  assert.equal(list.getSnapshot().error, null);
  assert.equal(list.getSnapshot().items!.length, 1);
  assert.deepEqual(offered(list), []);
});

/** An agent with no model, and the question of where to get one. */
function withoutModel(seed: Partial<Item>[]) {
  const answers: ((ready: boolean | string) => void)[] = [];
  const agent = fakeAgent(seed, "loading", [], () => new Promise(resolve => answers.push(resolve)));
  return { ...agent, answers };
}

test("with no model, starting tasks asks once, and they run in order once there is one", async () => {
  const { list, answers, prompts, finish } = withoutModel([{ text: "a" }, { text: "b" }]);
  await list.start();
  list.setModelState("failed", "model_missing");
  assert.equal(answers.length, 0, "nothing is asked before a task is started");
  void list.run("i1");
  void list.run("i2");
  await settle();
  assert.equal(answers.length, 1);
  assert.deepEqual([list.getSnapshot().modelWaiting, prompts()], [["i1", "i2"], []]);
  answers[0]!(true);
  await settle();
  assert.deepEqual(prompts(), ["a"]);
  finish("ok");
  await settle();
  assert.deepEqual(prompts(), ["a", "b"]);
  finish("ok");
  await settle();
  void list.run("i1", "more");
  await settle();
  assert.equal(answers.length, 1, "it isn't asked again");
});

test("why setting up an AI failed goes once another is being set up, and nothing else does", async () => {
  const { list, answers } = withoutModel([{ text: "a" }, { text: "b" }]);
  await list.start();
  list.setModelState("failed", "model_missing");
  void list.run("i1");
  await settle();
  answers[0]!("The download broke off.");
  await settle();
  void list.run("i2");
  await settle();
  answers[1]!(false);
  await settle();
  assert.deepEqual(list.getSnapshot().runErrors, { i1: "The download broke off.", i2: NO_MODEL });
  list.settingUp("local");
  assert.deepEqual(list.getSnapshot().runErrors, { i1: NO_MODEL, i2: NO_MODEL });
});

test("a task started while the model loads is held, and asked about, if there turns out to be none", async () => {
  const { list, answers, prompts } = withoutModel([{ text: "a" }]);
  await list.start();
  void list.run("i1");
  list.setModelState("failed", "model_missing");
  await settle();
  assert.deepEqual([answers.length, prompts()], [1, []]);
});

test("no answer leaves the task in the list with a way to retry, which asks again", async () => {
  const { list, answers, items, prompts } = withoutModel([{ text: "a" }]);
  await list.start();
  list.setModelState("failed", "model_missing");
  const ran = list.run("i1");
  await settle();
  answers[0]!(false);
  assert.equal(await ran, null, "never sent, so a reply goes back in the box");
  const { modelWaiting, runErrors } = list.getSnapshot();
  assert.deepEqual([modelWaiting, items.length, prompts()], [[], 1, []]);
  assert.match(runErrors.i1!, /Not started/);
  void list.run("i1");
  await settle();
  assert.equal(answers.length, 2);
  assert.deepEqual(list.getSnapshot().runErrors, {});
  answers[1]!(true);
  await settle();
  assert.deepEqual(prompts(), ["a"]);
});

test("a task stopped during the question doesn't run or complain after it", async () => {
  const { list, answers, prompts } = withoutModel([{ text: "a" }]);
  await list.start();
  list.setModelState("failed", "model_missing");
  void list.run("i1");
  await settle();
  list.stop("i1");
  answers[0]!(false);
  await settle();
  assert.deepEqual([prompts(), list.getSnapshot().runErrors], [[], {}]);
});

test("what a closed agent's list was holding can go to the next one", async () => {
  const { list, answers, prompts } = withoutModel([{ text: "a" }]);
  await list.start();
  list.setModelState("failed", "model_missing");
  const held = list.run("i1", "and more");
  await settle();
  const [entry] = list.release();
  assert.deepEqual([entry!.id, entry!.followUp], ["i1", "and more"]);
  assert.deepEqual(unsentIn([entry!]), { i1: "and more" });
  entry!.resolve(null);
  assert.equal(await held, null, "whoever took it says what became of it");
  answers[0]!(true);
  await settle();
  assert.deepEqual([prompts(), list.getSnapshot().modelWaiting], [[], []]);
});

test("too little memory isn't a missing model, so nothing is asked", async () => {
  const { list, answers, prompts } = withoutModel([{ text: "a" }]);
  await list.start();
  list.setModelState("failed", "memory");
  void list.run("i1");
  await settle();
  assert.deepEqual([answers.length, prompts()], [0, ["a"]]);
});

test("a setup that failed says why on the task", async () => {
  const { list, answers } = withoutModel([{ text: "a" }]);
  await list.start();
  list.setModelState("failed", "model_missing");
  void list.run("i1");
  await settle();
  answers[0]!("The download stopped.");
  await settle();
  assert.deepEqual(list.getSnapshot().runErrors, { i1: "The download stopped." });
});

test("a run says whether its text ever reached the agent, so text that didn't can go back in the box", async () => {
  const { list, prompts, failNext } = fakeAgent([{ text: "a", sessionId: "old" }], "loading");
  await list.start();
  const stopped = list.run("i1", "stopped");
  list.stop("i1");
  assert.equal(await stopped, null, "stopped before it was sent");
  list.setModelState("ready");
  await list.show("i1"); // loads the chat, so the next request is the prompt
  await settle();
  failNext({ code: -32603, message: "x", data: { reason: "memory" } });
  assert.equal(await list.run("i1", "sent"), false, "the agent got it, and failed");
  assert.deepEqual(prompts(), ["sent"]);
});

test("a closed connection stops items saying they'll start, and gives their text back", async () => {
  const { list, prompts } = fakeAgent([{ text: "a" }, { text: "b" }], "loading");
  await list.start();
  const runs = [list.run("i1"), list.run("i2")];
  list.releaseWaiting();
  assert.deepEqual(await Promise.all(runs), [null, null]);
  assert.deepEqual(list.getSnapshot().modelWaiting, []);
  assert.deepEqual(prompts(), []);
});

/** The same list, with where given-back words go. */
function withBox(...args: Parameters<typeof fakeAgent>) {
  const agent = fakeAgent(...args);
  const back: [string, string, boolean][] = [];
  agent.list.returned = (id, text, shown) => back.push([id, text, shown]);
  return { ...agent, back };
}

test("a reply written while Skink is busy is sent next, before tasks started later", async () => {
  const { list, prompts, finish, back } = withBox([{ text: "a" }, { text: "b" }]);
  await list.start();
  void list.run("i1");
  await settle();
  list.sendNext("i1", "and this");
  void list.run("i2");
  assert.deepEqual(list.getSnapshot().next, { i1: { text: "and this", first: true } });
  assert.deepEqual(prompts(), ["a"], "not during the turn");
  finish("A.");
  await settle();
  assert.deepEqual([prompts(), list.getSnapshot().next, list.getSnapshot().running], [["a", "and this"], {}, "i1"]);
  finish("This.");
  await settle();
  assert.deepEqual([prompts(), back], [["a", "and this", "b"], []]);
});

test("a reply behind another task says so until that one is done, and more words join it", async () => {
  const { list, prompts, finish } = withBox([{ text: "a" }, { text: "b" }]);
  await list.start();
  void list.run("i1");
  void list.run("i2");
  await settle();
  list.sendNext("i1", "one");
  list.sendNext("i1", "two");
  assert.deepEqual(list.getSnapshot().next, { i1: { text: "one\n\ntwo", first: false } });
  finish("A.");
  await settle();
  assert.deepEqual([list.getSnapshot().running, list.getSnapshot().next.i1!.first], ["i2", true]);
  assert.deepEqual(list.getSnapshot().unseen, [], "not ready while there's more to answer");
  finish("B.");
  await settle();
  assert.deepEqual(prompts(), ["a", "b", "one\n\ntwo"]);
});

test("a message that closes a question goes on with that turn, ahead of tasks already in the line", async () => {
  const { list, prompts, finish, back } = withBox([{ text: "a" }, { text: "b" }]);
  await list.start();
  const first = list.run("i1");
  void list.run("i2");
  await settle();
  list.sendNext("i1", "the blue one", { closes: true });
  assert.deepEqual(list.getSnapshot().next, { i1: { text: "the blue one", first: true } });
  finish("");
  assert.equal(await first, true, "the turn that asked is over, whatever comes next");
  await settle();
  assert.deepEqual([prompts(), list.getSnapshot().running, list.getSnapshot().queued], [["a", "the blue one"], "i1", ["i2"]]);
  // It asked again, and got another message.
  list.sendNext("i1", "no, the red one", { closes: true });
  finish("");
  await settle();
  assert.deepEqual([prompts().at(-1), list.getSnapshot().running], ["no, the red one", "i1"]);
  finish("Red.");
  await settle();
  assert.deepEqual([prompts(), list.getSnapshot().running], [["a", "the blue one", "no, the red one", "b"], "i2"]);
  finish("B.");
  await settle();
  assert.deepEqual([prompts().length, back, list.getSnapshot().next], [4, [], {}], "nothing is sent twice");
});

test("words already waiting go with the message that closes a question", async () => {
  const { list, prompts, finish } = withBox([{ text: "a" }, { text: "b" }]);
  await list.start();
  void list.run("i1");
  void list.run("i2");
  await settle();
  list.sendNext("i1", "one");
  assert.equal(list.getSnapshot().next.i1!.first, false);
  list.sendNext("i1", "two", { closes: true });
  assert.deepEqual(list.getSnapshot().next, { i1: { text: "one\n\ntwo", first: true } });
  finish("");
  await settle();
  finish("Both.");
  await settle();
  assert.deepEqual(prompts(), ["a", "one\n\ntwo", "b"]);
});

test("a message that closed a question goes back in the box when it's taken back, or that turn is stopped or fails", async () => {
  for (const how of ["take back", "stop", "fail"]) {
    const { list, prompts, finish, back, failNext } = withBox([{ text: "a", sessionId: "s9" }, { text: "b" }]);
    await list.start();
    await list.show("i1");
    if (how === "fail") failNext({ code: -32603, message: "x", data: { reason: "turn_failed" } });
    void list.run("i1", "first");
    void list.run("i2");
    list.sendNext("i1", "second", { closes: true });
    if (how !== "fail") await settle();
    if (how === "take back") list.takeBack("i1");
    if (how === "stop") list.stop("i1");
    if (how === "take back") finish("Done.");
    await settle();
    assert.deepEqual([back, prompts()], [[["i1", "second", false]], ["first", "b"]], how);
  }
});

test("a waiting reply goes back in the box when it's taken back, or the work is stopped, fails or can't go on", async () => {
  for (const how of ["take back", "stop", "tick", "fail", "dispose"]) {
    const { list, prompts, finish, back, failNext } = withBox([{ text: "a", sessionId: "s9" }]);
    await list.start();
    await list.show("i1");
    if (how === "fail") failNext({ code: -32603, message: "x", data: { reason: "turn_failed" } });
    const ran = list.run("i1", "first");
    list.sendNext("i1", "second");
    if (how !== "fail") await settle();
    if (how === "take back") list.takeBack("i1");
    if (how === "stop") list.stop("i1");
    if (how === "tick") await list.tick("i1", true);
    if (how === "dispose") list.dispose();
    if (how === "take back" || how === "dispose") finish("Done.");
    await ran;
    await settle();
    assert.deepEqual([back, prompts()], [[["i1", "second", false]], ["first"]], how);
    if (how !== "dispose") assert.deepEqual(list.getSnapshot().next, {}, how);
  }
});

test("a waiting reply the agent got, and failed, is in the conversation already, so it gives way to newer words", async () => {
  const { list, finish, back, prompts, refused } = withBox([{ text: "a" }]);
  refused.set("second", { code: -32603, message: "x", data: { reason: "turn_failed" } });
  await list.start();
  void list.run("i1");
  await settle();
  list.sendNext("i1", "second");
  finish("One.");
  await settle();
  assert.deepEqual([prompts(), back], [["a", "second"], [["i1", "second", true]]]);
  assert.match(list.getSnapshot().runErrors.i1!, /didn't work/);
});

test("a reply waiting behind another task when the agent closes never reached it, so nothing newer replaces it", async () => {
  const { list, back, prompts, die } = withBox([{ text: "a", sessionId: "s9" }, { text: "b" }]);
  await list.start();
  void list.run("i2");
  await settle();
  void list.show("i1");
  list.sendNext("i1", "second");
  die();
  await settle();
  assert.deepEqual([prompts(), back], [["b"], [["i1", "second", false]]]);
});

test("a reply in its own chat never reached an agent that had closed", async () => {
  const { list, die } = withBox([{ text: "a", sessionId: "s9" }]);
  await list.start();
  await list.show("i1"); // the chat is the one the agent has
  die();
  assert.equal(await list.run("i1", "second"), null);
});

test("a waiting reply is held if the model is loading when its turn comes", async () => {
  const { list, finish, back, prompts } = withBox([{ text: "a" }]);
  await list.start();
  void list.run("i1");
  await settle();
  list.sendNext("i1", "second");
  list.setModelState("loading");
  finish("One.");
  await settle();
  assert.deepEqual([prompts(), list.getSnapshot().modelWaiting, list.getSnapshot().next], [["a"], ["i1"], {}]);
  list.setModelState("ready");
  await settle();
  assert.deepEqual([prompts(), back], [["a", "second"], []]);
});

test("a reply written while its task waits for a model is sent after that task, before the next one", async () => {
  const { list, prompts, finish, back } = withBox([{ text: "a" }, { text: "b" }], "loading");
  await list.start();
  void list.run("i1");
  void list.run("i2");
  list.sendNext("i1", "one");
  list.sendNext("i1", "two");
  list.sendNext("i2", "last");
  await settle();
  const last = { text: "last", first: false };
  assert.deepEqual([list.getSnapshot().next, prompts(), back], [{ i1: { text: "one\n\ntwo", first: false }, i2: last }, [], []]);
  list.setModelState("ready");
  await settle();
  assert.deepEqual([prompts(), list.getSnapshot().next], [["a"], { i1: { text: "one\n\ntwo", first: true }, i2: last }]);
  for (let i = 0; i < 3; i++) {
    finish("ok");
    await settle();
  }
  assert.deepEqual([prompts(), list.getSnapshot().next, back], [["a", "one\n\ntwo", "b", "last"], {}, []]);
});

test("a reply waiting for a model goes back in the box if it's taken back, stopped, or no model comes", async () => {
  for (const how of ["take back", "stop", "no model", "agent gone", "dispose"]) {
    const answers: ((ready: boolean) => void)[] = [];
    const { list, prompts, back } = withBox([{ text: "a" }], "loading", [], () => new Promise(resolve => answers.push(resolve)));
    await list.start();
    list.setModelState("failed", "model_missing");
    void list.run("i1");
    list.sendNext("i1", "more");
    await settle();
    assert.deepEqual([list.getSnapshot().next.i1?.text, back], ["more", []], `${how}: it waits first`);
    if (how === "take back") list.takeBack("i1");
    if (how === "stop") list.stop("i1");
    if (how === "no model") answers[0]!(false);
    if (how === "agent gone") list.releaseWaiting();
    if (how === "dispose") list.dispose();
    await settle();
    assert.deepEqual([back, prompts()], [[["i1", "more", false]], []], how);
    if (how !== "dispose") assert.deepEqual(list.getSnapshot().next, {}, how);
    if (how === "take back") assert.deepEqual(list.getSnapshot().modelWaiting, ["i1"], "the task itself still waits");
  }
});

test("a reply waiting for a model goes with its task to the next agent, for the model chosen since", async () => {
  const first = withBox([{ text: "one" }], "loading", [], () => new Promise(() => {}));
  await first.list.start();
  first.list.setModelState("failed", "model_missing");
  void first.list.run("i1");
  first.list.sendNext("i1", "more");
  first.list.chose(4);
  const [held] = first.list.release();
  first.list.dispose();
  assert.deepEqual([first.back, held!.next!.text, held!.next!.choice], [[], "more", 4]);
  assert.deepEqual([first.list.unsent(), unsentIn([held!])], [{}, { i1: "more" }], "still unsent in between");
  const second = withBox([{ text: "one" }], "loading", [], undefined, -2);
  await second.list.start();
  second.list.take(held!);
  second.list.setModelState("ready");
  await settle();
  second.finish("ok");
  await settle();
  assert.deepEqual(second.sent.filter(m => m.method === "session/prompt").map(m => [m.params.prompt[0].text, m.params.choice]), [["one", 4], ["more", 4]]);
  held!.giveUp();
  assert.deepEqual(first.back, [["i1", "more", false]], "with no agent to go to, it's back in the box");
});

test("an answer that came while more was waiting is still news once that's stopped from the list", async () => {
  const { list, finish } = withBox([{ text: "a" }, { text: "b" }]);
  await list.start();
  void list.run("i1");
  void list.run("i2");
  await settle();
  list.sendNext("i1", "more");
  finish("A.");
  await settle();
  assert.equal(await list.run("i1"), null, "it has its place in the line already");
  assert.deepEqual(list.getSnapshot().unseen, []);
  list.stop("i1");
  assert.deepEqual(list.getSnapshot().unseen, ["i1"]);
});

test("a waiting reply belongs to the model chosen when it was written", async () => {
  const { list, sent, finish } = withBox([{ text: "a" }], "ready", [], undefined, 7);
  await list.start();
  void list.run("i1");
  await settle();
  list.sendNext("i1", "second");
  list.chose(8);
  finish("One.");
  await settle();
  finish("Two.");
  await settle();
  void list.run("i1", "third");
  await settle();
  assert.deepEqual(sent.filter(m => m.method === "session/prompt").map(m => m.params.choice), [7, 7, 8]);
});

test("an address on its own adds a task and its page, and gives Skink nothing to do", async () => {
  let asked = 0;
  const { list, items, methods } = fakeAgent([], "failed", [], async () => { asked++; return false; });
  list.setModelState("failed", "model_missing");
  await list.start();
  const pages: string[] = [];
  assert.equal(await list.ask("example.org", false, id => { pages.push(id); }), true);
  await settle();
  assert.deepEqual([pages, items[0]!.text, list.getSnapshot().open], [["i1"], "example.org", "i1"]);
  assert.deepEqual([asked, methods(), list.getSnapshot().modelWaiting], [0, [], []], "no question, no chat");
});

test("trying again after a restart still knows what the person typed", async () => {
  const restarted = async (item: Partial<Item>, asked: (string | { typed: string })[]) => {
    const { list, sent, finish, history } = fakeAgent([{ sessionId: "s9", status: "failed", ...item }]);
    await list.start();
    history.push(...asked);
    const again = list.again("i1");
    await settle();
    finish("an answer");
    await again;
    const { prompt, typed } = sent.find(m => m.method === "session/prompt")!.params;
    return [prompt[0].text, typed];
  };
  const mine = { text: "My bike is green.", typed: true };
  assert.deepEqual(await restarted(mine, []), ["My bike is green.", true]);
  assert.deepEqual(await restarted({ text: "from before" }, []), ["from before", false], "nothing says who wrote it");
  assert.deepEqual(await restarted({ ...mine, typed: "yes" as never }, []), ["My bike is green.", false]);
  // A later message goes by its own mark, never by the task's.
  assert.deepEqual(await restarted({ text: "from before" }, [{ typed: "My cat is Tom." }]), ["My cat is Tom.", true]);
  assert.deepEqual(await restarted(mine, ["not known"]), ["not known", false]);
  assert.deepEqual(await restarted(mine, [{ typed: "My cat is Tom." }, "not known"]), ["not known", false]);
  // One with no words was a press, and so is what the Go on button says.
  assert.deepEqual(await restarted(mine, [""]), ["Go on", false]);
  assert.deepEqual(await restarted(mine, [{ typed: "Go on" }]), ["Go on", false]);
});

test("a suggestion's words never go in the box, where sending them would make them the person's", async () => {
  for (const opened of [true, false]) {
    // The task may have been edited since: what counts is who typed what was sent.
    for (const [item, words, boxed] of [
      [{ text: "Skink's idea" }, "Skink's idea", []], [{ text: "My bike is green." }, "Skink's idea", []], [{ text: "My bike is green.", typed: true }, "Skink's idea", []],
      [{ text: "Read this" }, { typed: "Read this" }, ["out", "in"]], [{ text: "Skink's idea" }, { typed: "My cat is Tom." }, ["out", "in"]],
    ] as const) {
      const { list, history, refused } = fakeAgent([{ sessionId: "s9", status: "failed", ...item }]);
      await list.start();
      history.push(words); // tried a second time before the restart
      if (opened) await list.show("i1");
      const seen: string[] = [];
      list.retaken = () => seen.push("out");
      list.returned = () => seen.push("in");
      refused.set(typeof words === "string" ? words : words.typed, { code: -32603, message: "Not sent.", data: { reason: "not_sent" } });
      await list.again("i1");
      assert.deepEqual(seen, boxed, `${opened} ${JSON.stringify([item, words])}`);
    }
  }
});

test("starting a task that never ran still knows what the person typed", async () => {
  const { list, sent, finish } = fakeAgent([{ text: "My bike is green.", typed: true }, { url: "https://example.org/", typed: true }]);
  await list.start();
  for (const id of ["i1", "i2"]) {
    void list.run(id);
    await settle();
    finish("ok");
    await settle();
  }
  assert.deepEqual(sent.filter(m => m.method === "session/prompt").map(m => m.params.typed), [true, false], "an address on its own isn't their words");
});

test("only words the person typed count as typed", async () => {
  const { list, sent, finish } = fakeAgent([{ text: "from before" }, { url: "https://example.org/" }], "ready", ["Skink's idea"]);
  const typed = () => sent.filter(m => m.method === "session/prompt").map(m => [m.params.prompt[0].text, m.params.typed]);
  const run = async (id: string, reply?: string) => {
    void list.run(id, reply);
    await settle();
    finish("ok");
    await settle();
  };
  await list.start();
  await run("i1");
  await run("i1", "a reply");
  await list.edit("i1", "from before, edited");
  await run("i1");
  await run("i2");
  await list.edit("i2", "https://example.org/ please");
  await run("i2");
  await list.ask("typed here");
  await settle();
  finish("ok");
  await settle();
  await list.edit("i3", "typed again");
  await run("i3");
  await list.accept(list.getSnapshot().suggestions[0]!.identifier);
  await settle();
  finish("ok");
  await settle();
  assert.deepEqual(typed(), [
    ["from before", false], ["a reply", true], ["from before, edited", false],
    ["https://example.org/", false], ["https://example.org/ please", false],
    ["typed here", true], ["typed again", true], ["Skink's idea", false],
  ]);
  // The agent keeps it with the task, and hears it only for the one typed.
  assert.deepEqual(sent.filter(m => "typed" in m.params && m.method === "skink/items").map(m => m.params), [{ action: "add", text: "typed here", typed: true }]);
});

test("what's sent belongs to the model chosen then, however long it waits", async () => {
  const { list, sent, finish } = fakeAgent([{ text: "one" }, { text: "two" }, { text: "three" }]);
  const choices = () => sent.filter(m => m.method === "session/prompt").map(m => [m.params.prompt[0].text, m.params.choice]);
  await list.start();
  void list.run("i1");
  void list.run("i2", "a reply");
  list.chose(3);
  void list.run("i3");
  for (let i = 0; i < 3; i++) {
    await settle();
    finish("ok");
  }
  await settle();
  assert.deepEqual(choices(), [["one", 0], ["a reply", 0], ["three", 3]]);
});

test("a task waits for its own model to load, but with none it takes the next one chosen", async () => {
  for (const [reason, choice] of [[undefined, 0], ["model_missing", 2]] as const) {
    const { list, sent } = fakeAgent([{ text: "one" }], "loading", [], () => new Promise(() => {}));
    await list.start();
    if (reason) list.setModelState("failed", reason);
    void list.run("i1");
    list.chose(2);
    list.setModelState("ready");
    await settle();
    assert.equal(sent.find(m => m.method === "session/prompt")!.params.choice, choice);
  }
});

test("a waiting task keeps its model when another agent takes over", async () => {
  const first = fakeAgent([{ text: "one" }], "loading");
  await first.list.start();
  void first.list.run("i1", "a reply");
  first.list.chose(4);
  const [held] = first.list.release();
  const next = fakeAgent([{ text: "one" }], "loading", [], undefined, -2);
  await next.list.start();
  void next.list.run(held!.id, held!.followUp, held!.choice);
  void next.list.run("i1");
  next.list.setModelState("ready");
  await settle();
  assert.deepEqual(next.sent.filter(m => m.method === "session/prompt").map(m => [m.params.prompt[0].text, m.params.choice]), [["a reply", 0]]);
  next.finish("ok");
  await settle();
  void next.list.run("i1");
  await settle();
  assert.equal(next.sent.filter(m => m.method === "session/prompt").at(-1)!.params.choice, -2, "what's sent now is for this agent's own");
});

test("a reply counts as unsent until the agent has it, whatever it waits for", async () => {
  const { list, finish } = fakeAgent([{ text: "a", sessionId: "s8" }, { text: "b", sessionId: "s9" }], "loading");
  await list.start();
  void list.run("i1", "waits for the model");
  void list.run("i2");
  assert.deepEqual(list.unsent(), { i1: "waits for the model" }, "a task's own text is on the list already");
  let renders = 0;
  list.subscribe(() => renders++);
  list.setModelState("ready");
  await settle();
  assert.deepEqual([list.getSnapshot().running, list.unsent()], ["i1", {}], "the agent says it's on it");
  assert.ok(renders > 0);
  list.sendNext("i1", "one");
  list.sendNext("i1", "two");
  assert.deepEqual(list.unsent(), { i1: "one\n\ntwo" });
  finish("ok");
  await settle();
  assert.deepEqual([list.getSnapshot().running, list.unsent()], ["i2", { i1: "one\n\ntwo" }]);
  finish("ok");
  await settle();
  assert.deepEqual([list.getSnapshot().running, list.unsent()], ["i1", {}]);
  void list.run("i2", "behind another task");
  assert.deepEqual(list.unsent(), { i2: "behind another task" });
  list.stop("i2");
  assert.deepEqual(list.unsent(), {}, "it's back in its box");
});

test("a reply the agent never answers for is unsent until it fails", async () => {
  const { list, failNext } = fakeAgent([{ text: "a" }]);
  await list.start();
  failNext({ code: -32603, message: "no" });
  const sent = list.run("i1", "lost on the way");
  await Promise.resolve();
  assert.deepEqual(list.unsent(), { i1: "lost on the way" });
  assert.equal(await sent, null);
  assert.deepEqual(list.unsent(), {});
});

test("handing the page back leaves no unsent words, wherever it waits", async () => {
  const { list, finish } = fakeAgent([{ text: "a", sessionId: "s8" }, { text: "b", sessionId: "s9" }], "loading");
  await list.start();
  void list.handBack("i1");
  assert.deepEqual([list.getSnapshot().modelWaiting, list.unsent()], [["i1"], {}], "for the model");
  list.setModelState("ready");
  await settle();
  void list.handBack("i2");
  assert.deepEqual([list.getSnapshot().queued, list.unsent()], [["i2"], {}], "behind another task");
  finish("ok");
  await Promise.resolve();
  assert.deepEqual(list.unsent(), {});
  await settle();
  assert.deepEqual([list.getSnapshot().running, list.unsent()], ["i2", {}]);
});

test("handing the page back isn't something the person typed", async () => {
  const { list, sent, finish } = fakeAgent([{ text: "compare them" }]);
  await list.start();
  void list.run("i1");
  await settle();
  finish("One.");
  await settle();
  void list.handBack("i1");
  void list.handBack("i1"); // pressed twice
  await settle();
  finish("Two.");
  await settle();
  void list.run("i1", "Handed back the page");
  await settle();
  assert.deepEqual(sent.filter(m => m.method === "session/prompt").map(m => [m.params.typed, m.params.handBack]),
    [[false, undefined], [false, true], [true, undefined]]);
});

test("a look at the page isn't something the person typed", async () => {
  const { list, sent, finish } = fakeAgent([{ text: "compare them" }]);
  await list.start();
  void list.run("i1");
  await settle();
  finish("One.");
  await settle();
  void list.look("i1");
  void list.look("i1"); // pressed twice
  await settle();
  assert.deepEqual(sent.filter(m => m.method === "session/prompt").map(m => [m.params.typed, m.params.look, m.params.handBack]),
    [[false, undefined, undefined], [false, true, undefined]]);
});

const walden = { text: "What's Walden about?", state: "archived" as const, sessionId: "s9", finished_at: "2026-12-02T10:00:00Z" };
const names = (items: Item[]) => items.map(item => item.text);

test("a completed task is found by what's in the box, and forgotten when it's emptied", async () => {
  const { list, items } = fakeAgent([{ text: "Renew passport" }, walden]);
  await list.start();
  await list.find("Walden");
  assert.deepEqual(names(list.getSnapshot().found), ["What's Walden about?"]);
  assert.deepEqual(names(list.getSnapshot().items!), ["Renew passport"], "it isn't back on the list");
  assert.equal(items[1]!.state, "archived");
  await list.find("  ");
  assert.deepEqual(list.getSnapshot().found, []);
});

test("a slow answer never replaces a later one, and a failed one finds nothing", async () => {
  const { list, failNext } = fakeAgent([walden, { ...walden, text: "Pottery", sessionId: "s8" }]);
  await list.start();
  const slow = list.find("Walden");
  await list.find("");
  await slow;
  assert.deepEqual(list.getSnapshot().found, []);
  await list.find("Pottery");
  failNext({ code: -32602, message: "no" });
  await list.find("Walden");
  assert.deepEqual(list.getSnapshot().found, []);
  assert.equal(list.getSnapshot().error, null);
});

test("a found task opens without going back on the list, and stays open when the box is emptied", async () => {
  const { list, methods, items } = fakeAgent([walden]);
  await list.start();
  await list.find("Walden");
  await list.show("i1");
  assert.deepEqual(methods(), ["session/load"], "Skink isn't started on it");
  assert.ok(list.conversation("i1"));
  await list.find("");
  await list.refresh();
  assert.equal(list.getSnapshot().open, "i1");
  assert.equal(itemOf(list.getSnapshot(), "i1")?.text, walden.text);
  await list.finish("i1");
  assert.equal(list.getSnapshot().open, null);
  assert.equal(items[0]!.state, "archived", "completing it again only closes it");
  assert.equal(itemOf(list.getSnapshot(), "i1"), undefined);
});

test("reopening a found task puts it back on the list and starts nothing", async () => {
  const { list, methods } = fakeAgent([walden]);
  await list.start();
  await list.find("Walden");
  await list.tick("i1", false);
  assert.deepEqual(names(list.getSnapshot().items!), [walden.text]);
  assert.deepEqual(list.getSnapshot().found, []);
  assert.deepEqual(methods(), []);
});

test("a reply to a found task puts it back on the list", async () => {
  const { list, finish, prompts } = fakeAgent([walden]);
  await list.start();
  await list.find("Walden");
  await list.show("i1");
  const sent = list.run("i1", "and the pond?");
  await settle();
  assert.deepEqual(prompts(), ["and the pond?"]);
  assert.deepEqual(names(list.getSnapshot().items!), [walden.text]);
  finish("It's deep.");
  assert.equal(await sent, true);
  assert.equal(list.getSnapshot().open, "i1");
});

test("a reply to a found task that waits for a model is sent, though the task isn't found or open any more", async () => {
  const { list, items, prompts, finish } = withBox([{ text: "marrow", state: "archived", sessionId: "s9" }], "loading");
  await list.start();
  await list.find("marrow");
  await list.show("i1");
  const sent = list.run("i1", "and leeks?");
  await list.show(null);
  await list.find("");
  await list.refresh();
  list.setModelState("ready");
  await settle();
  assert.deepEqual([prompts(), items[0]!.state], [["and leeks?"], "open"]);
  finish("Yes.");
  assert.equal(await sent, true);
  // Completed and gone from the list again, nothing of it is left behind.
  await list.tick("i1", true);
  await list.archive("i1");
  assert.equal(itemOf(list.getSnapshot(), "i1"), undefined);
});

test("a found task whose reply found no model isn't kept", async () => {
  const { list } = withBox([{ text: "marrow", state: "archived", sessionId: "s9" }], "loading");
  await list.start();
  await list.find("marrow");
  await list.show("i1");
  const sent = list.run("i1", "and leeks?");
  await list.show(null);
  await list.find("");
  list.releaseWaiting();
  assert.equal(await sent, null);
  void list.run("i1", "and leeks?");
  assert.equal(list.release()[0]!.item, undefined);
});

test("a found task goes to the next agent as it was: open, with the reply that waited", async () => {
  const seed = [{ text: "marrow", state: "archived" as const, sessionId: "s9" }];
  const first = withBox(seed, "loading");
  await first.list.start();
  await first.list.find("marrow");
  await first.list.show("i1");
  void first.list.run("i1", "and leeks?");
  const open = first.list.openItem();
  const [held] = first.list.release();
  first.list.dispose();

  for (const reply of [false, true]) {
    const next = withBox(seed);
    await next.list.start();
    void next.list.show("i1", open!);
    await settle();
    assert.equal(next.list.getSnapshot().open, "i1");
    assert.equal(itemOf(next.list.getSnapshot(), "i1")?.text, "marrow");
    assert.deepEqual(next.list.getSnapshot().items, [], "opening it doesn't put it back on the list");
    if (!reply) continue;
    next.list.take(held!);
    await settle();
    assert.deepEqual([next.prompts(), next.items[0]!.state, first.back], [["and leeks?"], "open", []]);
  }
  // The same when it was closed, and no longer found, before the agent went.
  const closed = withBox(seed, "loading");
  await closed.list.start();
  await closed.list.find("marrow");
  await closed.list.show("i1");
  void closed.list.run("i1", "and leeks?");
  await closed.list.show(null);
  await closed.list.find("");
  assert.equal(closed.list.openItem(), null);
  const [waited] = closed.list.release();
  const after = withBox(seed);
  await after.list.start();
  after.list.take(waited!);
  await settle();
  assert.deepEqual([after.prompts(), closed.back], [["and leeks?"], []]);
  // Put back on the list meanwhile, it's the list's own that counts.
  const later = withBox([{ text: "marrow, again", sessionId: "s9" }]);
  await later.list.start();
  await later.list.show("i1", open!);
  assert.equal(later.list.getSnapshot().visiting, null);
  assert.equal(itemOf(later.list.getSnapshot(), "i1")?.text, "marrow, again");
});

test("deleting a found task takes it out of what's found, and closes it", async () => {
  const { list, items } = fakeAgent([walden]);
  await list.start();
  await list.find("Walden");
  await list.show("i1");
  assert.equal(await list.remove("i1"), true);
  assert.deepEqual(items, []);
  assert.deepEqual(list.getSnapshot().found, []);
  assert.equal(list.getSnapshot().open, null);
});

test("undo wins over the task leaving the list at the same moment", async () => {
  const { list, items } = fakeAgent([{ text: "a" }]);
  await list.start();
  await list.tick("i1", true);
  await Promise.all([list.tick("i1", false), list.archive("i1")]);
  assert.equal(items[0]!.state, "open");
  assert.deepEqual(names(list.getSnapshot().items!), ["a"]);
});

test("a task that went back on the list while it was being found isn't in both places", async () => {
  const { list } = fakeAgent([walden]);
  await list.start();
  await list.find("Walden");
  const late = list.find("Walden");
  await list.tick("i1", false);
  await late;
  const { items, found } = list.getSnapshot();
  assert.deepEqual([names(items!), names(found)], [[walden.text], []]);
});

test("only completed tasks count as found, whatever the agent answers", async () => {
  const { list, items } = fakeAgent([walden, { text: "Walden again" }]);
  await list.start();
  items[1]!.state = "archived";
  const finding = list.find("Walden");
  await Promise.resolve();
  await finding;
  assert.deepEqual(names(list.getSnapshot().found), [walden.text], "the other one is on this window's list");
});

test("deleting a task while another search is out doesn't lose that search", async () => {
  const { list, sent } = fakeAgent([walden, { ...walden, text: "Pottery class" }]);
  await list.start();
  await list.find("Walden");
  const removing = list.remove("i1");
  // Asked for just before the delete is done.
  const push = sent.push.bind(sent);
  let finding: Promise<void> | undefined;
  sent.push = message => {
    const length = push(message);
    if (message.params?.action === "remove") finding = list.find("Pottery");
    return length;
  };
  assert.equal(await removing, true);
  await finding;
  await settle();
  const { found, foundFor } = list.getSnapshot();
  assert.deepEqual([names(found), foundFor], [["Pottery class"], "Pottery"]);
});

// What was sent to which AI, by the number of its choice.
const sentTo = (sent: Message[]) => sent.filter(m => m.method === "session/prompt").map(m => [m.params.prompt[0].text, m.params.choice]);

test("from the moment another AI is chosen, what's sent waits for that one", async () => {
  const answer = Promise.withResolvers<boolean>();
  const { list, sent, finish } = withBox([{ text: "one" }, { text: "old task", sessionId: "s9" }, { text: "three" }], "ready", [], () => answer.promise);
  await list.start();
  void list.run("i1");
  await settle();
  list.settingUp("local");
  // A new task, a reply in an old one, and a reply to the one Skink is on.
  void list.run("i3");
  void list.run("i2", "private");
  list.sendNext("i1", "private too");
  finish("One.");
  await settle();
  assert.deepEqual(sentTo(sent), [["one", 0]]);
  assert.deepEqual([...list.getSnapshot().modelWaiting].sort(), ["i1", "i2", "i3"], "each says what it waits for");
  // As the shell does it once the choice is complete.
  list.chose(1);
  list.setModelState("ready");
  answer.resolve(true);
  for (let i = 0; i < 3; i++) {
    await settle();
    finish("ok");
  }
  await settle();
  assert.deepEqual(sentTo(sent).slice(1).sort(), [["private too", 1], ["private", 1], ["three", 1]].sort());
  assert.deepEqual(list.getSnapshot().modelWaiting, []);
});

test("choosing this computer's AI holds what was in the line for the one before", async () => {
  const { list, sent, finish } = withBox([{ text: "one" }, { text: "two" }], "ready", [], () => new Promise(() => {}));
  await list.start();
  void list.run("i1");
  void list.run("i2");
  await settle();
  list.sendNext("i1", "more");
  list.settingUp("local");
  finish("One.");
  await settle();
  assert.deepEqual(sentTo(sent), [["one", 0]]);
  list.chose(1);
  list.setModelState("ready");
  await settle();
  finish("ok");
  await settle();
  finish("ok");
  await settle();
  assert.deepEqual(sentTo(sent).slice(1).sort(), [["more", 1], ["two", 1]]);
});

test("what was in the line for this computer's AI never goes to an online one chosen since", async () => {
  const { list, sent, finish } = withBox([{ text: "one" }, { text: "two" }], "ready", [], () => new Promise(() => {}));
  await list.start();
  void list.run("i1");
  void list.run("i2");
  await settle();
  list.sendNext("i1", "more");
  list.settingUp("otari");
  finish("ok");
  for (let i = 0; i < 2; i++) {
    await settle();
    finish("ok");
  }
  await settle();
  assert.deepEqual(sentTo(sent).slice(1).sort(), [["more", 0], ["two", 0]], "they don't have to wait for it either");
});

test("a change of AI that comes to nothing sends nothing to the one before by itself", async () => {
  const answer = Promise.withResolvers<boolean>();
  const { list, sent, finish, back } = withBox([{ text: "one" }, { text: "two" }, { text: "three" }], "ready", [], () => answer.promise);
  await list.start();
  void list.run("i1");
  await settle();
  void list.run("i3");
  list.settingUp("local");
  const reply = list.run("i2", "private");
  list.sendNext("i1", "private too");
  await settle();
  // Cancelled: the shell says so, and then the question is answered with a no.
  list.stayed();
  answer.resolve(false);
  finish("One.");
  await settle();
  assert.equal(await reply, null, "its box keeps the words");
  assert.deepEqual(back, [["i1", "private too", false]]);
  assert.deepEqual(sentTo(sent), [["one", 0]]);
  const { modelWaiting, queued, next, runErrors } = list.getSnapshot();
  assert.deepEqual([modelWaiting, queued, next], [[], [], {}]);
  assert.deepEqual(Object.keys(runErrors).sort(), ["i2", "i3"], "each says it wasn't started");
  // Sent again, it's for the AI that's still there.
  void list.run("i2", "private");
  await settle();
  assert.deepEqual(sentTo(sent).at(-1), ["private", 0]);
});

test("a change of AI that failed still holds what's sent while the question is up", async () => {
  const { list, sent } = withBox([{ text: "one" }], "ready", [], () => new Promise(() => {}));
  await list.start();
  list.settingUp("otari");
  void list.run("i1");
  await settle();
  // The question is back up with the reason, and then it's tried again.
  list.settingUp("otari");
  await settle();
  assert.deepEqual(sentTo(sent), []);
  list.chose(2);
  list.setModelState("ready");
  await settle();
  assert.deepEqual(sentTo(sent), [["one", 2]]);
});

test("a task still in the line when this computer's AI is chosen keeps the reply written to it", async () => {
  const { list, sent, finish, back } = withBox([{ text: "one" }, { text: "two" }], "ready", [], () => new Promise(() => {}));
  await list.start();
  void list.run("i1");
  void list.run("i2");
  list.sendNext("i2", "and this");
  await settle();
  list.settingUp("local");
  finish("One.");
  await settle();
  assert.deepEqual([list.getSnapshot().modelWaiting, list.getSnapshot().next.i2?.text], [["i2"], "and this"]);
  list.chose(1);
  list.setModelState("ready");
  await settle();
  finish("Two.");
  await settle();
  finish("ok");
  await settle();
  assert.deepEqual([sentTo(sent), back], [[["one", 0], ["two", 1], ["and this", 1]], []]);
});

test("a task that waits for the first AI to load goes on waiting when a change of AI is cancelled", async () => {
  const { list, sent } = withBox([{ text: "one" }, { text: "two" }], "loading", [], async () => false);
  await list.start();
  void list.run("i1");
  list.settingUp("otari");
  void list.run("i2");
  list.stayed();
  await settle();
  assert.deepEqual([list.getSnapshot().modelWaiting, Object.keys(list.getSnapshot().runErrors)], [["i1"], ["i2"]]);
  list.setModelState("ready");
  await settle();
  assert.deepEqual(sentTo(sent), [["one", 0]]);
});

test("a list that's gone asks nothing for a task that was still in its line", async () => {
  let asked = 0;
  const { list, finish } = withBox([{ text: "one" }, { text: "two" }], "ready", [], async () => { asked++; return false; });
  await list.start();
  void list.run("i1");
  const reply = list.run("i2", "private");
  await settle();
  list.settingUp("local");
  list.dispose();
  finish("One.");
  await settle();
  assert.deepEqual([asked, await reply], [0, null], "its box keeps the words");
});
