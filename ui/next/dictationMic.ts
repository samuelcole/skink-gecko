import { DICTATION_RATE, type CaptureDictation, type RecognizeDictation } from "./dictation.ts";

export type LocalDictation = {
  /** Whether this window also takes spoken commands. */
  commands?: boolean;
  open: (signal: AbortSignal) => Promise<RecognizeDictation>;
  preferredMic?: () => string | undefined;
  setPreferredMic?: (id: string | null) => void;
  microphoneStatus?: () => "allowed" | "ask" | "denied";
  microphoneAllowed?: () => boolean | Promise<boolean>;
};

export async function openDictationMic(
  media: Pick<MediaDevices, "getUserMedia">,
  preferred: string | undefined,
  signal: AbortSignal,
): Promise<MediaStream> {
  signal.throwIfAborted();
  const audio = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  try {
    return await media.getUserMedia({ audio: preferred ? { ...audio, deviceId: { exact: preferred } } : audio });
  } catch (error) {
    // Firefox can return a MediaStreamError rather than a DOMException.
    const name = (error as { name?: unknown } | null)?.name;
    if (!preferred || (name !== "NotFoundError" && name !== "OverconstrainedError")) throw error;
    signal.throwIfAborted();
    return media.getUserMedia({ audio });
  }
}

export async function checkDictationMicrophone(allowed: LocalDictation["microphoneAllowed"], signal: AbortSignal) {
  signal.throwIfAborted();
  if (allowed && !await allowed()) throw new DOMException("Microphone access was denied", "NotAllowedError");
  signal.throwIfAborted();
}

export function captureDictationMic({ preferredMic, microphoneAllowed }: LocalDictation): CaptureDictation {
  return async (samples, signal, failed, noSignal) => {
    let stream: MediaStream | undefined;
    let ctx: AudioContext | undefined;
    let worklet: AudioWorkletNode | undefined;
    let waiting: ReturnType<typeof setTimeout> | undefined;
    let heardSignal = false;
    const close = () => {
      signal.removeEventListener("abort", close);
      clearTimeout(waiting);
      if (worklet) {
        worklet.port.onmessage = null;
        worklet.port.close();
        worklet.disconnect();
        worklet = undefined;
      }
      for (const track of stream?.getTracks() ?? []) {
        track.removeEventListener("ended", failed);
        track.stop();
      }
      stream = undefined;
      void ctx?.close().catch(() => {});
      ctx = undefined;
    };
    signal.addEventListener("abort", close, { once: true });
    try {
      await checkDictationMicrophone(microphoneAllowed, signal);
      stream = await openDictationMic(navigator.mediaDevices, preferredMic?.(), signal);
      signal.throwIfAborted();
      const track = stream.getAudioTracks()[0];
      if (track?.readyState !== "live") throw new Error("No live microphone track");
      track.addEventListener("ended", failed, { once: true });
      ctx = new AudioContext({ sampleRate: DICTATION_RATE });
      if (ctx.sampleRate !== DICTATION_RATE) throw new Error("Unsupported microphone sample rate");
      await ctx.audioWorklet.addModule("chrome://browser/content/skink/next/dictation-worklet.mjs");
      signal.throwIfAborted();
      worklet = new AudioWorkletNode(ctx, "skink-dictation");
      worklet.port.onmessage = (event: MessageEvent<Float32Array>) => {
        if (!heardSignal && event.data.some(value => value !== 0)) {
          heardSignal = true;
          clearTimeout(waiting);
          noSignal(false);
        }
        samples(event.data);
      };
      const silent = ctx.createGain();
      silent.gain.value = 0;
      ctx.createMediaStreamSource(stream).connect(worklet).connect(silent).connect(ctx.destination);
      await ctx.resume();
      signal.throwIfAborted();
      if (!heardSignal) waiting = setTimeout(() => noSignal(true), 1000);
      return close;
    } catch (error) {
      close();
      throw error;
    }
  };
}
