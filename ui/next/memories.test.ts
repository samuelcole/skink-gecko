/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { MEMORY_LIMIT, Memories, memoryLine, type MemoriesHost, type Memory } from "./memories.ts";

const said = (id: string, content = `Memory ${id}`): Memory => ({ id, content, provenance: { source: "user_turn", chat_id: "a", at: "2026-12-21T12:00:00Z", site: null }, checked: true });
const settled = () => new Promise(resolve => setTimeout(resolve, 5));

/** A stand-in for skink-memory: newest first, two to a page. Retired memories
 * keep their place, as they do there. */
function setup(change: Partial<MemoriesHost> = {}, names = ["1", "2", "3", "4", "5"]) {
  const seen = { all: names.map(id => ({ memory: said(id), shown: true })), asked: [] as unknown[][], ids: 0, replaced: new Map<string, Memory>() };
  const find = (id: string) => seen.all.find(one => one.memory.id === id);
  const host: MemoriesHost = {
    async list(query, after) {
      seen.asked.push([query, after]);
      const at = seen.all.findIndex(one => one.memory.id === after);
      const start = after === null ? 0 : at < 0 ? seen.all.length : at + 1;
      const match = (one: { memory: Memory; shown: boolean }) => one.shown && one.memory.content.includes(query);
      const rest = seen.all.slice(start).filter(match);
      return { memories: rest.slice(0, 2).map(one => one.memory), total: seen.all.filter(match).length, more: rest.length > 2 };
    },
    async edit(id, words) {
      const old = find(id);
      if (!old?.shown) return null;
      old.shown = false;
      const memory = said(`new-${++seen.ids}`, words);
      seen.all.unshift({ memory, shown: true });
      seen.replaced.set(id, memory);
      return memory;
    },
    ...change,
  };
  const memories = new Memories(host);
  const words = () => memories.getSnapshot().rows.map(row => row.draft ?? row.memory.content);
  const key = (index: number) => memories.getSnapshot().rows[index]!.key;
  return { memories, host, seen, words, key, state: () => memories.getSnapshot() };
}

test("it opens on the newest, and goes on from there", async () => {
  const { memories, words, state } = setup();
  memories.open();
  assert.equal(state().status, "reading");
  await settled();
  assert.deepEqual([words(), state().count, state().more, state().status], [["Memory 1", "Memory 2"], 5, true, "ready"]);
  await memories.more();
  await memories.more();
  assert.deepEqual([words().length, state().more], [5, false]);
});

test("the next page starts in the right place after the last row changed", async () => {
  const { memories, words, key } = setup();
  memories.open();
  await settled();
  await memories.save(key(1), "Other words");
  await memories.more();
  assert.deepEqual(words().slice(2), ["Memory 3", "Memory 4"]);
});

test("new words are shown at once, in the same row, and saved under a new id", async () => {
  let answer = (_: Memory | null) => {};
  const { memories, state, key } = setup({ edit: () => new Promise(resolve => { answer = resolve; }) });
  memories.open();
  await settled();
  const row = key(1);
  memories.edit(row);
  const saving = memories.save(row, "  Other words ");
  assert.deepEqual([state().rows[1]!.draft, state().rows[1]!.busy, state().rows[1]!.editing], ["  Other words ", true, false]);
  answer({ ...said("9", "  Other words "), checked: undefined });
  await saving;
  assert.deepEqual([state().rows[1]!.key, state().rows[1]!.memory.id, state().rows[1]!.busy], [row, "9", false]);
});

test("a save that fails keeps what was typed, to try again", async () => {
  const asked: string[] = [];
  let works = false;
  const { memories, state, key } = setup({
    async edit(id, words) {
      asked.push(id);
      if (!works) throw new Error("no");
      return said("9", words);
    },
  });
  memories.open();
  await settled();
  await memories.save(key(0), "Other words");
  const row = state().rows[0]!;
  assert.deepEqual([row.draft, row.editing, row.busy, row.note], ["Other words", true, false, "Skink couldn’t save this. Try again."]);
  works = true;
  await memories.save(key(0), "Other words");
  assert.deepEqual([asked, state().rows[0]!.memory.id, state().rows[0]!.note], [["1", "1"], "9", ""]);
});

test("after a save that failed, Cancel brings the old words back", async () => {
  const { memories, state, key, words } = setup({ edit: async () => { throw new Error("no"); } });
  memories.open();
  await settled();
  await memories.save(key(0), "Other words");
  memories.edit(key(0), false);
  assert.deepEqual([words()[0], state().rows[0]!.editing, state().rows[0]!.note], ["Memory 1", false, ""]);
});

