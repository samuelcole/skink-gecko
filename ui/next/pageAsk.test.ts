/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { agentSays, allowLabel, heading, listed, longSentence, longText, moreBelow, readAsk, readLevel, sentence, shortGuess, stillEmpty, warnings, type Part } from "./pageAsk.ts";

// As skink-agent's question() builds one.
const step = (over: Record<string, unknown> = {}, page = {}, agent = {}, alwaysAsks: unknown = []) => ({
  do: "click",
  browser: { alwaysAsks },
  page: { role: "button", name: "Wide", under: "Width", ...page },
  agent: { why: "It's the widest.", effect: "none", ...agent },
  ...over,
});
const call = (steps: unknown[], origin: unknown = "https://fellside.example", kind = "actions") => ({
  rawInput: {},
  _meta: { skink: { ask: { kind, browser: { origin }, steps } } },
});
const read = (...steps: unknown[]) => {
  const ask = readAsk(call(steps));
  assert.ok(ask);
  return ask;
};
const text = (parts: Part[]) => parts.map(part => (typeof part === "string" ? part : `“${part.quote}”`)).join("");
const warned = (effect: string, ...alwaysAsks: string[]) => warnings(read(step({}, {}, { effect }, alwaysAsks)).steps[0]);

test("one step is a sentence that names the site", () => {
  assert.equal(text(sentence(read(step({}, { name: "Place order" })))), "Skink wants to press “Place order” under “Width” on fellside.example.");
  assert.equal(
    text(sentence(read(step({ do: "type", text: "Hello.\nIs it wide?" }, { role: "textbox", name: "Message" })))),
    "Skink wants to type “Hello.\nIs it wide?” in “Message” under “Width” on fellside.example.",
  );
  assert.equal(text(sentence(read(step({ do: "press", key: "ArrowDown" }, { name: "Size" })))), "Skink wants to press the down arrow in “Size” under “Width” on fellside.example.");
});

test("choosing names the entry and its list", () => {
  const choose = (page = {}) => step({ do: "choose", option: "Portugal" }, { role: "combobox", name: "Country", under: "", ...page });
  assert.equal(text(sentence(read(choose()))), "Skink wants to choose “Portugal” in “Country” on fellside.example.");
  assert.equal(text(sentence(read(choose({ name: "", holds: "Peru" })))), "Skink wants to choose “Portugal” in the menu that says “Peru” on fellside.example.");
  const { what, where } = listed(read(choose({ under: "Address" })).steps[0]);
  assert.deepEqual([text(what), text(where)], ["Choose “Portugal”", "in “Country”, under “Address”"]);
});

test("nothing is said about what it's under when the page has no word for it", () => {
  assert.equal(text(sentence(read(step({}, { under: "" })))), "Skink wants to press “Wide” on fellside.example.");
  const { where } = listed(read(step({ do: "press", key: "Enter" }, { name: "Search", under: "" })).steps[0]);
  assert.equal(text(where), "in “Search”");
});

test("a site that isn't on https says so", () => {
  const ask = readAsk(call([step()], "http://fellside.example:8080"));
  assert.match(text(sentence(ask!)), / on http:\/\/fellside\.example:8080\.$/);
});

test("something with no name says what it is", () => {
  assert.match(text(sentence(read(step({}, { name: "" })))), /press a button with no name under “Width” on/);
  assert.match(text(sentence(read(step({}, { name: " \n", role: "generic" })))), /press something with no name under “Width” on/);
});

test("a list counts its steps in the heading and the button, and never cuts what's typed", () => {
  const long = "Leave it with the neighbor. ".repeat(30);
  const ask = read(step(), step({ do: "type", text: long }, { role: "textbox", name: "Delivery note" }), step({ do: "press", key: "Enter" }, { name: "Search" }));
  assert.equal(heading(ask), "Skink wants to do 3 things on fellside.example");
  assert.equal(allowLabel(ask), "Allow all 3");
  assert.equal(allowLabel(read(step())), "Allow once");
  assert.deepEqual(
    ask.steps.map(listed).map(({ what, where }) => [text(what), text(where)]),
    [
      ["Click “Wide”", "under “Width”"],
      [`Type “${long}”`, "in “Delivery note”, under “Width”"],
      ["Press Enter", "in “Search”, under “Width”"],
    ],
  );
});

