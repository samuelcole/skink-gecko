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

export async function openParakeet(signal, launch) {
  signal.throwIfAborted();
  const proc = await launch();
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    void proc.kill().catch(() => {});
  };
  signal.addEventListener("abort", stop, { once: true });
  async function recognize(samples) {
    signal.throwIfAborted();
    if (!samples.length || samples.length > 20 * RATE) throw new Error("Invalid audio length");
    await proc.stdin.write(encode(samples));
    const words = await line(proc);
    signal.throwIfAborted();
    return words;
  }
  try {
    signal.throwIfAborted();
    if (await line(proc) !== "ready") throw new Error("Could not load model");
    // Warm up before indicating that a person can start speaking.
    await recognize(new Float32Array(RATE));
    return recognize;
  } catch (error) {
    signal.removeEventListener("abort", stop);
    stop();
    throw error;
  }
}

export function parakeetDir() {
  return PathUtils.join(Services.dirsvc.get("GreD", Ci.nsIFile).path, "bin", "parakeet");
}

export function openPackagedParakeet(signal) {
  const dir = parakeetDir();
  const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
  return openParakeet(signal, () => Subprocess.call({
    command: PathUtils.join(dir, "recognize"),
    arguments: [PathUtils.join(dir, "p110")],
    environment: { PATH: "/usr/bin:/bin" },
  }));
}

export async function localDictation() {
  if (Services.appinfo.OS !== "Darwin" || !await IOUtils.exists(PathUtils.join(parakeetDir(), "recognize"))) return null;
  return { open: openPackagedParakeet };
}
