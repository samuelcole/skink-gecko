import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { createDictation, dictationEdit, type DictationState } from "./dictation.ts";
import { captureDictationMic, openDictationMic } from "./dictationMic.ts";

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const block = (value: number, ms: number) => new Float32Array(ms * 16).fill(value);

function fixture({ waitForMic = false, mode = "dictation", turn }: { waitForMic?: boolean; mode?: "dictation" | "commands"; turn?: () => Promise<void> } = {}) {
  let feed = (_pcm: Float32Array) => {};
  let noSignal = (_waiting: boolean) => {};
  let release = () => {};
  let closes = 0;
  const states: DictationState[] = [];
  const jobs: { pcm: Float32Array; signal: AbortSignal; done: (text: string) => void; fail: () => void }[] = [];
  const heard: string[] = [];
  const canSubmit: boolean[] = [];
  const recorder = createDictation({
    mode,
    async capture(samples, _signal, _failed, waiting) {
      feed = samples;
      noSignal = waiting;
      if (waitForMic) await new Promise<void>(resolve => { release = resolve; });
      return () => { closes++; };
    },
    open: async () => (pcm, signal) => new Promise((done, reject) => jobs.push({ pcm, signal, done, fail: () => reject(new Error("failed")) })),
    onState: state => states.push(state),
    onWords: (text, submit) => { heard.push(text); canSubmit.push(submit); return turn?.(); },
  });
  return { recorder, states, jobs, heard, canSubmit, feed: (value: number, ms: number) => feed(block(value, ms)),
    noSignal: (waiting: boolean) => noSignal(waiting), release: () => release(), closes: () => closes };
}

test("recognizer timeouts from another global have a distinct message", async () => {
  const timeout = runInNewContext('Object.assign(new Error("timed out"), { name: "TimeoutError" })');
  const states: DictationState[] = [];
  const recorder = createDictation({
    async capture() { return assert.fail("no mic after failed startup"); },
    async open() { throw timeout; },
    onState: state => states.push(state),
    onWords: () => {},
  });
  await recorder.start();
  assert.deepEqual(states.at(-1), { status: "failed", reason: "timeout" });
});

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
        if (device) throw reason === "OverconstrainedError" ? { name: reason } : new DOMException("test", reason);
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

test("OS denial and cancellation during an OS prompt both prevent capture", async () => {
  const a = new AbortController();
  let answer: (allowed: boolean) => void = () => assert.fail("didn't ask");
  const capture = captureDictationMic({ open: async () => async () => "", microphoneAllowed: () => new Promise(resolve => { answer = resolve; }) });
  const pending = capture(() => {}, a.signal, () => {}, () => {});
  answer(false);
  await assert.rejects(pending, { name: "NotAllowedError" });
  const leaving = capture(() => {}, a.signal, () => {}, () => {});
  a.abort();
  answer(true);
  await assert.rejects(leaving, { name: "AbortError" });
});

test("the microphone signal warning clears when audio arrives", async () => {
  const f = fixture();
  await f.recorder.start();
  f.noSignal(true);
  assert.deepEqual(f.states.at(-1), { status: "listening", warning: "no-signal" });
  f.noSignal(false);
  assert.equal(f.states.at(-1)?.warning, undefined);
  f.recorder.cancel();
});

test("spoken commands use the old pause and never decode an overlong command's tail", async () => {
  const f = fixture({ mode: "commands" });
  await f.recorder.start();
  f.feed(0.1, 18000);
  f.feed(0.1, 240);
  f.feed(0, 550);
  await tick();
  assert.equal(f.jobs.length, 0);
  assert.equal(f.states.at(-1)?.warning, "long-command");
  f.feed(0.006, 125);
  f.feed(0, 549);
  await tick();
  assert.equal(f.jobs.length, 0);
  f.feed(0, 1);
  await tick();
  f.jobs[0].done("scroll down");
  await tick();
  assert.deepEqual(f.heard, ["scroll down"]);
  assert.deepEqual(f.canSubmit, [false]);
  f.recorder.stop();
});

test("stopping spoken commands cancels queued work and ignores a late result", async () => {
  const f = fixture({ mode: "commands" });
  await f.recorder.start();
  for (let i = 0; i < 2; i++) { f.feed(0.1, 150); f.feed(0, 550); }
  await tick();
  assert.equal(f.jobs.length, 1);
  f.recorder.stop();
  assert.equal(f.closes(), 1);
  assert.equal(f.jobs[0].signal.aborted, true);
  f.jobs[0].done("late command");
  await tick();
  assert.deepEqual(f.heard, []);
  assert.equal(f.jobs.length, 1);
});

