import { DICTATION_RATE, type CaptureDictation, type RecognizeDictation } from "./dictation.ts";

export type LocalDictation = {
  open: (signal: AbortSignal) => Promise<RecognizeDictation>;
  preferredMic?: () => string | undefined;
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
    if (!preferred || !(error instanceof DOMException) ||
        !["NotFoundError", "OverconstrainedError"].includes(error.name)) throw error;
    signal.throwIfAborted();
    return media.getUserMedia({ audio });
  }
}

export function captureDictationMic(preferred: LocalDictation["preferredMic"]): CaptureDictation {
  return async (samples, signal, failed) => {
    let stream: MediaStream | undefined;
    let ctx: AudioContext | undefined;
    let worklet: AudioWorkletNode | undefined;
    const close = () => {
      signal.removeEventListener("abort", close);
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
      stream = await openDictationMic(navigator.mediaDevices, preferred?.(), signal);
      signal.throwIfAborted();
      const track = stream.getAudioTracks()[0];
      if (track?.readyState !== "live") throw new Error("No live microphone track");
      track.addEventListener("ended", failed, { once: true });
      ctx = new AudioContext({ sampleRate: DICTATION_RATE });
      if (ctx.sampleRate !== DICTATION_RATE) throw new Error("Unsupported microphone sample rate");
      await ctx.audioWorklet.addModule("chrome://browser/content/skink/next/dictation-worklet.mjs");
      signal.throwIfAborted();
      worklet = new AudioWorkletNode(ctx, "skink-dictation");
      worklet.port.onmessage = (event: MessageEvent<Float32Array>) => samples(event.data);
      const silent = ctx.createGain();
      silent.gain.value = 0;
      ctx.createMediaStreamSource(stream).connect(worklet).connect(silent).connect(ctx.destination);
      await ctx.resume();
      signal.throwIfAborted();
      return close;
    } catch (error) {
      close();
      throw error;
    }
  };
}
