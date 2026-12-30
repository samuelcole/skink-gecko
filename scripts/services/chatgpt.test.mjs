/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { test } from "node:test";

// Exercise the service's public picker against a saved profile, without
// needing Gecko's storage or letting the test contact a provider.
const id = "fixture";
const account = {id, tokens: {access: "fixture"}};
globalThis.ChromeUtils = {importESModule: () => ({})};
globalThis.PathUtils = {profileDir: "fixture", join: (...parts) => parts.join("/")};
globalThis.IOUtils = {exists: async () => true,
  readUTF8: async () => JSON.stringify({active: id, accounts: [account]})};
globalThis.Ci = {};
globalThis.Cc = {"@mozilla.org/security/sdr;1": {getService: () => ({decryptString: text => text})}};
const { ChatGPT } = await import("./chatgpt.js");
const { applyRoute } = await import("./responses.js");
ChatGPT.fetch = () => assert.fail("Unexpected provider request");

async function choices(catalog, stop) {
  Object.assign(account, {catalog, stop});
  return ChatGPT.capabilities(id);
}

const model = (levels, slug = "fixture") => ({model: slug, name: `${slug} Test`, levels});
const effort = (choices, stop = "Deep") => choices.find(choice => choice.stop === stop)?.effort;

test("an existing Deep selection uses high while Quick and Everyday stay the same", async () => {
  const {choices: options, selected, missing} = await choices([
    model(["low", "medium", "high", "xhigh", "max"]),
  ], "Deep");
  assert.equal(selected, "Deep");
  assert.equal(missing, false);
  assert.deepEqual(options.map(({stop, effort}) => [stop, effort]), [
    ["Quick", "low"], ["Everyday", "medium"], ["Deep", "high"],
  ]);
  const picked = options.find(({stop}) => stop === selected);
  const request = {};
  applyRoute(request, picked);
  assert.deepEqual(request, {model: "fixture", reasoning: {effort: "high"}});
  assert.equal(picked.name, "fixture Test");
});

test("Deep prefers the strongest level below high, then the lowest above it", async () => {
  const mini = model(["low", "medium"], "fixture-mini");
  const deepEffort = async levels => effort((await choices([mini, model(levels, "fixture-astra")])).choices);
  assert.equal(await deepEffort(["none", "low", "medium", "xhigh", "max"]), "medium");
  assert.equal(await deepEffort(["xhigh", "max"]), "xhigh");
  assert.equal(await deepEffort(["max"]), "max");
});

test("Deep is hidden when its model and effort duplicate Everyday", async () => {
  const {choices: options} = await choices([model(["low", "medium", "xhigh"])]);
  assert.deepEqual(options.map(({stop}) => stop), ["Quick", "Everyday"]);
});

test("a Deep model with no listed levels leaves effort up to the provider", async () => {
  const {choices: options} = await choices([model(["low", "medium"], "fixture-mini"), model([], "fixture-astra")]);
  const request = {};
  applyRoute(request, options.find(({stop}) => stop === "Deep"));
  assert.deepEqual(request, {model: "fixture-astra"});
});
