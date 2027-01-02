import assert from "node:assert/strict";
import { test } from "node:test";
import { allowMicrophone, localDictation, microphonePreference, openParakeet, recoveringRecognizer } from "../src/browser/base/content/skink/next/parakeet.sys.mjs";

function fake(replies) {
  const writes = [];
  let kills = 0;
  const proc = {
    stdin: { async write(buffer) { writes.push(buffer); } },
    stdout: { async readString() { return replies.shift() ?? ""; } },
    async kill() { kills++; },
  };
  return { proc, writes, kills: () => kills };
}

test("there is no dictation without both the switch and the speech files", async () => {
  const before = { Services: globalThis.Services, IOUtils: globalThis.IOUtils, PathUtils: globalThis.PathUtils, Ci: globalThis.Ci };
  let on, files;
  Object.assign(globalThis, {
    Ci: {},
    PathUtils: { join: (...parts) => parts.join("/") },
    IOUtils: { exists: async () => files },
    Services: {
      appinfo: { OS: "Darwin" },
      dirsvc: { get: () => ({ path: "/app" }) },
      prefs: { getBoolPref: (name, fallback) => (name === "skink.voice.enabled" ? on ?? fallback : fallback) },
    },
  });
  try {
    for ([on, files] of [[undefined, true], [false, true], [true, false], [undefined, false]]) {
      assert.equal(await localDictation(), null, `switch ${on}, files ${files}`);
    }
    [on, files] = [true, true];
    assert.ok(await localDictation());
  } finally {
    Object.assign(globalThis, before);
  }
});

test("Parakeet warms once and sends count plus float PCM through the existing pipe", async () => {
  const f = fake(["rea", "dy\n", "\n", "test phrase\n"]);
  const abort = new AbortController();
  const recognize = await openParakeet(abort.signal, async () => f.proc);
  assert.equal(new DataView(f.writes[0]).getUint32(0, true), 16000);
  assert.equal(f.writes.length, 1);
  assert.equal(await recognize(new Float32Array([0.25, -0.5])), "test phrase");
  assert.equal(f.writes.length, 2);
  assert.equal(new DataView(f.writes[1]).getUint32(0, true), 2);
  assert.deepEqual([...new Float32Array(f.writes[1], 4)], [0.25, -0.5]);
  await assert.rejects(recognize(new Float32Array(320001)), /audio length/i);
  assert.equal(f.writes.length, 2);
  abort.abort();
  assert.equal(f.kills(), 1);
  await assert.rejects(recognize(new Float32Array(1)), { name: "AbortError" });
});

test("a broken recognizer is stopped before the mic can open", async () => {
  const f = fake(["not ready\n"]);
  await assert.rejects(openParakeet(new AbortController().signal, async () => f.proc), /load model/i);
  assert.equal(f.kills(), 1);
  assert.deepEqual(f.writes, []);
});

test("cancelling startup also kills a subprocess that arrives late", async () => {
  const f = fake([]);
  const abort = new AbortController();
  const started = openParakeet(abort.signal, async () => {
    abort.abort();
    return f.proc;
  });
  await assert.rejects(started, { name: "AbortError" });
  assert.equal(f.kills(), 1);
  assert.deepEqual(f.writes, []);
});

test("an abort during decode withholds even a successful late line", async () => {
  const f = fake(["ready\n", "\n"]);
  const abort = new AbortController();
  const recognize = await openParakeet(abort.signal, async () => f.proc);
  f.proc.stdout.readString = async () => {
    abort.abort();
    return "submit\n";
  };
  await assert.rejects(recognize(new Float32Array(2)), { name: "AbortError" });
  assert.equal(f.kills(), 1);
});

test("a stalled decode times out, kills its helper once and lets the next phrase use a fresh pipe", async () => {
  const first = fake(["ready\n", "\n"]);
  const second = fake(["ready\n", "\n", "next phrase\n"]);
  const abort = new AbortController();
  const launched = [first.proc, second.proc];
  const recognize = await recoveringRecognizer(abort.signal, signal =>
    openParakeet(signal, async () => launched.shift(), globalThis, 15));
  first.proc.stdout.readString = () => new Promise(() => {});
  await assert.rejects(recognize(new Float32Array(4)), { name: "TimeoutError" });
  assert.equal(first.kills(), 1);
  assert.equal(await recognize(new Float32Array(4)), "next phrase");
  abort.abort();
  assert.equal(first.kills(), 1);
  assert.equal(second.kills(), 1);
});

test("the chooser uses the existing browser microphone preference and reads bad data as default", () => {
  const values = new Map();
  const mic = microphonePreference({
    getStringPref: (key, fallback) => values.get(key) ?? fallback,
    setStringPref: (key, value) => values.set(key, value),
    clearUserPref: key => values.delete(key),
  });
  assert.equal(mic.preferredMic(), undefined);
  mic.setPreferredMic("usb-key");
  assert.deepEqual([...values], [["skink.voice.voice_dictation_preferred_mic", '"usb-key"']]);
  assert.equal(mic.preferredMic(), "usb-key");
  assert.throws(() => mic.setPreferredMic("x".repeat(513)));
  values.set("skink.voice.voice_dictation_preferred_mic", "bad JSON");
  assert.equal(mic.preferredMic(), undefined);
  mic.setPreferredMic(null);
  assert.equal(values.size, 0);
});

test("Microphone permission asks only if not determined; denial never opens a device", async () => {
  let requests = 0;
  const permissions = {
    PERMISSION_STATE_NOTDETERMINED: 0,
    PERMISSION_STATE_AUTHORIZED: 3,
    getMediaCapturePermissionState(_cam, mic) { mic.value = status; },
    async requestAudioCapturePermission() { requests++; return false; },
  };
  let status = 3;
  assert.equal(await allowMicrophone(permissions), true);
  status = 1;
  assert.equal(await allowMicrophone(permissions), false);
  status = 2;
  assert.equal(await allowMicrophone(permissions), false);
  assert.equal(requests, 0);
  status = 0;
  assert.equal(await allowMicrophone(permissions), false);
  assert.equal(requests, 1);
});
