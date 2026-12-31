/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { Memories, memoryLine } from "./memories.ts";
import type { MemoryPage } from "../src/wire/client.ts";

function page(id: string, more = false): MemoryPage {
  return { memories: [{ id, content: id }], more, total: more ? 2 : 1 };
}

test("a page continues the same search after the last ID, only once", async () => {
  const calls: unknown[] = [];
  const list = new Memories({ list: async (query, after) => {
    calls.push([query, after]);
    return after ? page("second") : page("first", true);
  }});
  await list.open();
  await list.search(" lamp ");
  await Promise.all([list.more(), list.more()]);
  assert.deepEqual(calls, [["", null], ["lamp", null], ["lamp", "first"]]);
  assert.deepEqual(list.getSnapshot().rows.map(row => row.id), ["first", "second"]);
  assert.equal(list.getSnapshot().more, false);
});

test("an old page cannot join a new search or repopulate a closed list", async () => {
  let finish!: (result: MemoryPage) => void;
  const list = new Memories({ list: async (query, after) => after || query === "later"
    ? new Promise<MemoryPage>(resolve => { finish = resolve; }) : page(query || "initial", true) });
  await list.open();
  const old = list.more();
  const fresh = list.search("new");
  finish(page("stale"));
  await Promise.all([old, fresh]);
  assert.deepEqual(list.getSnapshot().rows, page("new").memories);
  const later = list.search("later");
  list.close();
  finish(page("private"));
  await later;
  assert.deepEqual(list.getSnapshot().rows, []);
  assert.equal(list.getSnapshot().query, "");
});

test("unavailable, unreadable and empty stores are different", async () => {
  let attempt = 0;
  const list = new Memories({ list: async () => {
    if (++attempt === 1) return null;
    if (attempt === 2) throw Error("read");
    return { memories: [], total: 0, more: false };
  }});
  await list.recount();
  assert.equal(list.getSnapshot().count, null);
  await list.recount();
  assert.equal(list.getSnapshot().failed, true);
  const retry = list.recount();
  assert.equal(list.getSnapshot().failed, true, "retry does not flash a startup message");
  await retry;
  assert.equal(list.getSnapshot().failed, false);
  assert.equal(list.getSnapshot().count, 0);
});

test("failed pagination keeps the first page and can be retried", async () => {
  let refuse = true;
  const list = new Memories({ list: async (_, after) => {
    if (!after) return page("one", true);
    if (refuse) throw Error("read");
    return page("two");
  }});
  await list.open();
  await list.more();
  assert.equal(list.getSnapshot().failed, true);
  assert.deepEqual(list.getSnapshot().rows, page("one").memories);
  refuse = false;
  await list.more();
  assert.equal(list.getSnapshot().rows.length, 2);
  assert.equal(list.getSnapshot().failed, false);
});

test("only the selected ID is forgotten, once and only after confirmation", async () => {
  const calls: string[] = [];
  let finish!: (ok: boolean) => void;
  const list = new Memories({
    list: async () => ({ ...page("other"), total: 2, memories: [{ id: "a", content: "same" }, { id: "b", content: "same" }] }),
    forget: id => new Promise(resolve => { calls.push(id); finish = forgotten => resolve({ forgotten }); }),
  });
  await list.open();
  await list.forget("missing");
  const pending = list.forget("b");
  await list.forget("b");
  assert.deepEqual(calls, ["b"]);
  assert.equal(list.getSnapshot().rows.length, 2);
  assert.equal(list.getSnapshot().notice, null);
  finish(true);
  await pending;
  assert.deepEqual(list.getSnapshot().rows.map(row => row.id), ["a"]);
  assert.equal(list.getSnapshot().count, 1);
  assert.equal(list.getSnapshot().notice?.text, "Marked as forgotten");
});