test("a command said while another is at work is dropped, not run later", async () => {
  let done = () => {};
  const f = fixture({ mode: "commands", turn: () => new Promise<void>(resolve => { done = resolve; }) });
  const say = () => { f.feed(0.1, 150); f.feed(0, 550); };
  await f.recorder.start();
  say();
  await tick();
  f.jobs[0].done("open the next page");
  await tick();
  assert.deepEqual(f.heard, ["open the next page"]);
  say();
  say();
  await tick();
  assert.deepEqual(f.states.at(-1), { status: "transcribing", listening: true, warning: "command-busy" });
  done(); // finished, or the person pressed Stop
  await tick();
  assert.equal(f.jobs.length, 1, "nothing was held");
  assert.deepEqual(f.states.at(-1), { status: "listening", warning: "command-busy" });
  say();
  await tick();
  f.jobs[1].done("scroll down");
  await tick();
  assert.deepEqual(f.heard, ["open the next page", "scroll down"]);
  assert.equal(f.states.at(-1)?.warning, undefined);
  f.recorder.cancel();
});

test("a command begun before Stop, and finished after it, is dropped too", async () => {
  let done = () => {};
  const f = fixture({ mode: "commands", turn: () => new Promise<void>(resolve => { done = resolve; }) });
  await f.recorder.start();
  f.feed(0.1, 150);
  f.feed(0, 550);
  await tick();
  f.feed(0.1, 150); // already speaking as the turn starts
  f.jobs[0].done("open the next page");
  await tick();
  done();
  await tick();
  f.feed(0.1, 150);
  f.feed(0, 550);
  await tick();
  assert.equal(f.jobs.length, 1);
  assert.equal(f.states.at(-1)?.warning, "command-busy");
  f.recorder.cancel();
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

test("a short yes is sent after silence even with less than 200 ms of voiced samples", async () => {
  const f = fixture();
  await f.recorder.start();
  f.feed(0.1, 125);
  f.feed(0, 800);
  await tick();
  assert.equal(f.jobs.length, 1);
  f.jobs[0].done("Yes.");
  await tick();
  assert.deepEqual(f.heard, ["Yes."]);
  f.recorder.cancel();
});

test("long speech splits at a quiet recent block and keeps the exact remainder", async () => {
  const f = fixture();
  await f.recorder.start();
  f.feed(0.1, 17700);
  f.feed(0, 20);
  f.feed(0.2, 280);
  await tick();
  assert.equal(f.jobs[0].pcm.length, 17720 * 16);
  f.recorder.stop();
  f.jobs[0].done("before");
  await tick();
  assert.deepEqual(f.jobs[1].pcm, block(0.2, 280));
  f.jobs[1].done("after");
  await tick();
  assert.deepEqual(f.heard, ["before", "after"]);
});

test("a fifth waiting phrase does not erase earlier phrases", async () => {
  const f = fixture();
  await f.recorder.start();
  for (let i = 0; i < 6; i++) {
    f.feed(0.1, 240);
    f.feed(0, 800);
  }
  for (let i = 0; i < 6; i++) {
    await tick();
    assert.ok(f.jobs[i]);
    f.jobs[i].done(`phrase ${i}`);
  }
  await tick();
  assert.deepEqual(f.heard, Array.from({ length: 6 }, (_, i) => `phrase ${i}`));
  assert.equal(f.states.at(-1)?.warning, undefined);
  assert.equal(f.closes(), 0);
  f.recorder.cancel();
});

test("a full queue stops capture visibly and drains every accepted phrase", async () => {
  const f = fixture();
  await f.recorder.start();
  for (let i = 0; i < 8; i++) {
    f.feed(0.1, 240);
    f.feed(0, 800);
  }
  assert.equal(f.closes(), 1);
  assert.deepEqual(f.states.at(-1), { status: "transcribing", listening: false, warning: "queue" });
  for (let i = 0; i < 8; i++) {
    await tick();
    f.jobs[i].done(`phrase ${i}`);
  }
  await tick();
  assert.deepEqual(f.heard, Array.from({ length: 8 }, (_, i) => `phrase ${i}`));
  assert.deepEqual(f.states.at(-1), { status: "idle", warning: "queue" });
});

test("one failed phrase does not discard later speech or release the microphone", async () => {
  const f = fixture();
  await f.recorder.start();
  f.feed(0.1, 240);
  f.feed(0, 800);
  await tick();
  f.feed(0.1, 240);
  f.feed(0, 800);
  f.jobs[0].fail();
  await tick();
  assert.equal(f.closes(), 0);
  assert.ok(f.jobs[1]);
  f.jobs[1].done("second phrase");
  await tick();
  assert.deepEqual(f.heard, ["second phrase"]);
  assert.deepEqual(f.states.at(-1), { status: "listening", warning: "recognition" });
  f.recorder.cancel();
});