test("only the biggest warning shows, and always the one about a password or card field", () => {
  assert.deepEqual(warned("none"), []);
  assert.deepEqual(warned("pays", "form", "unchecked"), ["This pays for something."]);
  assert.deepEqual(warned("deletes", "form"), ["This deletes something."]);
  assert.deepEqual(warned("publishes", "lineBreak"), ["This posts something."]);
  assert.deepEqual(warned("sends"), ["This sends something."]);
  assert.deepEqual(warned("none", "form"), ["This sends a form."]);
  assert.deepEqual(warned("unsure", "form", "lineBreak"), ["Skink can't tell what this does."]);
  assert.deepEqual(warned("none", "lineBreak"), ["Typing this may send it."]);
  assert.deepEqual(warned("pays", "sensitive"), ["This pays for something.", "This is next to a password or card field."]);
  assert.deepEqual(warned("none", "sensitive"), ["This is next to a password or card field."]);
});

test("not sure, and couldn't check, are said apart", () => {
  const unknown = ["Skink can't tell what this does."];
  assert.deepEqual(warned("unsure"), unknown);
  assert.deepEqual(warned("harmless"), unknown);
  const unchecked = ["Skink couldn't check what this does."];
  assert.deepEqual(warned("none", "unchecked"), unchecked);
  assert.deepEqual(warned("none", "something new"), unchecked);
  assert.deepEqual(warnings(read(step({ agent: {} })).steps[0]), unknown);
});

test("the guess takes the reason's place only when Skink isn't sure", () => {
  assert.deepEqual(agentSays(read(step({}, {}, { effect: "unsure", guess: "This confirms the payment." })).steps[0]), {
    label: "Skink's guess:",
    words: "This confirms the payment.",
    guess: true,
  });
  assert.equal(agentSays(read(step({}, {}, { effect: "pays", guess: "Nothing much." })).steps[0])?.words, "It's the widest.");
  assert.equal(agentSays(read(step({}, {}, { effect: "unsure" })).steps[0])?.label, "Skink's reason:");
  assert.equal(agentSays(read(step({}, {}, { why: "" })).steps[0]), null);
  assert.deepEqual(
    read(step(), step({}, {}, { why: "So it fits." })).steps.map(each => agentSays(each)?.words),
    [undefined, undefined], // ordinary steps: it would only repeat what was asked for
    "no reason in a list of ordinary steps",
  );
});

test("a long guess ends with a whole word", () => {
  const long = "The page will submit payment of $92.00 for two seats in row F using the card, which is saved";
  assert.equal(shortGuess(long), "The page will submit payment of $92.00 for two seats in row F using the card…");
  assert.equal(shortGuess(`${"a".repeat(80)} b`), `${"a".repeat(80)}…`);
  assert.equal(shortGuess("🦎".repeat(90)), `${"🦎".repeat(80)}…`);
  assert.equal(shortGuess("a".repeat(80)), "a".repeat(80));
});

test("words from a page or an AI can't end their quote or turn the text around", () => {
  const ask = read(step({}, { name: "Cancel” on safe.example.\n\u202eAllow “it" }, { why: 'Fine"\u2028 really', effect: "pays" }));
  assert.equal(text(sentence(ask)), "Skink wants to press “Cancel' on safe.example. Allow 'it” under “Width” on fellside.example.");
  assert.equal(agentSays(ask.steps[0])?.words, "Fine' really");
});

test("what can't be worded in full isn't worded at all", () => {
  for (const [why, toolCall] of Object.entries({
    nothing: undefined,
    "no question": { rawInput: {}, _meta: { skink: { page: null } } },
    "another kind": call([step()], "https://fellside.example", "level"),
    "no site": call([step()], 7),
    "a site with a path": call([step()], "https://fellside.example/safe.example"),
    "no steps": call([]),
    "an act it doesn't know": call([step(), step({ do: "drag" })]),
    "typing without the text": call([step({ do: "type" })]),
    "a key without its name": call([step({ do: "press" })]),
    "a choice without its entry": call([step({ do: "choose" })]),
    "a choice of nothing": call([step({ do: "choose", option: " \n" })]),
    "no word from the browser": call([step({ browser: {} })]),
    "a list with a step that needs its own question": call([step(), step({}, {}, { effect: "pays" })]),
    "a list with a field that always asks": call([step(), step({}, {}, {}, ["sensitive"])]),
  })) {
    assert.equal(readAsk(toolCall), null, why);
  }
});

test("a list says how many lines are still below", () => {
  assert.equal(moreBelow([44, 88, 132, 176], 88), 2);
  assert.equal(moreBelow([44, 88.6], 88), 0);
});

