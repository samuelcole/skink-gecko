// Standalone DOM check (see scripts/test-composer-dictation.mjs).
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test, type TestContext } from "node:test";
import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ComposerDictation } from "./ComposerDictation.tsx";
import type { LocalDictation } from "./dictationMic.ts";

const require = createRequire(import.meta.url);
const { JSDOM } = require(process.env.SKINK_TEST_DOM || "jsdom");
const turn = () => new Promise<void>(resolve => setImmediate(resolve));

async function fixture(t: TestContext) {
  const window = new JSDOM("<div id='root'></div><input id='elsewhere'>").window;
  const doc = window.document as Document;
  // React DOM was loaded before the fake window and uses its input polyfill.
  Object.assign(window.HTMLElement.prototype, { attachEvent() {}, detachEvent() {} });
  let stopped = 0, submits = 0, mode: MessagePort["onmessage"] = null;
  let recognized: (words: string) => void = () => assert.fail("no audio");
  class Node {
    connect(node: Node) { return node; }
    disconnect() {}
  }
  class Worklet extends Node {
    port = { set onmessage(next: typeof mode) { mode = next; }, close() {} };
  }
  class Audio {
    sampleRate = 16000;
    audioWorklet = { async addModule() {} };
    destination = new Node();
    async resume() {}
    async close() {}
    createGain() { return Object.assign(new Node(), { gain: { value: 1 } }); }
    createMediaStreamSource() { return new Node(); }
  }
  const track = { readyState: "live", addEventListener() {}, removeEventListener() {}, stop() { stopped++; } };
  Object.defineProperty(window.navigator, "mediaDevices", { value: { async getUserMedia() {
    return { getTracks: () => [track], getAudioTracks: () => [track] };
  } } });
  const globals = { window, document: doc, navigator: window.navigator, AudioContext: Audio, AudioWorkletNode: Worklet };
  const saved = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  const source: LocalDictation = { async open() {
    return () => new Promise(resolve => { recognized = resolve; });
  } };
  function Composer({ visible }: { visible: boolean }) {
    const [draft, replace] = useState("typed");
    return <form><textarea id="draft" value={draft} readOnly />
      <ComposerDictation source={source} visible={visible} draft={draft} replace={replace} submit={() => { submits++; }}
        input={() => doc.querySelector<HTMLTextAreaElement>("#draft")} />
    </form>;
  }
  const root = createRoot(doc.querySelector("#root")!);
  t.after(async () => {
    flushSync(() => root.unmount());
    // Let React finish its scheduled DOM bookkeeping before removing window.
    await turn();
    await turn();
    window.close();
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  const render = (visible: boolean) => flushSync(() => root.render(<Composer visible={visible} />));
  render(true);
  const button = doc.querySelector<HTMLButtonElement>("[data-testid=dictate]")!;
  const draft = doc.querySelector<HTMLTextAreaElement>("#draft")!;
  flushSync(() => { button.click(); });
  await turn();
  assert.equal(button.getAttribute("aria-pressed"), "true");
  async function phrase() {
    mode?.call({} as MessagePort, new window.MessageEvent("message", { data: new Float32Array(2000).fill(.1) }));
    mode?.call({} as MessagePort, new window.MessageEvent("message", { data: new Float32Array(12800) }));
    await turn();
  }
  return { doc, render, button, draft, phrase, stopped: () => stopped, submits: () => submits,
    words: async (text: string) => { recognized(text); await turn(); } };
}

test("hiding the chat removes the mic button, releases capture, and ignores a late transcript", async t => {
  const f = await fixture(t);
  await f.phrase();
  await f.render(false);
  assert.equal(f.stopped(), 1);
  assert.equal(f.doc.querySelector("[data-testid=dictate]"), null);
  await f.words("late words");
  assert.equal(f.draft.value, "typed");
  await f.render(true);
  assert.equal(f.doc.querySelector("[data-testid=dictate]")?.getAttribute("aria-pressed"), "false");
});

test("DOM fullscreen stops dictation even while the conversation is open", async t => {
  const f = await fixture(t);
  await f.phrase();
  const late = f.words("submit"); // queues a result ahead of the attribute observer
  f.doc.documentElement.setAttribute("inDOMFullscreen", "true");
  await late;
  assert.equal(f.stopped(), 1);
  assert.equal(f.doc.querySelector("[data-testid=dictate]"), null);
  assert.equal(f.submits(), 0);
  assert.equal(f.draft.value, "typed");
  f.doc.documentElement.removeAttribute("inDOMFullscreen");
  await turn();
  assert.equal(f.doc.querySelector("[data-testid=dictate]")?.getAttribute("aria-pressed"), "false");
});

test("the composer adds words without taking focus from another field", async t => {
  const f = await fixture(t);
  const other = f.doc.querySelector<HTMLInputElement>("#elsewhere")!;
  other.focus();
  await f.phrase();
  await f.words("more words");
  assert.equal(f.draft.value, "typed more words");
  assert.equal(f.doc.activeElement?.id, "elsewhere");
  f.button.focus();
  await f.phrase();
  await f.words("even more");
  assert.equal(f.draft.value, "typed more words even more");
  assert.equal(f.doc.activeElement?.id, "draft");
  assert.equal(f.draft.selectionEnd, "typed more words even more".length);
});