test("nothing is sent for no words, the same words or too many", async () => {
  const { memories, state, key } = setup({ edit: async () => assert.fail("sent") });
  memories.open();
  await settled();
  for (const words of ["", "  ", "Memory 1"]) {
    memories.edit(key(0));
    await memories.save(key(0), words);
    assert.deepEqual([state().rows[0]!.memory.content, state().rows[0]!.editing], ["Memory 1", false]);
  }
  memories.edit(key(0));
  await memories.save(key(0), "x".repeat(MEMORY_LIMIT + 1));
  assert.ok(state().rows[0]!.editing && state().rows[0]!.note.startsWith("That’s too long."));
});

test("a longer memory is shown whole, and stays as it was until new words fit", async () => {
  const { memories, words, state, key, seen } = setup();
  const long = "x".repeat(MEMORY_LIMIT + 500);
  seen.all[0]!.memory.content = long;
  memories.open();
  await settled();
  assert.equal(words()[0], long);
  memories.edit(key(0));
  await memories.save(key(0), `${long}y`);
  assert.ok(state().rows[0]!.note.startsWith("That’s too long. 1,000 characters"));
  memories.edit(key(0), false);
  assert.deepEqual([words()[0], seen.all[0]!.shown], [long, true]);
});

test("characters are counted as skink-memory counts them", async () => {
  const { memories, state, key } = setup();
  memories.open();
  await settled();
  await memories.save(key(0), "🦎".repeat(MEMORY_LIMIT));
  assert.equal(state().rows[0]!.note, "");
});

test("unsaved words come back when many newer memories have the old words too", async () => {
  const { memories, words, key } = setup({}, ["14", "13", "12", "11", "1"]);
  memories.open();
  await settled();
  await memories.more();
  await memories.more();
  memories.edit(key(4));
  memories.type(key(4), "Not saved yet");
  memories.close();
  memories.open();
  await settled();
  assert.ok(words().includes("Not saved yet"), words().join());
});

test("unsaved words wait when nobody can say whether their memory is still there", async () => {
  let fails = false;
  const all = [said("1"), said("2")];
  const { memories, words, key } = setup({
    list: async query => {
      if (fails && query) throw new Error("away");
      const found = all.filter(one => one.content.includes(query));
      return { memories: found, total: found.length, more: false };
    },
  });
  memories.open();
  await settled();
  memories.edit(key(0));
  memories.type(key(0), "Not saved yet");
  memories.close();
  fails = true;
  memories.open();
  await settled();
  assert.ok(!words().includes("Not saved yet"));
  memories.close();
  fails = false;
  memories.open();
  await settled();
  assert.ok(words().includes("Not saved yet"), words().join());
});

test("looking for something else keeps an edit, and what was typed", async () => {
  const { memories, state, words, key } = setup();
  memories.open();
  await settled();
  const row = key(1);
  memories.edit(row);
  memories.type(row, "Half a sentence");
  memories.search("Memory 4");
  await settled();
  assert.deepEqual(words(), ["Half a sentence", "Memory 4"]);
  assert.deepEqual([state().rows[0]!.key, state().rows[0]!.editing], [row, true]);
  memories.search("");
  await settled();
  assert.deepEqual(words(), ["Memory 1", "Half a sentence"], "in its place, once");
  await memories.more();
  assert.equal(new Set(state().rows.map(one => one.memory.id)).size, state().rows.length);
});

test("cancelling an edit removes a row kept only for the draft", async () => {
  const { memories, words, key } = setup();
  memories.open();
  await settled();
  const row = key(1);
  memories.edit(row);
  memories.search("Memory 4");
  await settled();
  memories.edit(row, false);
  await settled();
  assert.deepEqual(words(), ["Memory 4"]);
});

test("cancel keeps the same Edit button when the search still matches", async () => {
  const { memories, key } = setup();
  memories.open();
  await settled();
  memories.search("Memory 2");
  await settled();
  const row = key(0);
  memories.edit(row);
  memories.edit(row, false);
  await settled();
  assert.equal(key(0), row);
});

test("cancel keeps a matching row that came with a later page", async () => {
  const { memories, key, words } = setup();
  memories.open();
  await settled();
  memories.search("Memory");
  await settled();
  await memories.more();
  const row = key(3);
  memories.edit(row);
  memories.edit(row, false);
  await settled();
  assert.deepEqual([key(3), words().length], [row, 4]);
});