test("a refusal and a lost reply never confirm or retry", async () => {
  let calls = 0;
  const list = new Memories({ list: async () => page("a"), forget: async () => {
    if (++calls === 1) return { forgotten: false };
    throw Error("stopped");
  }});
  await list.open();
  await list.forget("a");
  assert.match(list.getSnapshot().notice!.text, /couldn’t forget/);
  await list.forget("a");
  assert.match(list.getSnapshot().notice!.text, /couldn’t confirm/);
  assert.equal(calls, 2);
  assert.equal(list.getSnapshot().rows.length, 1);
});

test("a late reply cannot change a reopened list", async () => {
  let finish!: (ok: boolean) => void;
  const list = new Memories({list: async () => page("a"), forget: () => new Promise(resolve => { finish = forgotten => resolve({ forgotten }); })});
  await list.open();
  const first = list.forget("a");
  list.close();
  await list.open();
  finish(true);
  await first;
  assert.equal(list.getSnapshot().notice, null);
  assert.deepEqual(list.getSnapshot().rows, page("a").memories);
});

test("only a permitted, nonblank reason goes with the selected ID", async () => {
  const calls: unknown[] = [];
  for (const [checked, online, reason, expected] of [
    [true, true, "  moved away  ", "moved away"], [false, false, "local", "local"],
    [false, true, "never send", undefined], [true, false, " \t", undefined],
  ] as const) {
    const provider = online ? "Otari" : "Local";
    const list = new Memories({ list: async () => ({ ...page("a"), reasonAI: { provider, revision: 4 },
      memories: [{ id: "a", content: "old", checked: checked || undefined }] }),
      forget: async (id, words) => { calls.push([id, words]); return { forgotten: true, reason_kept: true }; } });
    await list.open();
    await list.forget("a", reason, provider);
    assert.deepEqual(calls.at(-1), ["a", expected]);
    assert.equal(list.getSnapshot().rows.length, 0);
  }
});

test("a reason is bound to the AI shown, never a later choice", async () => {
  const calls: unknown[] = [];
  const list = new Memories({
    list: async () => ({ ...page("a"), reasonAI: { provider: "Local" as const, revision: 7 } }),
    forget: async (...args) => { calls.push(args); return { forgotten: true, reason_kept: true }; },
  });
  await list.open();
  await list.forget("a", "checked here", "Local");
  assert.deepEqual(calls[0], ["a", "checked here", 7]);
  await list.open();
  await list.forget("a", "never send", "ChatGPT");
  assert.deepEqual(calls[1], ["a", undefined, undefined]);
  assert.match(list.getSnapshot().notice!.text, /couldn’t keep the reason/);
});

test("a confirmed mark does not promise a missing reason was kept", async () => {
  for (const kept of [false, undefined]) {
    const list = new Memories({ list: async () => ({ ...page("a"), reasonAI: { provider: "Local", revision: 1 } }),
      forget: async () => ({ forgotten: true, reason_kept: kept }) });
    await list.open();
    await list.forget("a", "moved away", "Local");
    assert.equal(list.getSnapshot().count, 0);
    assert.match(list.getSnapshot().notice!.text, /reason/i);
    assert.doesNotMatch(list.getSnapshot().notice!.text, /moved away/);
  }
});

test("browsing memories show first visits in the time zone where they happened", () => {
  const row = { id: "v", content: "Visited harbor.example.", browsing: true as const,
    provenance: { source: "observed", site: "https://harbor.example", at: "2026-12-04T01:20:00+09:00" } };
  assert.match(memoryLine(row, "Otari"), /From harbor.example/);
  const visits = ["2026-12-04T01:20:00+09:00", "2026-12-05T23:45:00-08:00"];
  const line = memoryLine({ ...row, visits }, "Otari");
  assert.match(line, /2 days/);
  assert.match(line, /23:45.*01:20/);
});

test("unchecked records are not described as private everywhere", () => {
  const memory = page("x").memories[0];
  assert.equal(memoryLine(memory, "ChatGPT"), "Not brought up with an online AI");
  assert.equal(memoryLine(memory, ""), "");
  assert.equal(memoryLine({ ...memory, checked: true }, "Otari"), "");
});
