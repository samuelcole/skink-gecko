/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { ModelChoice, offeredServer, type Place } from "./choice.ts";

function setup() {
  const calls: { place: Place; progress: (text: string, percent?: number) => void; end: PromiseWithResolvers<boolean> }[] = [];
  const cancelled: Place[] = [];
  const over: string[] = [];
  const choice = new ModelChoice({
    choose(place, progress) {
      const end = Promise.withResolvers<boolean>();
      calls.push({ place, progress, end });
      return end.promise;
    },
    cancel: place => void cancelled.push(place),
    ready: () => void over.push("ready"),
    stayed: () => void over.push("stayed"),
  });
  return { choice, calls, cancelled, over };
}

test("tasks started before there's a model share one question and its answer", async () => {
  const { choice, calls } = setup();
  const first = choice.ask();
  const second = choice.ask();
  assert.equal(choice.getSnapshot().asking, true);
  const chosen = choice.choose("chatgpt");
  calls[0].end.resolve(true);
  await chosen;
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(choice.getSnapshot().asking, false);
});

test("ChatGPT's question stays until its sign-in page is in this window", async () => {
  const { choice, calls } = setup();
  const answer = choice.ask();
  const chosen = choice.choose("chatgpt");
  assert.equal(choice.getSnapshot().asking, true);
  calls[0].progress("Waiting for you to sign in");
  assert.deepEqual(choice.getSnapshot(), { asking: false, working: "chatgpt", progress: "Waiting for you to sign in", percent: null, error: null });
  calls[0].end.reject(new Error("Couldn't sign in."));
  await chosen;
  assert.equal(choice.getSnapshot().asking, true);
  calls.length = 0;
  const again = choice.choose("chatgpt");
  calls[0].end.resolve(true);
  await again;
  assert.equal(await answer, true);
});

test("a download closes the question, reports progress, and holds later tasks too", async () => {
  const { choice, calls } = setup();
  const first = choice.ask();
  const chosen = choice.choose("local");
  assert.equal(choice.getSnapshot().asking, false);
  calls[0].progress("Downloading 4%");
  assert.equal(choice.getSnapshot().progress, "Downloading 4%");
  const later = choice.ask();
  assert.equal(choice.getSnapshot().asking, false);
  calls[0].end.resolve(true);
  await chosen;
  assert.deepEqual(await Promise.all([first, later]), [true, true]);
});

test("a download that brought an AI stays at 100, and a cancelled one leaves nothing", async () => {
  const { choice, calls } = setup();
  const first = choice.choose("local");
  calls[0].progress("Downloading 100%", 100);
  choice.cancel();
  assert.equal(choice.getSnapshot().percent, null);
  calls[0].end.resolve(false);
  await first;
  const second = choice.choose("local");
  calls[1].progress("Downloading 100%", 100);
  calls[1].end.resolve(true);
  await second;
  assert.equal(choice.getSnapshot().percent, 100);
  const third = choice.choose("local");
  calls[2].progress("Checking Skink’s AI…");
  calls[2].end.resolve(true);
  await third;
  assert.equal(choice.getSnapshot().percent, null, "one that was here already wasn't downloaded");
});

test("an interrupted download says why, and the next start asks again", async () => {
  const { choice, calls } = setup();
  const task = choice.ask();
  const chosen = choice.choose("local");
  calls[0].end.reject(new Error("The download stopped."));
  await chosen;
  assert.equal(await task, false);
  assert.equal(choice.getSnapshot().error, "The download stopped.");
  void choice.ask();
  assert.deepEqual(choice.getSnapshot(), { asking: true, working: null, progress: null, percent: null, error: null });
});

test("a failed sign-in keeps the question and the task, for another try", async () => {
  const { choice, calls } = setup();
  const task = choice.ask();
  const failed = choice.choose("otari");
  calls[0].end.reject(new Error("Couldn't sign in."));
  await failed;
  assert.deepEqual(choice.getSnapshot(), { asking: true, working: null, progress: null, percent: null, error: "Couldn't sign in." });
  const again = choice.choose("otari");
  assert.equal(choice.getSnapshot().error, null);
  calls[1].end.resolve(true);
  await again;
  assert.equal(await task, true);
});

