/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// One recognizer per listening session. The only input is bounded mono PCM;
// the only reply is text. No shell, page, agent, provider, or temporary file.
const RATE = 16000;

export async function line(proc) {
  let value = "";
  while (!value.endsWith("\n")) {
    const part = await proc.stdout.readString();
    if (!part || value.length + part.length > 8192) throw new Error("Transcription stopped");
    value += part;
  }
  return value.trim();
}

export function encode(samples) {
  const buffer = new ArrayBuffer(4 + samples.byteLength);
  new DataView(buffer).setUint32(0, samples.length, true);
  new Float32Array(buffer, 4).set(samples);
  return buffer;
}

export async function openParakeet(signal, launch, timers = globalThis, timeoutMs = 8000) {
  signal.throwIfAborted();
  let proc;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    signal.removeEventListener("abort", stop);
    if (proc) void proc.kill().catch(() => {});
  };
  signal.addEventListener("abort", stop, { once: true });
  async function bounded(work) {
    signal.throwIfAborted();
    let alarm, abort;
    try {
      return await Promise.race([work(), new Promise((_, reject) => {
        abort = () => reject(signal.reason);
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
        alarm = timers.setTimeout(() => {
          const error = new Error("Dictation took too long");
          error.name = "TimeoutError";
          reject(error);
        }, timeoutMs);
      })]);
    } catch (error) {
      stop();
      throw error;
    } finally {
      if (alarm !== undefined) timers.clearTimeout(alarm);
      if (abort) signal.removeEventListener("abort", abort);
    }
  }
  async function recognize(samples) {
    signal.throwIfAborted();
    if (stopped) throw new Error("Transcription stopped");
    if (!samples.length || samples.length > 20 * RATE) throw new Error("Invalid audio length");
    return bounded(async () => {
      await proc.stdin.write(encode(samples));
      const words = await line(proc);
      signal.throwIfAborted();
      return words;
    });
  }
  await bounded(async () => {
    const launched = await launch();
    if (stopped) {
      void launched.kill().catch(() => {});
      signal.throwIfAborted();
      return;
    }
    proc = launched;
    if (await line(proc) !== "ready") throw new Error("Could not load model");
  });
  // Warm up before indicating that a person can start speaking.
  await recognize(new Float32Array(RATE));
  return recognize;
}

export function parakeetDir() {
  return PathUtils.join(Services.dirsvc.get("GreD", Ci.nsIFile).path, "bin", "parakeet");
}

export function openPackagedParakeet(signal) {
  const dir = parakeetDir();
  const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
  const timers = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
  return openParakeet(signal, () => Subprocess.call({
    command: PathUtils.join(dir, "recognize"),
    arguments: [PathUtils.join(dir, "p110")],
    environment: { PATH: "/usr/bin:/bin" },
  }), timers);
}

export async function allowMicrophone(permissions) {
  const mic = {};
  permissions.getMediaCapturePermissionState({}, mic);
  if (mic.value === permissions.PERMISSION_STATE_NOTDETERMINED) {
    return permissions.requestAudioCapturePermission();
  }
  return mic.value === permissions.PERMISSION_STATE_AUTHORIZED;
}

export async function recoveringRecognizer(signal, open) {
  let recognize = await open(signal);
  return async samples => {
    signal.throwIfAborted();
    try {
      recognize ??= await open(signal);
      return await recognize(samples);
    } catch (error) {
      // A broken pipe can't take any more phrases. Let the next queued phrase
      // open its own pipe instead of giving up on the remaining audio.
      recognize = null;
      throw error;
    }
  };
}

export async function localDictation() {
  if (Services.appinfo.OS !== "Darwin" || !await IOUtils.exists(PathUtils.join(parakeetDir(), "recognize"))) return null;
  return {
    open: signal => recoveringRecognizer(signal, openPackagedParakeet),
    microphoneAllowed: () => Services.prefs.getBoolPref("media.navigator.streams.fake", false) ||
      allowMicrophone(Cc["@mozilla.org/ospermissionrequest;1"].getService(Ci.nsIOSPermissionRequest)),
  };
}
