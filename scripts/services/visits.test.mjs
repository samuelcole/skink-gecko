// node scripts/services/visits.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

// Concurrent tasks opt into visits separately from site learning.
const host = readFileSync(new URL("../../src/browser/actors/SkinkUIHost.sys.mjs", import.meta.url), "utf8");
const gate = host.match(/function mayObserve\(\) \{[^]*?\n  \}/)[0];
const allowsObservation = (several, visits = false) => runInNewContext(`${gate}\nmayObserve()`, {
  several, proc: true, memoryOn: true, memoryWorks: true, memoryStarting: false,
  isPrivate: () => false, learnsSites: () => true,
  Services: { prefs: { getBoolPref: name => name === "skink.ui.siteEpisodes" || visits && name === "skink.ui.browsingMemory" } },
});
assert.equal(allowsObservation(false), true);
assert.equal(allowsObservation(true), false);
assert.equal(allowsObservation(true, true), true);

const source = readFileSync(new URL("../../src/browser/actors/SkinkSearchParent.sys.mjs", import.meta.url));
const { browsingVisits } = await import("data:text/javascript;base64," + source.toString("base64"));
const saved = [];
let timer;
const visits = browsingVisits(visit => saved.push(visit), {
  setTimeout(fn, delay) { assert.equal(delay, 15000); return timer = fn; },
  clearTimeout(fn) { assert.equal(fn, timer); timer = null; },
});
const page = { origin: "https://one.example", generation: "g", chatId: "a", pane: { task: "a" } };
const elsewhere = { ...page, chatId: "b", pane: { task: "b" } };
const search = { title: "One  \n Catalog", search: "clay" };
visits.record(page, search);
const late = timer;
visits.leave(page);
visits.record(page, { opened: "Stoneware" });
visits.record(page, { opened: "Stoneware" });
assert.equal(saved.length, 0);
visits.leave(elsewhere);
assert.equal(saved.length, 1);
assert.equal(saved[0].text, 'Searched One Catalog (one.example) for “clay” and opened “Stoneware”.');
assert.equal(saved[0].chatId, "a");
assert.equal(saved[0].origin, page.origin);
assert.equal(saved[0].generation, "g");
assert.ok(Number.isFinite(Date.parse(saved[0].at)));
visits.record(elsewhere, search);
late();
assert.equal(saved.length, 1);
visits.record(elsewhere, { search: "tools" });
assert.equal(saved[1].chatId, "b");
assert.match(saved[1].text, /clay/);
timer();
assert.equal(saved[2].text, 'Searched one.example for “tools”.');
visits.record(page, search);
const revoked = timer;
visits.discard();
revoked();
assert.equal(saved.length, 3);
visits.record(page, { opened: "A vase" });
visits.leave({ ...page, origin: "https://two.example" });
assert.equal(saved[3].text, 'Opened “A vase” on one.example.');
visits.record(page, search);
visits.record({ ...page, generation: "new" }, { opened: "Other" });
timer();
assert.equal(saved.length, 5);
assert.doesNotMatch(saved[4].text, /clay/);

// The first generation is the empty string. A pane can move to another
// task without changing identity; never attach the new task's link to it.
const first = { ...page, generation: "", chatId: "old", pane: { task: "old" } };
visits.record(first, search);
first.pane.task = "new";
visits.record(first, { opened: "Late input" });
assert.equal(saved.length, 5);
visits.record({ ...first, chatId: "new" }, { opened: "New task" });
timer();
assert.equal(saved[5].chatId, "old");
assert.doesNotMatch(saved[5].text, /New task/);
assert.equal(saved[6].chatId, "new");
assert.doesNotMatch(JSON.stringify(saved), /Late input/);
visits.record(first, search);
assert.equal(timer, null, "an old episode cannot start a visit after transfer");

// A stay is a fact about the site alone, not the page's title or its contents.
const stay = { ...page, chatId: "a", entered: new Date(2026, 11, 4, 11, 23) };
visits.stay(stay);
assert.deepEqual(saved[7], { origin: page.origin, generation: "g", kind: "stay", chatId: "a",
  text: "Visited one.example.", at: saved[7].at });
assert.match(saved[7].at, /^2026-12-04T11:23:00[+-]\d\d:\d\d$/);
assert.equal(Date.parse(saved[7].at), stay.entered.getTime());
first.pane.task = "other";
visits.stay({ ...stay, pane: first.pane });
assert.equal(saved.length, 8);
for (const path of ["/article", "/?name=someone", "/#private", "/?", "/#"]) {
  visits.stay(stay, page.origin + path, "Not the front page");
  assert.ok(!("title" in saved.at(-1)));
}
visits.stay(stay, page.origin + "/", "  One  |\nWorld news  ");
assert.equal(saved.at(-1).title, "One | World news");
visits.stay(stay, page.origin + "/", "x".repeat(121));
assert.ok(!("title" in saved.at(-1)));
assert.doesNotMatch(saved[6].text, /clay/);
visits.record({ ...page, pane: { task: null } }, search);
assert.equal(timer, null);
