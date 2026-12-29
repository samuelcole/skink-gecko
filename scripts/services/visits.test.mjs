// node scripts/services/visits.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../../src/browser/actors/SkinkSearchParent.sys.mjs", import.meta.url));
const { browsingVisits } = await import("data:text/javascript;base64," + source.toString("base64"));
const saved = [];
let timer;
const visits = browsingVisits(visit => saved.push(visit), {
  setTimeout(fn, delay) { assert.equal(delay, 15000); return timer = fn; },
  clearTimeout(fn) { assert.equal(fn, timer); timer = null; },
});
const page = { origin: "https://one.example", generation: "g", pane: { task: "a" } };
const elsewhere = { ...page, pane: { task: "b" } };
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