test("a row that couldn't be saved can be edited again once it was", async () => {
  const { memories, host, state, key } = setup();
  memories.open();
  await settled();
  const row = key(0);
  host.edit = async () => null;
  await memories.save(row, "Other words");
  assert.ok(state().rows[0]!.stale);
  host.edit = async (_, words) => said("9", words);
  await memories.save(row, "Other words");
  memories.edit(row);
  assert.deepEqual([key(0), state().rows[0]!.editing], [row, true]);
});

test("a retry tick does not discard a slow successful retry", async () => {
  const { memories, host, state } = setup();
  const list = host.list;
  host.list = async () => null;
  memories.open();
  await settled();
  let release = () => {};
  host.list = async (...args) => {
    await new Promise<void>(resolve => { release = resolve; });
    return list(...args);
  };
  memories.retry();
  memories.retry();
  release();
  await settled();
  assert.equal(state().status, "ready");
});

test("a save that fails after another search still says so", async () => {
  let fail = () => {};
  const { memories, state, key } = setup({ edit: () => new Promise((_, reject) => { fail = () => reject(new Error("no")); }) });
  memories.open();
  await settled();
  const saving = memories.save(key(0), "Other words");
  memories.search("Memory 4");
  await settled();
  fail();
  await saving;
  const row = state().rows[0]!;
  assert.deepEqual([row.draft, row.editing, row.busy, row.note], ["Other words", true, false, "Skink couldn’t save this. Try again."]);
});

test("a memory shows once when the list is read while its new words are being saved", async () => {
  const { memories, seen, state, words, key } = setup({
    edit: async id => {
      const memory = said("new", "Reworded memory");
      seen.all.find(one => one.memory.id === id)!.shown = false;
      seen.all.unshift({ memory, shown: true });
      await new Promise<void>(resolve => { answer = resolve; }); // stored, but not answered yet
      return memory;
    },
  });
  let answer = () => {};
  memories.open();
  await settled();
  memories.edit(key(0));
  const saving = memories.save(key(0), "Reworded memory");
  memories.search("emory");
  await settled();
  answer();
  await saving;
  assert.deepEqual(words().filter(one => one === "Reworded memory"), ["Reworded memory"]);
  assert.equal(state().rows.some(row => row.busy), false);
});

test("closing during an edit, or a save that then fails, keeps the words for the next time", async () => {
  for (const act of ["edit", "save"] as const) {
    let fail = () => {};
    const { memories, state, key } = setup({ edit: () => new Promise((_, reject) => { fail = () => reject(new Error("no")); }) });
    memories.open();
    await settled();
    memories.edit(key(1));
    memories.type(key(1), "Other words");
    const saving = act === "save" ? memories.save(key(1), "Other words") : null;
    memories.close();
    assert.deepEqual(state().rows, []);
    fail();
    await saving;
    memories.open();
    await settled();
    assert.deepEqual(state().rows.map(row => [row.draft ?? row.memory.content, row.editing]), [["Memory 1", false], ["Other words", true]], act);
    memories.edit(key(1), false);
    memories.close();
    memories.open();
    await settled();
    assert.equal(state().rows[1]!.draft, null, "and only until it's cancelled");
  }
});

test("words kept for a memory that was forgotten meanwhile don't come back", async () => {
  const { memories, seen, state, key } = setup();
  memories.open();
  await settled();
  memories.edit(key(0));
  memories.type(key(0), "Memory 1 and more");
  memories.close();
  seen.all[0]!.shown = false;
  memories.open();
  await settled();
  assert.ok(!JSON.stringify(state()).includes("Memory 1"));
});

test("words for a memory that changed elsewhere stay, and Cancel lets them go", async () => {
  const { memories, seen, state, words, key } = setup();
  memories.open();
  await settled();
  seen.all[0]!.shown = false;
  await memories.save(key(0), "Other words");
  assert.deepEqual([words(), state().rows[0]!.editing], [["Other words", "Memory 2", "Memory 3"], true]);
  assert.equal(state().rows[0]!.note, "This memory has changed. Skink can’t save these words to the previous version.");
  memories.edit(key(0), false);
  assert.deepEqual(words(), ["Memory 2", "Memory 3"]);
});

