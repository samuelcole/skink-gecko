/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// TaskList with an agent that takes several tasks at once: one turn for each
// chat, and anything may happen to the other chats meanwhile. The checks go by
// what reaches the agent, not by how the list keeps track.

import { test } from "node:test";
import assert from "node:assert/strict";
import { AcpClient, type Item, type LineTransport } from "../src/agent/connection.ts";
import { TaskList } from "./list.ts";

type Message = { id?: number; method: string; params: Record<string, any> };

function agent(texts: string[], askForModel?: () => Promise<boolean | string>) {
  let deliver: (line: string) => void = () => {};
  let die = () => {};
  const items = texts.map((text, i) => ({ identifier: `i${i + 1}`, created_at: "", updated_at: "", state: "open", text }) as Item);
  const turns = new Map<string, number>(); // chat -> the id of its prompt
  const prompts: Message["params"][] = [];
  const cancelled: string[] = [];
  // stops: a stopped turn ends only with end(). lists: how the list was when
  // asked, each sent only when the test calls it. places: a turn beyond them
  // waits in the agent's line, and is never said to run before its turn.
  // refuses: words that are answered with an error, before any turn. drops: words
  // on their way to it, of which nothing more is heard. past: each chat has an
  // earlier turn.
  const slow = { stops: false, lists: null as (() => void)[] | null, places: Infinity, refuses: "", refusal: { reason: "not_sent" } as Record<string, string>, refused: 0, drops: "", past: false };
  const loads: string[] = [];
  let sessions = 0;
  const out = (message: object) => deliver(JSON.stringify({ jsonrpc: "2.0", ...message }));
  const tell = (sessionId: string, status: string, more = {}) => {
    const item = items.find(other => other.sessionId === sessionId);
    if (item) Object.assign(item, { status });
    out({ method: "_skink/task", params: { sessionId, task: { identifier: "t", status, ...more } } });
  };
  function end(sessionId: string, status = "idle") {
    const id = turns.get(sessionId);
    turns.delete(sessionId);
    tell(sessionId, status);
    out({ id, result: { stopReason: status === "idle" ? "end_turn" : "cancelled" } });
  }
  /** The conversation shows it. */
  const hear = (sessionId: string, text: string) =>
    out({ method: "session/update", params: { sessionId, update: { sessionUpdate: "user_message_chunk", content: { type: "text", text } } } });
  function fail(sessionId: string) {
    const id = turns.get(sessionId);
    turns.delete(sessionId);
    tell(sessionId, "failed");
    out({ id, error: { code: -32603, message: "It broke." } });
  }
  function answer({ id, method, params }: Message): object | undefined {
    if (method === "session/new") return { sessionId: `s${++sessions}` };
    if (method === "session/load") {
      assert.ok(!turns.has(params.sessionId), "a load during the same chat's turn");
      loads.push(params.sessionId);
      if (slow.past) {
        hear(params.sessionId, "before");
        out({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Yes." } } } });
      }
      return {};
    }
    if (method === "session/prompt") {
      assert.ok(!turns.has(params.sessionId), "a second turn in one chat");
      if (slow.refuses && params.prompt[0].text === slow.refuses) {
        slow.refused++;
        out({ id, error: { code: -32000, message: "No", data: slow.refusal } });
        return undefined;
      }
      if (slow.drops && params.prompt[0].text === slow.drops) return undefined;
      turns.set(params.sessionId, id!);
      prompts.push(params);
      tell(params.sessionId, turns.size > slow.places ? "queued" : "running");
      return undefined;
    }
    if (method === "session/cancel") {
      cancelled.push(params.sessionId);
      if (turns.has(params.sessionId) && !slow.stops) end(params.sessionId, "cancelled");
      return undefined;
    }
    if (method === "skink/suggestions") return { suggestions: [] };
    if (params.action === undefined) return { items: items.filter(item => item.state !== "archived") };
    if (params.action === "add") {
      const item = { ...items[0]!, identifier: `i${items.length + 1}`, text: params.text, sessionId: undefined } as Item;
      items.push(item);
      return { item };
    }
    const item = items.find(other => other.identifier === params.id)!;
    if (params.action === "remove") {
      assert.ok(!turns.has(item.sessionId!), "a removal during its own turn");
      items.splice(items.indexOf(item), 1);
      return {};
    }
    const { action: _action, id: _id, ...change } = params;
    Object.assign(item, change);
    return { item };
  }
  const transport: LineTransport = {
    send(line) {
      const message = JSON.parse(line) as Message;
      queueMicrotask(() => {
        const result = answer(message);
        if (!result) return;
        const reply = structuredClone(result);
        if (slow.lists && message.method === "skink/items" && message.params.action === undefined) slow.lists.push(() => out({ id: message.id, result: reply }));
        else out({ id: message.id, result: reply });
      });
    },
    onLine(handler) {
      deliver = handler;
      return () => {};
    },
    onClose(handler) {
      die = handler;
      return () => {};
    },
    close() {},
  };
  const list = new TaskList(new AcpClient(transport), "/work", "ready", askForModel);
  // Set from what the agent says at `initialize`.
  list.severalTasks = true;
  return { list, items, turns, prompts, slow, cancelled, loads, tell, end, fail, hear, die: () => die(), words: () => prompts.map(params => params.prompt[0].text) };
}

const settle = () => new Promise<void>(resolve => setTimeout(resolve, 5));

test("choosing another AI stops nothing that was sent, and the next message uses it", async () => {
  for (const place of ["local", "otari"] as const) {
    const { list, tell, slow, cancelled, prompts, end } = agent(["a", "b", "c", "d"]);
    slow.places = 1;
    await list.start();
    void list.run("i1");
    void list.run("i2");
    await settle();
    list.asks(["s2"]); // the browser asks about it before the agent has it
    list.sendNext("i1", "more");
    list.settingUp(place);
    await settle();
    assert.deepEqual([cancelled, prompts.length], [[], 2], place);
    list.chose(1);
    list.setModelState("ready");
    void list.run("i3");
    tell("s2", "running");
    await settle();
    end("s1"), end("s2");
    await settle();
    assert.deepEqual(cancelled, [], place);
    assert.deepEqual(prompts.map(params => [params.prompt[0].text, params._meta?.choice ?? params.choice]).sort(),
      [["a", 0], ["b", 0], ["c", 1], ["more", 0]], place);
    end("s1"), end("s3");
  }
});

test("a reply written after another AI is chosen isn't joined to one sent before", async () => {
  const { list, prompts, end } = agent(["a"]);
  await list.start();
  void list.run("i1");
  await settle();
  list.sendNext("i1", "one");
  list.sendNext("i1", "two");
  list.settingUp("otari");
  list.sendNext("i1", "three"); // for the new one, whichever that will be
  list.chose(1);
  list.sendNext("i1", "four");
  assert.equal(list.getSnapshot().next.i1!.text, "one\n\ntwo\n\nthree\n\nfour");
  assert.deepEqual(list.unsent(), { i1: "one\n\ntwo\n\nthree\n\nfour" });
  for (let n = 0; n < 3; n++) {
    await settle();
    end("s1");
  }
  await settle();
  assert.deepEqual(prompts.map(params => [params.prompt[0].text, params._meta?.choice ?? params.choice]),
    [["a", 0], ["one\n\ntwo", 0], ["three\n\nfour", 1]]);
  assert.deepEqual(list.getSnapshot().next, {});
});

test("replies for two AIs all go back in the box in order, or only those for one that isn't used after all", async () => {
  for (const how of ["take back", "stop", "stayed"]) {
    const { list, prompts, end } = agent(["a"]);
    const back: string[] = [];
    list.returned = (_id, text) => back.push(text);
    await list.start();
    void list.run("i1");
    await settle();
    list.sendNext("i1", "one");
    list.settingUp("otari");
    list.sendNext("i1", "two");
    if (how === "take back") list.takeBack("i1");
    if (how === "stop") list.stop("i1");
    if (how === "stayed") list.stayed();
    await settle();
    assert.deepEqual(back, [how === "stayed" ? "two" : "one\n\ntwo"], how);
    end("s1");
    await settle();
    assert.deepEqual(prompts.map(params => params.prompt[0].text), how === "stayed" ? ["a", "one"] : ["a"], how);
  }
});

test("a reply for an AI that isn't used after all goes back in the box, also behind one that waits for the model", async () => {
  const { list, words, end } = agent(["a"]);
  const back: string[] = [];
  list.returned = (_id, text) => back.push(text);
  await list.start();
  void list.run("i1");
  await settle();
  list.sendNext("i1", "one");
  list.settingUp("otari");
  list.sendNext("i1", "two");
  list.setModelState("loading");
  end("s1");
  await settle();
  list.stayed();
  assert.deepEqual(back, ["two"]);
  list.setModelState("ready");
  await settle();
  end("s1");
  list.chose(1);
  await settle();
  assert.deepEqual([words(), back, list.getSnapshot().next], [["a", "one"], ["two"], {}]);
});

test("replies that never reached the agent go back in the box in order", async () => {
  const { list, slow, words, end } = agent(["a"]);
  let box = ""; // as shell.tsx does: before anything newer there
  list.returned = (_id, text, shown) => { box = shown ? box || text : box ? `${text}\n\n${box}` : text; };
  await list.start();
  void list.run("i1");
  await settle();
  list.sendNext("i1", "one");
  list.settingUp("otari");
  list.sendNext("i1", "two");
  list.chose(1);
  list.setModelState("ready");
  slow.refuses = "one";
  end("s1");
  await settle();
  assert.deepEqual([words(), box], [["a"], "one\n\ntwo"]);
});

test("a task that waits for this computer's AI is known by where it was sent, not by what's chosen now", async () => {
  const { list, slow, tell, end } = agent(["a", "b"]);
  slow.places = 1;
  await list.start();
  void list.run("i1");
  void list.run("i2");
  await settle();
  assert.deepEqual(list.getSnapshot().waitsForLocal, [], "waiting for an online AI");
  tell("s2", "queued", { local: true });
  list.settingUp("otari");
  list.chose(1);
  await list.refresh(); // the agent's own list doesn't say
  assert.deepEqual(list.getSnapshot().waitsForLocal, ["s2"]);
  tell("s2", "running");
  assert.deepEqual(list.getSnapshot().waitsForLocal, []);
  end("s1"), end("s2");
});

test("a task whose account was signed out of says so until that one is chosen again", async () => {
  const { list, slow } = agent(["a"]);
  slow.refuses = "a";
  slow.refusal = { reason: "key_refused", provider: "ChatGPT" };
  await list.start();
  await list.run("i1");
  const says = () => [list.getSnapshot().runErrors.i1, list.getSnapshot().refusals.i1];
  const signIn = ["ChatGPT needs you to sign in again.", { place: "chatgpt", server: null }];
  assert.deepEqual(says(), signIn);
  list.chose(1, "local");
  assert.deepEqual(says(), signIn, "this computer's AI was chosen");
  list.chose(2, "otari");
  assert.deepEqual(says(), signIn, "another company was chosen");
  list.chose(3, "chatgpt");
  assert.deepEqual(says(), [undefined, undefined]);
});

test("a task whose sign-in changed says so, whichever AI is chosen, until it's sent again", async () => {
  const { list, slow, end } = agent(["a"]);
  slow.refuses = "a";
  slow.refusal = { reason: "signed_out", provider: "Otari" };
  await list.start();
  await list.run("i1");
  const says = () => [list.getSnapshot().runErrors.i1, list.getSnapshot().refusals.i1];
  assert.deepEqual(says(), ["No", "changed"]); // the host's own words
  list.chose(1, "local");
  assert.deepEqual(says(), ["No", "changed"]);
  list.chose(2, "otari");
  assert.deepEqual(says(), ["No", "changed"]);
  slow.refuses = "";
  void list.again("i1");
  await settle();
  assert.deepEqual(says(), [undefined, undefined]);
  end("s1");
});

test("Stop reaches a new task whose chat the list hasn't shown yet", async () => {
  const { list, items, cancelled, prompts, slow } = agent(["a"]);
  await list.start();
  const lists: (() => void)[] = (slow.lists = []);
  void list.run("i1");
  await settle();
  void list.refresh(); // another task's, which overtakes the one with the new chat
  await settle();
  assert.equal(lists.length, 2);
  lists[0]!();
  await settle();
  assert.equal(prompts.length, 1);
  assert.equal(list.getSnapshot().items![0]!.sessionId, undefined, "the race this is about");
  list.stop("i1");
  await settle();
  assert.deepEqual(cancelled, ["s1"]);
});

test("a second task starts while the first is at work", async () => {
  const { list, words, turns } = agent(["a", "b"]);
  await list.start();
  void list.run("i1");
  void list.run("i2");
  await settle();
  assert.deepEqual(words(), ["a", "b"]);
  assert.equal(turns.size, 2);
});

test("a new task starts and opens, though the list is read again meanwhile", async () => {
  const { list, words, items } = agent(["a"]);
  await list.start();
  void list.ask("b");
  // What other tasks do reads the list too, and overtakes the new one's read.
  for (let n = 0; n < 40; n++) {
    await null;
    if (items.length === 2) void list.refresh();
  }
  await settle();
  assert.deepEqual(words(), ["b"]);
  assert.equal(list.openItem()?.identifier, "i2");
});

test("a task that waits for an answer holds nobody up", async () => {
  const { list, words, items, tell, end } = agent(["a", "b"]);
  await list.start();
  void list.run("i1");
  await settle();
  tell(items[0]!.sessionId!, "waiting");
  const two = list.run("i2");
  await settle();
  assert.deepEqual(words(), ["a", "b"]);
  end(items[1]!.sessionId!);
  assert.equal(await two, true);
  await settle();
  assert.deepEqual(list.getSnapshot().items!.map(item => item.status), ["waiting", "idle"]);
});

test("Stop ends one task and leaves the other at work", async () => {
  const { list, items, turns, cancelled } = agent(["a", "b"]);
  await list.start();
  void list.run("i1");
  void list.run("i2");
  await settle();
  const [one, two] = items.map(item => item.sessionId!);
  list.stop("i1");
  await settle();
  assert.deepEqual(cancelled, [one]);
  assert.deepEqual([...turns.keys()], [two]);
});

test("a task that is still stopping keeps no other from starting or finishing", async () => {
  const { list, words, turns, slow, end } = agent(["a", "b", "c"]);
  await list.start();
  slow.stops = true;
  void list.run("i1");
  void list.run("i2");
  await settle();
  list.stop("i1");
  void list.run("i3");
  await settle();
  assert.deepEqual(words(), ["a", "b", "c"]);
  end("s2");
  await settle();
  // Its answer is there to be seen, as after any other turn.
  assert.deepEqual(list.getSnapshot().unseen, ["i2"]);
  end("s1", "cancelled");
  await settle();
  assert.deepEqual([...turns.keys()], ["s3"]);
  assert.deepEqual(list.getSnapshot().unseen, ["i2"]);
});

test("deleting a task doesn't wait for another one", async () => {
  const { list, items, turns } = agent(["a", "b"]);
  await list.start();
  void list.run("i1");
  await settle();
  const removed = await Promise.race([list.remove("i2"), settle().then(() => "still waiting")]);
  assert.equal(removed, true);
  assert.deepEqual(items.map(item => item.identifier), ["i1"]);
  assert.equal(turns.size, 1);
});

test("words written to a busy task follow its own turn, not another's", async () => {
  const { list, items, words, prompts, end } = agent(["a", "b"]);
  await list.start();
  void list.run("i1");
  void list.run("i2");
  await settle();
  list.sendNext("i1", "more for a");
  const [one, two] = items.map(item => item.sessionId!);
  end(two!);
  await settle();
  assert.deepEqual(words(), ["a", "b"], "a is still at work");
  end(one!);
  await settle();
  assert.deepEqual(words(), ["a", "b", "more for a"]);
  assert.equal(prompts[2]!.sessionId, one);
});

test("a task the agent has in its line says so, and isn't sent twice", async () => {
  const { list, items, tell, words } = agent(["a"]);
  await list.start();
  void list.run("i1", "more");
  await settle();
  tell(items[0]!.sessionId!, "queued");
  assert.equal(list.getSnapshot().items![0]!.status, "queued");
  assert.deepEqual([list.getSnapshot().running, list.unsent()], [["i1"], {}]);
  assert.equal(await list.run("i1"), null);
  assert.deepEqual(words(), ["more"]);
});

test("a reply that closes a question goes ahead, and only in its own task", async () => {
  const { list, items, prompts, tell, end, words } = agent(["a", "b"]);
  await list.start();
  void list.run("i1");
  void list.run("i2");
  await settle();
  const [one, two] = items.map(item => item.sessionId!);
  tell(one!, "waiting");
  list.sendNext("i1", "the blue one", { closes: true });
  list.sendNext("i2", "and this");
  assert.deepEqual(Object.values(list.getSnapshot().next).map(({ first }) => first), [true, true], "each is next in its own task");
  end(two!);
  await settle();
  assert.deepEqual(words(), ["a", "b", "and this"]);
  end(one!);
  await settle();
  assert.deepEqual(words(), ["a", "b", "and this", "the blue one"]);
  assert.deepEqual(prompts.map(params => params.reply ?? false), [false, false, false, true]);
});

test("going back to a task that's been opened doesn't load it again", async () => {
  const { list, items, end, loads } = agent(["a", "b"]);
  await list.start();
  for (const id of ["i1", "i2", "i1"]) {
    const ran = list.run(id, "go");
    await settle();
    end(items.find(item => item.identifier === id)!.sessionId!);
    assert.equal(await ran, true);
  }
  assert.deepEqual(loads, []);
});

test("one task failing or stopping leaves what the other says alone", async () => {
  const { list, items, turns, end } = agent(["a", "b"]);
  await list.start();
  void list.run("i1", "one");
  void list.run("i2", "two");
  await settle();
  assert.deepEqual(list.getSnapshot().running, ["i1", "i2"]);
  list.stop("i1");
  await settle();
  assert.deepEqual([list.getSnapshot().running, list.getSnapshot().runErrors], [["i2"], {}]);
  assert.deepEqual([...turns.keys()], [items[1]!.sessionId]);
  end(items[1]!.sessionId!);
  await settle();
  assert.deepEqual([list.getSnapshot().running, list.getSnapshot().unseen], [[], ["i2"]]);
});

test("two tasks the browser asks about each wait for their own answer", async () => {
  const { list, items, end } = agent(["a", "b"]);
  await list.start();
  void list.run("i1", "one");
  void list.run("i2", "two");
  await settle();
  const [one, two] = items.map(item => item.sessionId!);
  const statuses = () => list.getSnapshot().items!.map(({ status }) => status);
  const was = statuses();
  list.asks([one!]);
  list.asks([one!, two!]);
  assert.deepEqual(statuses(), ["waiting", "waiting"]);
  assert.deepEqual(Object.entries(list.getSnapshot().asking).map(([id, { text }]) => [id, text]), [["i1", "one"], ["i2", "two"]]);
  list.asks([two!]);
  assert.deepEqual(statuses(), [was[0], "waiting"], "the other one still asks");
  end(one!);
  await settle();
  assert.deepEqual(Object.keys(list.getSnapshot().asking), ["i2"]);
});

test("closing one task's page withdraws only what that task was handed back", async () => {
  for (const closed of ["i1", "i2"]) {
    const { list, items, prompts, cancelled, end } = agent(["a", "b"]);
    Object.assign(items[0]!, { sessionId: "p1" });
    Object.assign(items[1]!, { sessionId: "p2" });
    await list.start();
    void list.handBack("i1");
    void list.handBack("i2");
    await settle();
    assert.equal(prompts.length, 2);
    list.closedPage(closed);
    await settle();
    assert.deepEqual(cancelled, [], "the window stops the work, and only the closed one's");
    list.stop("i1"), list.stop("i2");
    await settle();
    // Sent again, the closed one has no page to go on with. The other has.
    void list.again("i1");
    void list.again("i2");
    await settle();
    const handed = prompts.slice(2).filter(params => params.handBack || params._meta?.skinkHandBack).map(params => params.sessionId);
    assert.deepEqual(handed, [closed === "i1" ? "p2" : "p1"], closed);
    end("p1"), end("p2");
  }
});

test("a hand-back that hasn't gone out yet isn't sent once its page is closed, and the other one is", async () => {
  const { list, items, prompts } = agent(["a", "b"]);
  Object.assign(items[0]!, { sessionId: "p1" });
  Object.assign(items[1]!, { sessionId: "p2" });
  await list.start();
  void list.handBack("i1"); // both still open their conversation
  void list.handBack("i2");
  list.closedPage("i1");
  await settle();
  assert.deepEqual(prompts.map(params => params.sessionId), ["p2"]);
});

/** A hand-back that waits for the model, with a reply for this AI and one for the next. */
async function twoReplies(askForModel?: () => Promise<boolean | string>) {
  const it = agent(["a"], askForModel);
  Object.assign(it.items[0]!, { sessionId: "p1" });
  await it.list.start();
  let box = ""; // as shell.tsx does: before anything newer there
  it.list.returned = (_id, text, shown) => { box = shown ? box || text : box ? `${text}\n\n${box}` : text; };
  it.list.setModelState("loading");
  return { ...it, box: () => box, reply() {
    it.list.sendNext("i1", "one");
    it.list.settingUp("otari");
    it.list.sendNext("i1", "two");
  } };
}
const sentTo = (prompts: Message["params"][]) => prompts.map(params => [params.prompt[0].text, params._meta?.choice ?? params.choice]);

test("closing the page keeps every reply behind its hand-back, for each AI", async () => {
  const { list, prompts, end, box, reply } = await twoReplies();
  void list.handBack("i1");
  reply();
  list.closedPage("i1");
  list.chose(1);
  list.setModelState("ready");
  for (let n = 0; n < 3; n++) {
    await settle();
    if (prompts.length > n) end("p1");
  }
  await settle();
  assert.deepEqual([sentTo(prompts), box()], [[["one", 0], ["two", 1]], ""]);
});

test("a reply for an AI that isn't used after all goes back in the box, also behind one that took a hand-back's place", async () => {
  const { list, prompts, end, box, reply } = await twoReplies();
  void list.handBack("i1");
  reply();
  list.closedPage("i1");
  list.stayed();
  assert.equal(box(), "two");
  list.setModelState("ready");
  await settle();
  end("p1");
  await settle();
  list.chose(1);
  await settle();
  assert.deepEqual([sentTo(prompts), box(), list.getSnapshot().next], [[["one", 0]], "two", {}]);
});

test("replies that never reached the agent go back in the box in order, once the page they followed is closed", async () => {
  const { list, turns, prompts, slow, box, reply } = await twoReplies();
  slow.refuses = "one";
  void list.handBack("i1");
  reply();
  list.closedPage("i1");
  list.chose(1);
  list.setModelState("ready");
  await settle();
  await settle();
  assert.deepEqual([box(), prompts.length, turns.size, slow.refused], ["one\n\ntwo", 0, 0, 1]);
});

test("a reply written while another AI is set up goes back in the box if that's cancelled, also once the page is closed", async () => {
  const answer = Promise.withResolvers<boolean>();
  let asked = 0;
  const { list, prompts, box } = await twoReplies(() => { asked++; return answer.promise; });
  void list.handBack("i1");
  list.settingUp("otari");
  list.sendNext("i1", "one");
  list.closedPage("i1");
  await settle();
  assert.deepEqual([box(), list.getSnapshot().modelWaiting, asked], ["", ["i1"], 1], "it waits for the answer, asked for once");
  // Cancelled: the shell says so, and then the question is answered with a no.
  list.stayed();
  answer.resolve(false);
  await settle();
  list.setModelState("ready");
  await settle();
  list.chose(1);
  await settle();
  const { modelWaiting, next } = list.getSnapshot();
  assert.deepEqual([sentTo(prompts), box(), modelWaiting, next], [[], "one", [], {}]);
});

test("a reply the conversation has isn't put in the box with the one after it", async () => {
  const { list, prompts, fail, hear, box, reply } = await twoReplies();
  void list.handBack("i1");
  reply();
  list.closedPage("i1");
  list.chose(1);
  list.setModelState("ready");
  await settle();
  hear("p1", "one");
  fail("p1");
  await settle();
  assert.deepEqual([sentTo(prompts), box()], [[["one", 0]], "two"]);
});

test("unsent replies go back in the box in order from the list of a new agent too", async () => {
  const old = await twoReplies();
  void old.list.handBack("i1");
  old.reply();
  old.list.closedPage("i1");
  old.list.chose(1);
  const now = await twoReplies();
  now.list.returned = old.list.returned; // the same boxes
  now.slow.refuses = "one";
  for (const entry of old.list.release()) now.list.take(entry);
  now.list.setModelState("ready");
  await settle();
  await settle();
  assert.deepEqual([old.box(), now.prompts.length, now.slow.refused], ["one\n\ntwo", 0, 1]);
});

test("a reply the conversation doesn't have is kept, before the one behind it, however its turn went wrong", async () => {
  for (const how of ["page closed", "sent from the box"]) {
    for (const wrong of ["agent gone", "turn failed"]) {
      for (const had of [false, true]) {
        const { list, prompts, slow, hear, fail, die, box, reply } = await twoReplies();
        const what = `${how}, ${wrong}, ${had ? "shown" : "not shown"}`;
        slow.past = true;
        if (wrong === "agent gone" && !had) slow.drops = "one";
        if (how === "page closed") {
          void list.handBack("i1");
          reply();
          list.closedPage("i1");
        } else {
          // As shell.tsx does with what's sent from the box.
          void list.run("i1", "one").then(sent => { if (!sent) list.returned!("i1", "one", sent === false); });
          list.settingUp("otari");
          list.sendNext("i1", "two");
        }
        list.chose(1);
        list.setModelState("ready");
        await settle();
        if (had) hear("p1", "one");
        if (wrong === "agent gone") die();
        else fail("p1");
        await settle();
        // Once the conversation has it, Try again sends it: the box doesn't need it.
        assert.deepEqual([box(), list.getSnapshot().next], [had ? "two" : "one\n\ntwo", {}], what);
        assert.equal(prompts.length, slow.drops ? 0 : 1, what);
      }
    }
  }
});