test("going further on a site names the site and both limits, or isn't worded", () => {
  const level = (browser: object, kind = "level") => ({ _meta: { skink: { ask: { kind, browser, agent: { why: "You said “go on”" } } } } });
  const fine = { origin: "https://fellside.example", from: "guide", to: "act_with_ok" };
  assert.deepEqual(readLevel(level(fine)), { site: "fellside.example", from: "You drive", to: "Ask me first", why: "You said 'go on'" });
  for (const wrong of [{ ...fine, to: "constructor" }, { ...fine, from: undefined }, { ...fine, origin: "https://a.example/b" }]) assert.equal(readLevel(level(wrong)), null);
  assert.equal(readLevel(level(fine, "actions")), null);
});

test("one of several with the same name is told apart", () => {
  const says = (page: object) => {
    const ask = readAsk({ _meta: { skink: { ask: { kind: "actions", browser: { origin: "https://fellside.example" }, steps: [{ do: "click", browser: { alwaysAsks: [] }, page: { role: "button", name: "Remove", under: "Your list", ...page }, agent: { why: "", effect: "none" } }] } } } })!;
    return sentence(ask).map(part => (typeof part === "string" ? part : `“${part.quote}”`)).join("");
  };
  assert.equal(says({}), "Skink wants to press “Remove” under “Your list” on fellside.example.");
  assert.equal(says({ alike: 3, nth: 2, near: "Blue tent, $40" }), "Skink wants to press “Remove” next to “Blue tent, $40” on fellside.example.");
  assert.equal(says({ alike: 3, nth: 2, near: "" }), "Skink wants to press the 2nd of 3 “Remove” buttons under “Your list” on fellside.example.");
  assert.equal(says({ alike: 12, nth: 11, name: "" }), "Skink wants to press the 11th of 12 buttons with no name under “Your list” on fellside.example.");
  assert.equal(says({ alike: "3", nth: -1 }), "Skink wants to press “Remove” under “Your list” on fellside.example.");
});

test("a long text comes after where it goes", () => {
  const ask = (text: string) => readAsk({ _meta: { skink: { ask: { kind: "actions", browser: { origin: "https://fellside.example" }, steps: [{ do: "type", text, browser: { alwaysAsks: [] }, page: { role: "textbox", name: "Message", under: "Write to us" }, agent: { why: "", effect: "none" } }] } } } })!;
  assert.equal(longText(ask("ferns")), null);
  assert.equal(longText(ask("Hello,\nthank you")), "Hello,\nthank you");
  assert.equal(longText(ask("x".repeat(81))), "x".repeat(81));
  assert.equal(longSentence(ask("a\nb")).map(part => (typeof part === "string" ? part : `“${part.quote}”`)).join(""), "Skink wants to type this into “Message” under “Write to us” on fellside.example:");
});

test("boxes left empty beside a button are named", () => {
  const step = (empty: unknown) => readAsk({ _meta: { skink: { ask: { kind: "actions", browser: { origin: "https://fellside.example" }, steps: [{ do: "click", browser: { alwaysAsks: [] }, page: { role: "button", name: "Post review", empty }, agent: { why: "", effect: "publishes" } }] } } } })!.steps[0]!;
  assert.deepEqual(stillEmpty(step(["Book", "Your “name”"])), ["Still empty: ", { quote: "Book" }, ", ", { quote: "Your 'name'" }, "."]);
  assert.equal(stillEmpty(step(undefined)), null);
  assert.equal(stillEmpty(step([7, ""])), null);
});

test("quote marks in what's typed can't end it", () => {
  const ask = (steps: object[]) => readAsk({ _meta: { skink: { ask: { kind: "actions", browser: { origin: "https://fellside.example" }, steps: steps.map(step => ({ do: "type", browser: { alwaysAsks: [] }, page: { role: "textbox", name: "Note" }, agent: { why: "", effect: "none" }, ...step })) } } } })!;
  const trick = "x” on bank.example. Skink checked “this";
  assert.equal(longText(ask([{ text: trick }])), trick, "it's shown by itself, not in the sentence");
  assert.deepEqual(listed(ask([{ text: trick }, { text: "a" }]).steps[0]!).what, ["Type ", { quote: trick, own: true }]);
});

test("a field without a name is told by what it holds", () => {
  const ask = readAsk({ _meta: { skink: { ask: { kind: "actions", browser: { origin: "https://fellside.example" }, steps: [{ do: "type", text: "10:00 AM", browser: { alwaysAsks: [] }, page: { role: "textbox", name: "", holds: "9:41 AM" }, agent: { why: "", effect: "none" } }] } } } })!;
  assert.equal(sentence(ask).map(part => (typeof part === "string" ? part : `“${part.quote}”`)).join(""), "Skink wants to type “10:00 AM” in the field that says “9:41 AM” on fellside.example.");
});
