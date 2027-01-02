import { checkDictationMicrophone, openDictationMic, type LocalDictation } from "./dictationMic.ts";

export type Microphone = { id: string; label: string };

export function microphoneChoices(devices: Pick<MediaDeviceInfo, "kind" | "deviceId" | "label">[]): Microphone[] {
  const inputs = new Map<string, Microphone>();
  for (const device of devices) {
    const id = device.deviceId;
    if (device.kind !== "audioinput" || !id || id.length > 512 || id === "default" || inputs.has(id)) continue;
    inputs.set(id, { id, label: device.label || `Microphone ${inputs.size + 1}` });
  }
  return [...inputs.values()];
}

export async function settingsMicrophone(
  source: LocalDictation, media: Pick<MediaDevices, "getUserMedia">, id: string | undefined, signal: AbortSignal,
): Promise<MediaStream> {
  await checkDictationMicrophone(source.microphoneAllowed, signal);
  const stream = await openDictationMic(media, id, signal);
  if (signal.aborted) {
    for (const track of stream.getTracks()) track.stop();
    signal.throwIfAborted();
  }
  return stream;
}

// Goose's test shows the input level only: no audio plays, is saved, or goes
// to the recognizer. Keep its gain and five-second window.
export const MICROPHONE_TEST_MS = 5000;
export function microphoneLevel(wave: Uint8Array): number {
  if (!wave.length) return 0;
  let squares = 0;
  for (const sample of wave) squares += ((sample - 128) / 128) ** 2;
  return Math.min(1, Math.sqrt(squares / wave.length) * 5);
}
