import assert from "node:assert/strict";
import test from "node:test";
import { fit, pull, pulledOut, readSides, saveLayout } from "./edges.ts";

test("automatic widths and chosen proportions survive a temporary squeeze", () => {
  assert.deepEqual(fit(1280, readSides({})), [192, 256]);
  const sides = readSides({
    "layout.tasks": { width: .25, hidden: false },
    "layout.conversation": { width: .4, hidden: false },
  });
  assert.deepEqual(fit(900, sides), [170, 290]);
  assert.deepEqual(fit(1200, sides), [280, 480]);
  assert.deepEqual(fit(1600, sides), [360, 640]);
  sides.tasks.hidden = true;
  assert.deepEqual(fit(900, sides), [16, 360]);
  assert.deepEqual(fit(900, readSides({ 'layout.tasks': {width: -1, hidden: 'true'} })), [170, 220]);
});

test("hiding does not restore an older width on retry", async () => {
  const initial = { revision: 1, values: { 'layout.tasks': { width: .25, hidden: false } } };
  const newer = { revision: 2, values: { 'layout.tasks': { width: .30, hidden: false } } };
  const saved = await saveLayout({
    async readPreferences() { return newer; },
    async replacePreferences(revision, values) {
      if (revision === 1) throw new Error('stale');
      return { revision: 3, values };
    },
  }, { tasks: { hidden: true } }, initial);
  assert.deepEqual(saved?.values, { 'layout.tasks': { width: .30, hidden: true } });
});

test("a concurrent preferences edit survives resizing", async () => {
  let revision = 1;
  let values: Record<string, unknown> = { other: 1 };
  await saveLayout({
    async readPreferences() { return { revision, values }; },
    async replacePreferences(expected, next) {
      if (expected === 1) {
        revision++;
        values = { other: 2 };
        throw new Error('stale');
      }
      assert.equal(expected, revision);
      values = next;
      return { revision: ++revision, values };
    },
  }, { tasks: { width: .2, hidden: true } });
  assert.deepEqual(values, { other: 2, 'layout.tasks': { width: .2, hidden: true } });
});

test("the page gives less and less, then goes, and comes back a little later", () => {
  // 1280 wide with tasks of 192: the page is at its smallest at 648.
  assert.deepEqual(pull(1280, 192, 500, false), { aside: false, size: 500 });
  assert.deepEqual(pull(1280, 192, 648, false), { aside: false, size: 648 });
  const over = [700, 800, 868].map(size => pull(1280, 192, size, false));
  assert.ok(over.every(({ aside }) => !aside));
  assert.ok(648 < over[0].size && over[0].size < over[1].size && over[1].size < over[2].size && over[2].size < 648 + 70);
  assert.equal(pull(1280, 192, 869, false).aside, true);
  assert.equal(pull(1280, 192, 840, true).aside, true);
  assert.equal(pull(1280, 192, 828, true).aside, false);
  assert.deepEqual([40, 41].map(by => pulledOut(by, false)), [false, true]);
  assert.deepEqual([72, 73].map(by => pulledOut(by, true)), [false, true]);
});