test("backing out of a sign-in leaves the question up without an error", async () => {
  const { choice, calls } = setup();
  void choice.ask();
  const chosen = choice.choose("chatgpt");
  calls[0].end.resolve(false);
  await chosen;
  assert.deepEqual(choice.getSnapshot(), { asking: true, working: null, progress: null, percent: null, error: null });
});

test("cancelling stops the work, and its late result changes nothing", async () => {
  const { choice, calls, cancelled } = setup();
  const task = choice.ask();
  const chosen = choice.choose("chatgpt");
  choice.cancel();
  assert.equal(await task, false);
  assert.deepEqual(cancelled, ["chatgpt"]);
  const next = choice.ask();
  calls[0].progress("late");
  calls[0].end.resolve(true);
  await chosen;
  assert.deepEqual(choice.getSnapshot(), { asking: true, working: null, progress: null, percent: null, error: null });
  choice.cancel();
  assert.equal(await next, false);
});

test("Otari's sign-in closes the question, and a failure brings it back", async () => {
  const { choice, calls } = setup();
  const task = choice.ask();
  let chosen = choice.choose("otari", "https://api.otari.ai");
  assert.equal(choice.getSnapshot().asking, false);
  calls[0].end.reject(new Error("Could not connect."));
  await chosen;
  const { asking, error } = choice.getSnapshot();
  assert.deepEqual([asking, error], [true, "Could not connect."]);
  assert.equal(choice.forTasks, false);
  chosen = choice.choose("otari", "https://api.otari.ai");
  calls[1].end.resolve(true);
  await chosen;
  assert.equal(await task, true);
});

test("changing the model asks with no task waiting, and says when it's ready", async () => {
  let ready = 0;
  const choice = new ModelChoice({ choose: async () => true, cancel() {}, ready: () => void ready++ });
  choice.change();
  assert.deepEqual([choice.getSnapshot().asking, choice.forTasks], [true, false]);
  await choice.choose("chatgpt");
  assert.deepEqual([choice.getSnapshot().asking, ready], [false, 1]);
});

test("a download the person started isn't for the tasks that later wait for it", async () => {
  const { choice, calls } = setup();
  choice.change();
  void choice.choose("local");
  void choice.ask();
  assert.equal(choice.forTasks, false);
  choice.cancel();
  void choice.ask();
  void choice.choose("local");
  assert.equal(choice.forTasks, true);
  assert.equal(calls.length, 2);
});

test("a download the person started and lost says why when they try again", async () => {
  const { choice, calls } = setup();
  choice.change();
  const chosen = choice.choose("local");
  calls[0].end.reject(new Error("The download stopped."));
  await chosen;
  choice.change();
  assert.deepEqual(choice.getSnapshot(), { asking: true, working: null, progress: null, percent: null, error: "The download stopped." });
});

test("the server offered is the last one, and Otari's own is at its new address", () => {
  assert.equal(offeredServer([]), "https://api.otari.ai");
  for (const prefix of ["/v1", "/api/v1"]) {
    const api = "https://otari.example" + prefix;
    assert.equal(offeredServer([api + "/"]), api);
    assert.equal(offeredServer(["https://otari.ai" + prefix]), "https://api.otari.ai");
    for (const hosted of ["https://api.otari.ai", "https://eu.api.otari.ai"]) {
      assert.equal(offeredServer([hosted + prefix]), hosted);
    }
  }
  assert.equal(offeredServer(["https://user:pass@otari.example/v1?query#fragment"]), "");
  assert.equal(offeredServer(["https://otari.ai"]), "https://api.otari.ai");
  for (const server of ["https://api.otari.ai", "https://eu.api.otari.ai", "http://localhost:8000", "https://otari.example"]) {
    assert.equal(offeredServer(["https://otari.ai", server]), server);
  }
});

test("signing in again opens the question at that place, until something is chosen or it's closed", async () => {
  const { choice, calls } = setup();
  const at = { place: "otari" as const, server: "https://otari.example" };
  choice.change(at);
  assert.deepEqual([choice.getSnapshot().asking, choice.at], [true, at]);
  choice.cancel();
  choice.change();
  assert.equal(choice.at, null);
  choice.cancel();
  choice.change(at);
  const chosen = choice.choose("otari", "https://typed.example");
  calls[0].end.resolve(false);
  await chosen;
  // Asked again, at what was typed rather than where it first opened.
  assert.deepEqual([choice.getSnapshot().asking, choice.at], [true, null]);
});

