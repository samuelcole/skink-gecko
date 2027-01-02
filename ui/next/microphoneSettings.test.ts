import assert from "node:assert/strict";
import { test } from "node:test";
import { microphoneChoices, microphoneLevel, settingsMicrophone } from "./microphoneSettings.ts";

const source = { open: async () => async () => "" };
const turn = () => new Promise<void>(resolve => setImmediate(resolve));

test("the chooser lists each real input once and labels an unnamed device", () => {
  assert.deepEqual(microphoneChoices([
    { kind: "audiooutput", deviceId: "out", label: "speaker" },
    { kind: "audioinput", deviceId: "", label: "not authorized" },
    { kind: "audioinput", deviceId: "default", label: "default" },
    { kind: "audioinput", deviceId: "headset", label: "Headset" },
    { kind: "audioinput", deviceId: "headset", label: "duplicate" },
    { kind: "audioinput", deviceId: "usb", label: "" },
  ]), [{ id: "headset", label: "Headset" }, { id: "usb", label: "Microphone 2" }]);
});

test("test capture checks access, uses the chosen device, and stops a late stream", async () => {
  const signal = new AbortController();
  const calls: string[] = [];
  let device: ((stream: MediaStream) => void) | undefined;
  const pending = settingsMicrophone({ ...source, microphoneAllowed: async () => { calls.push("permission"); return true; } }, {
    async getUserMedia(constraints) {
      calls.push((constraints?.audio as { deviceId: { exact: string } }).deviceId.exact);
      return new Promise(resolve => { device = resolve; });
    },
  }, "headset", signal.signal);
  await turn();
  signal.abort();
  assert.ok(device);
  device({ getTracks: () => [{ stop() { calls.push("stop"); } }] } as unknown as MediaStream);
  await assert.rejects(pending, { name: "AbortError" });
  assert.deepEqual(calls, ["permission", "headset", "stop"]);
});

test("the microphone meter is quiet at zero and bounded at full volume", () => {
  assert.equal(microphoneLevel(Uint8Array.of(128, 128)), 0);
  assert.equal(microphoneLevel(Uint8Array.of(0, 255)), 1);
  assert.equal(microphoneLevel(Uint8Array.of(120, 136)), 0.3125);
});
