// Composer dictation: local mono PCM (16 kHz) in, final text out. This has no
// agent or provider connection. The caller supplies the local recognizer.
export const DICTATION_RATE = 16_000;
const QUIET = DICTATION_RATE * 0.8;
const MIN_VOICE = DICTATION_RATE * 0.2;
const MAX_PHRASE = DICTATION_RATE * 18;
const MAX_PENDING = 4;

export type DictationState =
  | { status: "idle" | "starting" | "listening" }
  | { status: "transcribing"; listening: boolean }
  | { status: "failed"; reason: "microphone" | "recognition" | "queue" };
export type RecognizeDictation = (mono16k: Float32Array, signal: AbortSignal) => Promise<string>;
export type CaptureDictation = (
  samples: (mono16k: Float32Array) => void,
  signal: AbortSignal,
  failed: () => void,
) => Promise<() => void>;

export function dictationEdit(draft: string, heard: string, canSubmit = true): { append: string } | { submit: true } | null {
  const words = heard.trim(), text = draft.trim();
  if (!words) return null;
  if (canSubmit && /^submit\.?$/i.test(words)) return text ? { submit: true } : null;
  return { append: text ? `${text} ${words}` : words };
}

function loud(block: Float32Array): boolean {
  let power = 0;
  for (const sample of block) power += sample * sample;
  return power > block.length * 0.015 ** 2;
}

export function createDictation({ capture, open, onState, onWords }: {
  capture: CaptureDictation;
  open: (signal: AbortSignal) => Promise<RecognizeDictation>;
  onState: (state: DictationState) => void;
  onWords: (words: string, canSubmit: boolean) => void;
}) {
  type Take = {
    abort: AbortController; close?: () => void; listening: boolean;
    blocks: Float32Array[]; count: number; voiced: number; quiet: number;
    continued: boolean; pending: number; queue: Promise<void>;
    recognize?: RecognizeDictation;
  };
  let active: Take | null = null;

  function end(state: DictationState) {
    const take = active;
    active = null;
    take?.abort.abort();
    take?.close?.();
    if (take) take.blocks = [];
    onState(state);
  }

  function flush(take: Take, mode: "pause" | "stop" | "limit") {
    const { blocks, count, voiced, continued, recognize } = take;
    // “Submit” is special only as a whole utterance, not the final word in
    // a long utterance the decoder needed to take in pieces.
    const canSubmit = mode !== "limit" && !continued;
    take.continued = mode === "limit";
    take.blocks = [];
    take.count = take.voiced = 0;
    if (mode !== "limit") take.quiet = 0;
    if (!recognize || !voiced || (mode === "pause" && !continued && voiced < MIN_VOICE)) return;
    if (take.pending >= MAX_PENDING) return end({ status: "failed", reason: "queue" });
    const pcm = new Float32Array(count);
    let offset = 0;
    for (const block of blocks) { pcm.set(block, offset); offset += block.length; }
    take.pending++;
    onState({ status: "transcribing", listening: take.listening });
    take.queue = take.queue.then(async () => {
      if (active !== take) return;
      const words = await recognize(pcm, take.abort.signal);
      if (active !== take) return;
      if (words.trim()) onWords(words, canSubmit);
      if (active !== take || --take.pending) return;
      if (take.listening) onState({ status: "listening" });
      else end({ status: "idle" });
    }).catch(() => {
      if (active === take) end({ status: "failed", reason: "recognition" });
    });
  }

  function receive(take: Take, block: Float32Array) {
    if (active !== take || !take.listening || !block.length) return;
    const speech = loud(block);
    if (!speech && !take.count && !take.continued) return;
    // A block may straddle the recognizer limit. Send the prefix, then keep
    // the rest as part of the same utterance, with no gap or repeated PCM.
    let offset = 0;
    while (offset < block.length && active === take) {
      const size = Math.min(block.length - offset, MAX_PHRASE - take.count);
      take.blocks.push(block.slice(offset, offset + size));
      take.count += size;
      offset += size;
      if (speech) {
        take.voiced += size;
        take.quiet = 0;
      } else if ((take.quiet += size) >= QUIET) {
        flush(take, "pause");
        return; // remaining silence isn't another phrase
      }
      if (take.count === MAX_PHRASE) flush(take, "limit");
    }
  }

  return {
    async start() {
      if (active) return;
      const take: Take = {
        abort: new AbortController(), listening: false, blocks: [],
        count: 0, voiced: 0, quiet: 0, continued: false, pending: 0, queue: Promise.resolve(),
      };
      active = take;
      onState({ status: "starting" });
      try {
        take.recognize = await open(take.abort.signal);
        if (active !== take) return;
        const close = await capture(block => receive(take, block), take.abort.signal, () => {
          if (active === take) end({ status: "failed", reason: "microphone" });
        });
        if (active !== take) return close();
        take.close = close;
        take.listening = true;
        onState({ status: "listening" });
      } catch {
        if (active === take) end({ status: "failed", reason: take.recognize ? "microphone" : "recognition" });
      }
    },
    stop() {
      const take = active;
      if (!take) return;
      if (!take.listening) return end({ status: "idle" });
      take.listening = false;
      take.close?.();
      take.close = undefined;
      flush(take, "stop");
      if (active !== take) return;
      if (take.pending) onState({ status: "transcribing", listening: false });
      else end({ status: "idle" });
    },
    cancel() { end({ status: "idle" }); },
  };
}