test("signing in again waits for what's already under way", async () => {
  const { choice, calls } = setup();
  const chosen = choice.choose("local");
  choice.change({ place: "otari", server: null });
  assert.deepEqual([choice.getSnapshot().asking, choice.getSnapshot().working, choice.at], [false, "local", null]);
  calls[0].end.resolve(true);
  await chosen;
});

test("a server to ask about first gets nothing until the yes", async () => {
  const chosen: unknown[] = [];
  const choice = new ModelChoice({
    choose: async (place, _progress, address, _number, anyway) => { chosen.push([place, address, anyway]); return true; },
    cancel() {},
    unsure: async address => address.includes("otari.example") ? "https://otari.example" : null,
  });
  choice.change();
  assert.equal(await choice.connect("otari.example"), "https://otari.example");
  assert.deepEqual([chosen, choice.getSnapshot().asking], [[], true]);
  await choice.choose("otari", "otari.example", true);
  assert.deepEqual(chosen, [["otari", "otari.example", true]]);
  assert.equal(await choice.connect("https://api.otari.ai"), null);
  assert.deepEqual(chosen[1], ["otari", "https://api.otari.ai", undefined]);
});

test("no AI that's marked: another choice or a yes, and nothing carries over", async () => {
  const chosen: unknown[] = [];
  const choice = new ModelChoice({
    choose: async (place, _progress, address, _number, anyway) => {
      chosen.push([place, address, anyway]);
      if (place === "otari" && !anyway) throw Object.assign(new Error("May store."), { unmarked: true });
      return true;
    },
    cancel() {},
  });
  const server = "https://api.otari.ai";
  choice.change();
  await choice.choose("otari", server);
  assert.deepEqual([choice.unmarked, choice.getSnapshot().error, choice.getSnapshot().asking], [server, "May store.", true]);
  choice.another();
  assert.deepEqual([choice.unmarked, choice.getSnapshot().error, choice.getSnapshot().asking], [null, null, true]);
  await choice.choose("otari", server);
  choice.cancel();
  assert.deepEqual([choice.unmarked, choice.getSnapshot().asking], [null, false]);
  choice.change();
  await choice.choose("otari", server);
  await choice.choose("otari", choice.unmarked!, true);
  assert.deepEqual([choice.unmarked, choice.getSnapshot().asking], [null, false]);
  assert.deepEqual(chosen.map(one => (one as unknown[])[2]), [undefined, undefined, undefined, true]);
});

test("a question about a server takes the place of an earlier error", async () => {
  const choice = new ModelChoice({
    choose: async () => { throw new Error("Could not connect."); },
    cancel() {},
    unsure: async address => address.includes("otari.example") ? "Use it anyway?" : null,
  });
  choice.change();
  await choice.choose("otari", "https://api.otari.ai");
  assert.equal(choice.getSnapshot().error, "Could not connect.");
  assert.equal(await choice.connect("otari.example"), "Use it anyway?");
  assert.equal(choice.getSnapshot().error, null);
});

test("it's told when there won't be another AI after all, and not while the question is up", async () => {
  const { choice, calls, over } = setup();
  choice.change();
  void choice.choose("local");
  choice.cancel();
  assert.deepEqual(over.splice(0), ["stayed"], "cancelled");
  const failed = choice.choose("otari");
  calls[1]!.end.reject(new Error("Couldn't sign in."));
  await failed;
  assert.deepEqual(over.splice(0), [], "it can be tried again");
  choice.cancel();
  assert.deepEqual(over.splice(0), ["stayed"], "Not now");
  const download = choice.choose("local");
  calls[2]!.end.reject(new Error("The download stopped."));
  await download;
  assert.deepEqual(over.splice(0), ["stayed"], "a download that broke off");
  const chosen = choice.choose("local");
  calls[3]!.end.resolve(true);
  await chosen;
  assert.deepEqual(over, ["ready"]);
});
