import assert from "node:assert/strict";
import { test } from "node:test";
import { createDictation, dictationEdit, type DictationState } from "./dictation.ts";
import { openDictationMic } from "./dictationMic.ts";

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const block = (value: number, ms: number) => new Float32Array(ms * 16).fill(value);

function fixture({ waitForMic = false } = {}) {
  let feed = (_pcm: Float32Array) => {};
  let release = () => {};
  let closes = 0;
  const states: DictationState[] = [];
  const jobs: { pcm: Float32Array; signal: AbortSignal; done: (text: string) => void; fail: () => void }[] = [];
  const heard: string[] = [];
  const canSubmit: boolean[] = [];
  const recorder = createDictation({
    async capture(samples) {
      feed = samples;
      if (waitForMic) await new Promise<void>(resolve => { release = resolve; });
      return () => { closes++; };
    },
    open: async () => (pcm, signal) => new Promise((done, reject) => jobs.push({ pcm, signal, done, fail: () => reject(new Error("failed")) })),
    onState: state => states.push(state),
    onWords: (text, submit) => { heard.push(text); canSubmit.push(submit); },
  });
  return { recorder, states, jobs, heard, canSubmit, feed: (value: number, ms: number) => feed(block(value, ms)),
    release: () => release(), closes: () => closes };
}

test("dictation appends to the live draft, with a separate exact submit command", () => {
  assert.deepEqual(dictationEdit("  typed meanwhile  ", " more words "), { append: "typed meanwhile more words" });
  assert.deepEqual(dictationEdit("typed", " SUBMIT. "), { submit: true });
  assert.equal(dictationEdit(" ", "submit"), null);
  assert.equal(dictationEdit("typed", " "), null);
  assert.deepEqual(dictationEdit("dictated words", "submit", false), { append: "dictated words submit" });
  assert.deepEqual(dictationEdit("", "submit this"), { append: "submit this" });
});

test("explicit start, 800 ms of quiet, then recognize each completed phrase in order", async () => {
  const f = fixture();
  assert.equal(f.states.length, 0);
  await f.recorder.start();
  f.feed(0, 1000);
  assert.equal(f.jobs.length, 0);
  f.feed(0.1, 240);
  f.feed(0, 799);
  await tick();
  assert.equal(f.jobs.length, 0);
  f.feed(0, 1);
  await tick();
  assert.equal(f.jobs.length, 1);
  assert.deepEqual(f.states.map(s => s.status), ["starting", "listening", "transcribing"]);
  f.feed(0.1, 240);
  f.feed(0, 800);
  await tick();
  assert.equal(f.jobs.length, 1);
  f.jobs[0].done("first");
  await tick();
  f.jobs[1].done("second");
  await tick();
  assert.deepEqual(f.heard, ["first", "second"]);
  assert.equal(f.states.at(-1)?.status, "listening");
  f.recorder.cancel();
});

test("stop releases the mic at once and transcribes the unsplit final phrase", async () => {
  const f = fixture();
  await f.recorder.start();
  f.feed(0.1, 240);
  f.recorder.stop();
  assert.equal(f.closes(), 1);
  f.feed(0.1, 1000);
  await tick();
  assert.equal(f.jobs.length, 1);
  assert.equal(f.jobs[0].pcm.length, 240 * 16);
  f.jobs[0].done("last phrase");
  await tick();
  assert.deepEqual(f.heard, ["last phrase"]);
  assert.equal(f.states.at(-1)?.status, "idle");
});

test("leaving the composer discards a running result and stops capture", async () => {
  const f = fixture();
  await f.recorder.start();
  f.feed(0.1, 240);
  f.feed(0, 800);
  await tick();
  f.recorder.cancel();
  assert.equal(f.closes(), 1);
  assert.equal(f.jobs[0].signal.aborted, true);
  await f.recorder.start();
  f.jobs[0].done("submit");
  await tick();
  assert.deepEqual(f.heard, []);
  f.recorder.cancel();
});

test("cancel during microphone acquisition releases a late stream", async () => {
  const f = fixture({ waitForMic: true });
  const pending = f.recorder.start();
  await tick();
  f.recorder.cancel();
  f.release();
  await pending;
  assert.equal(f.closes(), 1);
  assert.equal(f.states.at(-1)?.status, "idle");
});

test("a missing preferred mic falls back to the default, but denied permission does not", async () => {
  for (const reason of ["NotFoundError", "OverconstrainedError", "NotAllowedError"]) {
    const attempts: (string | undefined)[] = [];
    const stream = {} as MediaStream;
    const result = openDictationMic({
      async getUserMedia(options) {
        const device = (options?.audio as MediaTrackConstraints).deviceId as { exact?: string } | undefined;
        attempts.push(device?.exact);
        if (device) throw new DOMException("test", reason);
        return stream;
      },
    }, "headset", new AbortController().signal);
    if (reason === "NotAllowedError") {
      await assert.rejects(result, { name: reason });
      assert.deepEqual(attempts, ["headset"]);
    } else {
      assert.equal(await result, stream);
      assert.deepEqual(attempts, ["headset", undefined]);
    }
  }
});

test("long dictation sends consecutive chunks without dropping samples or treating the tail as submit", async () => {
  const f = fixture();
  await f.recorder.start();
  f.feed(0.1, 18001);
  await tick();
  assert.equal(f.jobs[0].pcm.length, 18000 * 16);
  f.feed(0.1, 240);
  f.feed(0, 800);
  f.jobs[0].done("first part");
  await tick();
  assert.equal(f.jobs[1].pcm.length, (1 + 240 + 800) * 16);
  f.jobs[1].done("submit");
  await tick();
  assert.deepEqual(f.heard, ["first part", "submit"]);
  assert.deepEqual(f.canSubmit, [false, false]);
  assert.equal(f.closes(), 0);
  f.feed(0.1, 240);
  f.feed(0, 800);
  await tick();
  f.jobs[2].done("submit");
  await tick();
  assert.deepEqual(f.canSubmit, [false, false, true]);
  f.recorder.cancel();
});

test("recognition failure is visible and releases the microphone", async () => {
  const f = fixture();
  await f.recorder.start();
  f.feed(0.1, 240);
  f.feed(0, 800);
  await tick();
  f.jobs[0].fail();
  await tick();
  assert.equal(f.closes(), 1);
  assert.equal(f.states.at(-1)?.status, "failed");
  await f.recorder.start();
  assert.equal(f.states.at(-1)?.status, "listening");
  f.recorder.cancel();
});