test("words that were saved though the answer was lost are there with the next try", async () => {
  let lost = true;
  const { memories, host, words, key, state } = setup();
  const { edit } = host;
  let saved: Memory | null = null;
  host.edit = async (id, text) => {
    if (!lost) return saved; // the host finds what replaced it
    saved = (await edit(id, text)) as Memory | null;
    throw new Error("the service ended");
  };
  memories.open();
  await settled();
  const row = key(1);
  memories.edit(row);
  await memories.save(row, "Other words");
  assert.equal(state().rows[1]!.note, "Skink couldn’t save this. Try again.");
  // Typing on and back again changes nothing.
  memories.type(row, "Other words!");
  memories.type(row, "Other words");
  memories.search("Other");
  await settled();
  assert.equal(words().length, 2, "the saved one, and the row that's still open");
  lost = false;
  await memories.save(row, "Other words");
  const [only] = state().rows;
  assert.deepEqual([words(), only!.key, only!.memory.id, only!.draft, only!.editing, only!.note], [["Other words"], row, "new-1", null, false, ""]);
});

/** Saves "Other words" over Memory 2, and neither its answer nor what
 * replaced it can be had. `back()` ends that. */
async function unsure() {
  const all = setup();
  const { memories, host, seen, key } = all;
  const { edit } = host;
  let away = true;
  host.edit = async (id, words) => {
    const memory = await edit(id, words);
    if (away) return "unsure";
    // As the host does: what replaced it, if that has these words.
    const next = seen.replaced.get(id);
    return memory ?? (next?.content === words && find(next.id) ? next : null);
  };
  const find = (id: string) => seen.all.some(one => one.shown && one.memory.id === id);
  memories.open();
  await settled();
  const row = key(1);
  memories.edit(row);
  await memories.save(row, "Other words");
  const current = () => seen.all.filter(one => one.shown).map(one => one.memory.content);
  return { ...all, row, current, back: () => { away = false; } };
}

test("words typed after an answer was lost outlive the list, and are saved over the right memory", async () => {
  const { memories, state, row, current, back } = await unsure();
  assert.deepEqual([state().rows[1]!.editing, state().rows[1]!.stale], [true, false]);
  assert.equal(state().rows[1]!.note, "Skink couldn’t check whether this was saved. Try again.");
  memories.type(row, "Other words, and more");
  memories.close();
  memories.open(); // still away
  await settled();
  memories.close();
  back();
  memories.open();
  await settled();
  const kept = state().rows.find(one => one.draft !== null)!;
  assert.deepEqual([kept.draft, kept.editing, kept.memory.content], ["Other words, and more", true, "Other words"]);
  assert.equal(state().rows.filter(one => one.memory.id === kept.memory.id).length, 1);
  await memories.save(kept.key, "Other words, and more");
  assert.deepEqual(current().filter(one => one.startsWith("Other")), ["Other words, and more"]);
  assert.equal(current().length, 5, "no second copy");
});

test("trying again, in the same words or others, never makes a second copy", async () => {
  for (const words of ["Other words", "Yet others", "Memory 2"]) {
    const { memories, state, row, current, back } = await unsure();
    await memories.save(row, words); // still away
    assert.equal(state().rows.find(one => one.key === row)!.editing, true);
    back();
    await memories.save(row, words);
    const saved = state().rows.find(one => one.key === row)!;
    assert.deepEqual([saved.memory.content, saved.draft, saved.editing, saved.note], [words, null, false, ""]);
    assert.deepEqual([current().length, current().filter(one => one === words).length], [5, 1]);
  }
});

test("going back to the old words after a lost answer outlives the list too", async () => {
  const { memories, state, row, current, back } = await unsure();
  memories.type(row, "Memory 2");
  memories.close();
  back();
  memories.open();
  await settled();
  const kept = state().rows.find(one => one.draft !== null)!;
  assert.deepEqual([kept.draft, kept.memory.content], ["Memory 2", "Other words"]);
  await memories.save(kept.key, "Memory 2");
  assert.deepEqual([current().length, current().includes("Other words")], [5, false]);
});

test("a try that can't even be sent doesn't make an unknown save a failed one", async () => {
  const { memories, host, state, row } = await unsure();
  const note = () => state().rows.find(one => one.key === row)!.note;
  const before = note();
  host.edit = async () => { throw new Error("no agent"); };
  await memories.save(row, "Other words");
  assert.equal(note(), before);
});

