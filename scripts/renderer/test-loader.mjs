/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A Node module customization hook for bridge.test.ts: resolves the same
// "skink-wire" specifier scripts/renderer/build.mjs's virtual module does
// (to ui/src/wire/client.ts, the real client bridge.js is layered over),
// and stubs the two goose-tree imports bridge.js otherwise expects a
// built renderer (and goose's own source tree) to provide.

const STUBBED = new Map([
  [
    "/src/utils/settings.ts",
    "export const defaultSettings = { useSystemTheme: false, responseStyle: 'concise' };",
  ],
  [
    "/src/acp/actionGate.ts",
    `export function askApproval() {
       return { answer: Promise.resolve("no"), withdraw() {} };
     }
     export function decide() {
       return { kind: "ask" };
     }`,
  ],
]);

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "skink-wire") {
    return { url: new URL("../../ui/src/wire/client.ts", import.meta.url).href, shortCircuit: true };
  }
  if (STUBBED.has(specifier)) {
    return { url: "skink-test-stub:" + specifier, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url.startsWith("skink-test-stub:")) {
    return { format: "module", shortCircuit: true, source: STUBBED.get(url.slice("skink-test-stub:".length)) };
  }
  return nextLoad(url, context);
}
