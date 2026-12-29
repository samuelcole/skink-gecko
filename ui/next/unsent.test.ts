/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { UnsentWords } from "../src/agent/connection.ts";
import { putBack, together, Unsent } from "./unsent.ts";

const settle = () => new Promise(resolve => setTimeout(resolve, 5));

function fakeAgent(saved: UnsentWords | Promise<UnsentWords> = { new: "", items: {} }, refuse = false) {
  const told: [string, string | undefined][] = [];
  return {
    told,
    readUnsent: async () => await saved,
    saveUnsent: async (text: string, id?: string) => {
      told.push([text, id]);
      if (refuse) throw new Error("refused");
    },
  };
}

test("words go back before anything newer", () => {
  assert.equal(putBack("a", ""), "a");
  assert.equal(putBack("", "b"), "b");
  assert.equal(putBack("a", "b"), "a\n\nb");
  assert.deepEqual(together({ i1: "waiting", i2: "alone" }, { i1: "typed since", i3: "box" }),
    { i1: "waiting\n\ntyped since", i2: "alone", i3: "box" });
});

test("only what changed is saved, once, after a pause that typing doesn't put off", async () => {
  const unsent = new Unsent(20);
  const agent = fakeAgent({ new: "", items: { i1: "kept" } });
  await unsent.use(agent, () => {});
  unsent.keep({ new: "b", items: { i1: "kept" } });
  unsent.keep({ new: "bu", items: { i1: "kept" } });
  assert.deepEqual(agent.told, []);
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.deepEqual(agent.told, [["bu", undefined]]);
  unsent.keep({ new: "", items: { i2: "more" } });
  unsent.save();
  unsent.save();
  assert.deepEqual(agent.told.slice(1), [["", undefined], ["", "i1"], ["more", "i2"]]);
});

test("closing after a refusal saves the same words again in both boxes", async () => {
  const unsent = new Unsent();
  const agent = fakeAgent(undefined, true);
  await unsent.use(agent, () => {});
  unsent.keep({ new: "task", items: { i1: "reply" } });
  unsent.save();
  await settle();
  unsent.save(); // pagehide, without more typing
  assert.deepEqual(agent.told, [["task", undefined], ["reply", "i1"], ["task", undefined], ["reply", "i1"]]);
});

test("rendering again doesn't keep retrying a refused draft", async () => {
  const unsent = new Unsent(1);
  const agent = fakeAgent(undefined, true);
  await unsent.use(agent, () => {});
  const words = { new: "too long", items: {} };
  unsent.keep(words);
  unsent.save();
  await settle();
  unsent.keep(words);
  await settle();
  assert.equal(agent.told.length, 1);
});

test("closing sends the latest words even before the first save answers", async () => {
  const unsent = new Unsent();
  const agent = fakeAgent();
  let fail!: () => void;
  const first = new Promise<void>((_, reject) => { fail = () => reject(new Error("late refusal")); });
  await unsent.use({ ...agent, saveUnsent: text => text === "first" ? first : agent.saveUnsent(text) }, () => {});
  unsent.keep({ new: "first", items: {} });
  unsent.save();
  unsent.keep({ new: "latest", items: {} });
  unsent.save();
  assert.deepEqual(agent.told, [["latest", undefined]]);
  fail();
  await settle();
  unsent.save();
  assert.equal(agent.told.length, 1);
});

test("what was saved comes back, before what's typed while it's read", async () => {
  let answer!: (words: UnsentWords) => void;
  const unsent = new Unsent(1);
  const agent = fakeAgent(new Promise(resolve => (answer = resolve)));
  const back: UnsentWords[] = [];
  const using = unsent.use(agent, words => back.push(words));
  unsent.keep({ new: "typed", items: {} });
  unsent.save();
  await settle();
  assert.deepEqual(agent.told, [], "nothing is written over before it's known");
  answer({ new: "saved", items: { i1: "reply" } });
  await using;
  unsent.save();
  assert.deepEqual(back, [{ new: "saved", items: { i1: "reply" } }]);
  assert.deepEqual(agent.told, [["saved\n\ntyped", undefined]], "the reply isn't cleared before the box shows it");
});

test("the next agent is told what changed in between, and gives nothing back", async () => {
  const unsent = new Unsent(1);
  await unsent.use(fakeAgent(), () => {});
  const second = fakeAgent({ new: "old", items: {} });
  const using = unsent.use(second, () => assert.fail("the boxes already have it"));
  unsent.keep({ new: "", items: { i1: "typed with no agent" } });
  await using;
  unsent.save();
  assert.deepEqual(second.told, [["", undefined], ["typed with no agent", "i1"]]);
});

test("words that can't be read are never written over", async () => {
  const unsent = new Unsent(1);
  const agent = fakeAgent(Promise.reject(new Error("drafts_unreadable")));
  await unsent.use(agent, () => assert.fail("there's nothing to give back"));
  unsent.keep({ new: "typed", items: {} });
  await settle();
  assert.deepEqual(agent.told, []);
});