test("a save that is only made when the list opens again shows once", async () => {
  const { memories, host, state, key, seen } = setup();
  const { edit } = host;
  host.edit = async () => "unsure"; // it never got there
  memories.open();
  await settled();
  const row = key(1);
  memories.edit(row);
  await memories.save(row, "Other words");
  memories.type(row, "Other words, and more");
  memories.close();
  host.edit = edit;
  memories.open();
  await settled();
  assert.deepEqual(state().rows.map(one => one.memory.content), ["Other words", "Memory 1"]);
  assert.equal(state().rows[0]!.draft, "Other words, and more");
  assert.equal(seen.all.filter(one => one.shown).length, 5);
});

test("cancelling when it isn't known shows what is remembered", async () => {
  const { memories, words, row, back } = await unsure();
  back();
  memories.edit(row, false);
  await settled();
  assert.deepEqual([words().includes("Other words"), words().includes("Memory 2")], [true, false]);
});

test("words kept after a lost answer go when the memory was forgotten since", async () => {
  const { memories, state, seen, row, back } = await unsure();
  memories.type(row, "Other words, and more");
  memories.close();
  seen.all[0]!.shown = false;
  back();
  memories.open();
  await settled();
  assert.ok(!JSON.stringify(state()).includes("Other words"));
});

test("a save that turns out to be another row's memory leaves the words being typed there", async () => {
  const { memories, host, seen, state, key } = setup();
  memories.open();
  await settled();
  const [first, second] = [key(0), key(1)];
  memories.edit(first);
  memories.type(first, "half a correction");
  host.edit = async () => seen.all[0]!.memory;
  await memories.save(second, "Memory 1");
  assert.ok(!state().rows.some(row => row.key === second));
  assert.equal(state().rows.find(row => row.key === first)!.draft, "half a correction");
});

test("the same words that were said in a task aren't taken for the saved ones", async () => {
  const { memories, state, key, seen } = setup({ edit: async () => { throw new Error("no answer"); } });
  seen.all.push({ memory: said("6", "Other words"), shown: true });
  memories.open();
  await settled();
  memories.edit(key(1));
  await memories.save(key(1), "Other words");
  assert.deepEqual([state().rows[1]!.memory.id, state().rows[1]!.note], ["2", "Skink couldn’t save this. Try again."]);
});

test("a save that failed isn't taken for another memory with the same words", async () => {
  const { memories, state, key, seen } = setup({ edit: async () => { throw new Error("no answer"); } });
  const other = said("6", "Other words");
  other.provenance = { ...other.provenance!, chat_id: "settings" };
  seen.all.push({ memory: other, shown: true });
  memories.open();
  await settled();
  memories.edit(key(1));
  await memories.save(key(1), "Other words");
  assert.deepEqual([state().rows[1]!.memory.id, state().rows[1]!.note], ["2", "Skink couldn’t save this. Try again."]);
});

test("a failed retry cannot take a later correction or its draft", async () => {
  let lost = true;
  const { memories, seen, state, key } = setup({ edit: async () => {
    if (lost) throw new Error("no answer");
    return null;
  } });
  memories.open();
  await settled();
  const row = key(1);
  memories.edit(row);
  await memories.save(row, "cedar");
  const other = seen.all[0]!.memory;
  other.content = "cedar";
  other.provenance = { ...other.provenance!, chat_id: "settings", at: new Date().toISOString() };
  memories.edit(key(0));
  memories.type(key(0), "a second correction");
  seen.all[1]!.shown = false;
  lost = false;
  await memories.save(row, "cedar");
  assert.ok(state().rows.some(one => one.stale));
  assert.ok(state().rows.some(one => one.draft === "a second correction"));
});

test("a stale save cannot take a different row with the same words", async () => {
  const { memories, state, seen, key } = setup();
  const other = seen.all[0]!.memory;
  other.provenance = { ...other.provenance!, chat_id: "settings" };
  memories.open();
  await settled();
  memories.edit(key(0));
  memories.type(key(0), "Still typing");
  seen.all[1]!.shown = false;
  await memories.save(key(1), other.content);
  assert.ok(state().rows.some(row => row.stale));
  assert.ok(state().rows.some(row => row.draft === "Still typing"));
});

test("an answer that comes after the list closed brings nothing back", async () => {
  let answer = () => {};
  const wait = new Promise<void>(resolve => { answer = resolve; });
  const { memories, state, key } = setup({ edit: async () => (await wait, said("9", "Other words")) });
  memories.open();
  await settled();
  const saving = memories.save(key(0), "Other words");
  memories.close();
  answer();
  await saving;
  assert.deepEqual([state().rows, state().open], [[], false]);
});

