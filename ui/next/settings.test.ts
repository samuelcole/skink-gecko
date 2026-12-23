/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { Settings, accountLine, signOutNote, type SettingsHost, type SignedInAccount } from "./settings.ts";

const OTARI: SignedInAccount = { provider: "Otari", id: "https://otari.example/api/v1", name: "otari.example", inUse: true, search: false };
const CHATGPT: SignedInAccount = { provider: "ChatGPT", id: "abc", name: "ChatGPT", inUse: false, search: false };

function setup(change: Partial<SettingsHost> = {}) {
  const seen = { accounts: [OTARI, CHATGPT], lost: 0, out: [] as string[] };
  const settings = new Settings({
    accounts: async () => seen.accounts,
    async signOut(account) {
      seen.out.push(account.id);
      seen.accounts = seen.accounts.filter(one => one !== account);
      return { outcome: "revoked", lost: account.inUse };
    },
    isDefaultBrowser: async () => false,
    makeDefaultBrowser: async () => {},
    lost: () => void seen.lost++,
    ...change,
  });
  return { settings, seen };
}

test("opening reads who is signed in, and signing out of one leaves the other", async () => {
  const { settings, seen } = setup();
  settings.open();
  await settings.refresh();
  assert.deepEqual(settings.getSnapshot().accounts, [OTARI, CHATGPT]);
  await settings.signOut(CHATGPT);
  assert.deepEqual(settings.getSnapshot().accounts, [OTARI]);
  assert.deepEqual([seen.out, seen.lost, settings.getSnapshot().open], [["abc"], 0, true]);
});

test("signing out of the AI in use closes the page and asks again", async () => {
  const { settings, seen } = setup();
  settings.open();
  await settings.signOut(OTARI);
  assert.deepEqual([seen.lost, settings.getSnapshot().open], [1, false]);
});

test("a key that still works is said, and the page stays to say it", async () => {
  const { settings, seen } = setup({ signOut: async () => ({ outcome: "unrevoked", lost: true }) });
  settings.open();
  await settings.signOut(OTARI);
  assert.match(settings.getSnapshot().notes.Otari ?? "", /its key still works/);
  assert.deepEqual([seen.lost, settings.getSnapshot().open], [1, true]);
});

test("a sign-out that fails says the person is still signed in", async () => {
  const { settings, seen } = setup({ signOut: () => Promise.reject(new Error("no")) });
  settings.open();
  await settings.signOut(OTARI);
  const state = settings.getSnapshot();
  assert.match(state.notes.Otari ?? "", /still signed in/);
  assert.deepEqual([state.leaving, seen.lost, state.accounts], [null, 0, [OTARI, CHATGPT]]);
  settings.close();
  settings.open();
  assert.deepEqual(settings.getSnapshot().notes, {}, "it's gone the next time");
});

test("one sign-out at a time", async () => {
  const end = Promise.withResolvers<{ outcome: "revoked"; lost: boolean }>();
  let asked = 0;
  const { settings } = setup({ signOut: () => (asked++, end.promise) });
  const first = settings.signOut(OTARI);
  await settings.signOut(CHATGPT);
  assert.equal(asked, 1);
  end.resolve({ outcome: "revoked", lost: false });
  await first;
  assert.equal(settings.getSnapshot().leaving, null);
});

test("an older reading never answers over a newer one", async () => {
  const answers = [Promise.withResolvers<boolean>(), Promise.withResolvers<boolean>()];
  let asked = 0;
  const { settings } = setup({ isDefaultBrowser: () => answers[asked++].promise });
  const first = settings.refresh();
  const second = settings.refresh();
  answers[1].resolve(true);
  await second;
  answers[0].resolve(false);
  await first;
  assert.equal(settings.getSnapshot().isDefault, true);
});

test("an account says where it is, what else uses it and what signing out does", () => {
  assert.equal(accountLine(OTARI), "Signed in at otari.example. If you sign out, Skink asks where its AI should run.");
  assert.equal(accountLine({ ...OTARI, inUse: false, search: true }), "Signed in at otari.example. Skink also searches the web with it.");
  assert.equal(accountLine(CHATGPT), "Signed in.");
  assert.equal(accountLine({ ...CHATGPT, name: "me@example.com" }), "Signed in as me@example.com.");
  assert.equal(signOutNote("ChatGPT", "revoked"), "");
});
