/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { Settings, accountLine, phoneLine, signOutNote, type Phones, type SettingsHost, type SignedInAccount } from "./settings.ts";

const OTARI: SignedInAccount = { provider: "Otari", id: "https://otari.example/api/v1", name: "otari.example", inUse: true, search: false };
const CHATGPT: SignedInAccount = { provider: "ChatGPT", id: "abc", name: "ChatGPT", inUse: false, search: false };

function setup(change: Partial<SettingsHost> = {}) {
  const seen = { accounts: [OTARI, CHATGPT], lost: 0, asked: 0, out: [] as string[], phones: null as Phones | null };
  const settings = new Settings({
    accounts: async () => seen.accounts,
    async signOut(account) {
      seen.out.push(account.id);
      seen.accounts = seen.accounts.filter(one => one !== account);
      return { outcome: "revoked", lost: account.inUse };
    },
    isDefaultBrowser: async () => false,
    makeDefaultBrowser: async () => {},
    phones: async () => seen.phones,
    async addPhone() {
      return (seen.phones = { ...seen.phones!, code: { size: 1, path: "M0 0h1v1h-1z", until: 9 } });
    },
    async cancelPhone() {
      return (seen.phones = { ...seen.phones!, code: null });
    },
    async removePhone(id) {
      return (seen.phones = { ...seen.phones!, phones: seen.phones!.phones.filter(one => one.id !== id) });
    },
    lost: () => void seen.lost++,
    ask: () => void seen.asked++,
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
  assert.deepEqual([seen.lost, seen.asked, settings.getSnapshot().open], [1, 1, false]);
});

test("a key that still works is said before the question, which comes once the page is closed", async () => {
  const { settings, seen } = setup({ signOut: async () => ({ outcome: "unrevoked", lost: true }) });
  settings.open();
  await settings.signOut(OTARI);
  assert.match(settings.getSnapshot().notes.Otari ?? "", /its key still works/);
  assert.deepEqual([seen.lost, seen.asked, settings.getSnapshot().open], [1, 0, true]);
  settings.close();
  assert.equal(seen.asked, 1);
  settings.open();
  settings.close();
  assert.equal(seen.asked, 1, "only once");
});

test("a note that comes after the page is closed is there the next time", async () => {
  const end = Promise.withResolvers<{ outcome: "unrevoked"; lost: boolean }>();
  const { settings, seen } = setup({ signOut: () => end.promise });
  settings.open();
  const leaving = settings.signOut(OTARI);
  settings.close();
  assert.equal(seen.asked, 0);
  end.resolve({ outcome: "unrevoked", lost: true });
  await leaving;
  assert.deepEqual([seen.asked, settings.getSnapshot().open], [1, false]);
  settings.open();
  assert.match(settings.getSnapshot().notes.Otari ?? "", /its key still works/);
});

test("one that was signed out already leaves nothing to say", async () => {
  const { settings, seen } = setup({ signOut: async () => ({ outcome: "gone", lost: true }) });
  settings.open();
  await settings.signOut(CHATGPT);
  assert.deepEqual([settings.getSnapshot().notes.ChatGPT, seen.asked], [undefined, 1]);
});

test("sign-ins that can't be read are said to be so, until they can", async () => {
  let works = false;
  const { settings } = setup({ accounts: async () => (works ? [OTARI] : Promise.reject(new Error("no"))) });
  await settings.refresh();
  assert.deepEqual([settings.getSnapshot().accounts, settings.getSnapshot().unread], [null, true]);
  works = true;
  await settings.refresh();
  assert.deepEqual([settings.getSnapshot().accounts, settings.getSnapshot().unread], [[OTARI], false]);
});

test("asking to be the default browser reads the answer again, even after a failure", async () => {
  let isDefault = false;
  const { settings } = setup({
    isDefaultBrowser: async () => isDefault,
    makeDefaultBrowser: () => ((isDefault = true), Promise.reject(new Error("no"))),
  });
  await settings.makeDefault();
  assert.equal(settings.getSnapshot().isDefault, true);
});

test("a sign-out that breaks down says so, and nothing about the provider", async () => {
  const { settings, seen } = setup({ signOut: () => Promise.reject(new Error("no")) });
  settings.open();
  await settings.signOut(OTARI);
  const state = settings.getSnapshot();
  assert.equal(state.notes.Otari, "Skink couldn’t sign you out. Try again later.");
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
  assert.match(signOutNote("Otari", "failed"), /still signed in: Otari didn’t answer/);
  assert.match(signOutNote("Otari", "locked"), /still signed in.*locked/);
  assert.match(signOutNote("ChatGPT", "unrevoked"), /Signed out here, but OpenAI/);
});

const PHONE = { id: "p", name: "iPhone", since: new Date(2026, 11, 25, 9).getTime(), here: true };

test("a code for a phone stops counting when the page is closed", async () => {
  const { settings, seen } = setup();
  seen.phones = { ready: true, phones: [], code: null };
  settings.open();
  await settings.refresh();
  await settings.addPhone();
  assert.equal(settings.getSnapshot().phones?.code?.size, 1);
  settings.close();
  await settings.refresh();
  assert.equal(seen.phones.code, null);
});

test("a phone that was added shows, and goes when it's removed", async () => {
  const { settings, seen } = setup();
  settings.open();
  seen.phones = { ready: true, phones: [PHONE], code: null };
  settings.phonesChanged();
  await settings.refresh();
  assert.deepEqual(settings.getSnapshot().phones?.phones, [PHONE]);
  await settings.removePhone("p");
  assert.deepEqual(settings.getSnapshot().phones?.phones, []);
});

test("a phone that can't be added is said, and nothing shows where phones can't be used", async () => {
  const { settings } = setup({ addPhone: () => Promise.reject(new Error("Port taken")) });
  settings.open();
  await settings.refresh();
  assert.equal(settings.getSnapshot().phones, null);
  await settings.addPhone();
  assert.match(settings.getSnapshot().phoneNote, /couldn’t get ready/);
});

test("when a phone was added is said in plain words", () => {
  assert.equal(phoneLine(PHONE, new Date(2026, 11, 25, 20)), "Added today. Connected now.");
  assert.equal(phoneLine({ ...PHONE, here: false }, new Date(2026, 11, 29)), "Added December 25.");
  assert.equal(phoneLine({ ...PHONE, here: false }, new Date(2027, 0, 2)), "Added December 25, 2026.");
});

test("a code that comes after the page is closed stops counting", async () => {
  let give = (_: Phones) => {};
  const { settings, seen } = setup({ addPhone: () => new Promise(done => (give = done)) });
  seen.phones = { ready: true, phones: [], code: null };
  settings.open();
  await settings.refresh();
  const adding = settings.addPhone();
  settings.close();
  seen.phones = { ...seen.phones, code: { size: 1, path: "", until: 9 } };
  give(seen.phones);
  await adding;
  assert.equal(seen.phones.code, null);
});