test("typing quickly asks for the first and the last, and shows the last", async () => {
  const { memories, seen, words, state } = setup();
  memories.open();
  await settled();
  seen.asked.length = 0;
  for (const query of ["M", "Memory", "Memory 4"]) memories.search(query);
  await settled();
  assert.deepEqual(seen.asked, [["M", null], ["Memory 4", null]]);
  assert.deepEqual([words(), state().count], [["Memory 4"], 5]);
});

test("closing while it's read leaves it closed", async () => {
  const { memories, state } = setup();
  memories.open();
  memories.close();
  await settled();
  assert.deepEqual([state().open, state().rows, state().count], [false, [], 5]);
  memories.open();
  await settled();
  assert.equal(state().rows.length, 2);
});

test("opening it again while the last reading is still under way reads it", async () => {
  const { memories, state } = setup();
  memories.open();
  memories.close();
  memories.open();
  await settled();
  assert.deepEqual([state().status, state().rows.length], ["ready", 2]);
});

test("without an AI there's no list, and it comes when there is one", async () => {
  let running = false;
  const { memories, state } = setup({ list: async () => (running ? { memories: [said("1")], total: 1, more: false } : null) });
  await memories.recount();
  assert.equal(state().count, null);
  memories.open();
  await settled();
  assert.equal(state().status, "away");
  running = true;
  memories.retry();
  await settled();
  assert.deepEqual([state().status, state().rows.length], ["ready", 1]);
});

test("a count that can't be read this once leaves the last one", async () => {
  let fail = false;
  const { memories, state } = setup({ list: async () => (fail ? Promise.reject(new Error("no")) : { memories: [said("1")], total: 1, more: false }) });
  await memories.recount();
  fail = true;
  await memories.recount();
  assert.equal(state().count, 1);
});

test("pressing Save again while it's being saved sends nothing more", async () => {
  const sent: string[] = [];
  const { memories, key } = setup({ edit: async (_, words) => (sent.push(words), settled().then(() => said("9", words))) });
  memories.open();
  await settled();
  const saving = memories.save(key(0), "Other words");
  await memories.save(key(0), "Other words still");
  await saving;
  assert.deepEqual(sent, ["Other words"]);
});

test("more that can't be read says so, and can be asked for again", async () => {
  const pages = setup();
  let fail = false;
  const { memories, state, words } = setup({ list: (query, after) => (fail ? Promise.reject(new Error("no")) : pages.host.list(query, after)) });
  memories.open();
  await settled();
  fail = true;
  await memories.more();
  assert.deepEqual([words(), state().note, state().more], [["Memory 1", "Memory 2"], "Skink couldn’t show more. Try again.", true]);
  fail = false;
  await memories.more();
  assert.deepEqual([words().length, state().note], [4, ""]);
});

test("a line says where a memory is from, or that the AI in use isn't given it", () => {
  const now = new Date("2026-12-24T12:00:00Z");
  const line = (provenance: Memory["provenance"], online = "", checked?: true) => memoryLine({ id: "1", content: "", provenance, checked }, online, now);
  const at = "2026-12-11T12:00:00Z";
  const day = new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "long" });
  assert.equal(line({ source: "user_turn", chat_id: "a", at }), `You said this on ${day}`);
  assert.equal(line({ source: "user_turn", chat_id: "settings", at }), `You wrote this on ${day}`);
  assert.equal(line({ source: "observed", site: "https://gutenberg.org", at }), `From gutenberg.org, ${day}`);
  assert.equal(line({ source: "conversation", site: null, at }), `From a conversation, ${day}`);
  assert.equal(line({ source: "import", at }), `Brought in on ${day}`);
  assert.match(line({ source: "user_turn", at: "2025-12-11T12:00:00Z" }), /2025/);
  assert.equal(line(null), "");
  assert.equal(line({ source: "user_turn", at }, "Otari"), "Not brought up with an online AI");
  const correction = { ...said("7"), checked: undefined, provenance: { ...said("7").provenance!, chat_id: "settings", at } };
  assert.equal(memoryLine(correction, "Otari", now), "Not brought up with an online AI");
  assert.equal(memoryLine({ ...correction, edited: true }, "Otari", now), `You wrote this on ${day}`);
  assert.equal(line({ source: "user_turn", at }, "Otari", true), `You said this on ${day}`);
});
