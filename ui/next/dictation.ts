// Composer dictation: local mono PCM (16 kHz) in, final text out. This has no
// agent or provider connection. The caller supplies the local recognizer.
export const DICTATION_RATE = 16_000;
const QUIET = DICTATION_RATE * 0.8;
const COMMAND_QUIET = DICTATION_RATE * 0.55;
const MIN_PHRASE = DICTATION_RATE * 0.2;
const MIN_COMMAND_VOICE = DICTATION_RATE * 0.12;
const MAX_PHRASE = DICTATION_RATE * 18;
const SPLIT_WINDOW = DICTATION_RATE * 0.5;
const MAX_PENDING = 8; // under 10 MiB of PCM even if every phrase hits the cap
const VOICED = 0.015 ** 2;

export type DictationWarning = "recognition" | "timeout" | "queue" | "no-signal" | "long-command" | "command-busy";
export type DictationState = (
  | { status: "idle" | "starting" | "listening" }
  | { status: "transcribing"; listening: boolean }
  | { status: "failed"; reason: "microphone" | "recognition" | "timeout" }
) & { warning?: DictationWarning };
export type RecognizeDictation = (mono16k: Float32Array, signal: AbortSignal) => Promise<string>;
export type CaptureDictation = (
  samples: (mono16k: Float32Array) => void,
  signal: AbortSignal,
  failed: () => void,
  noSignal: (waiting: boolean) => void,
) => Promise<() => void>;

export function dictationEdit(draft: string, heard: string, canSubmit = true): { append: string } | { submit: true } | null {
  const words = heard.trim(), text = draft.trim();
  if (!words) return null;
  if (canSubmit && /^submit\.?$/i.test(words)) return text ? { submit: true } : null;
  return { append: text ? `${text} ${words}` : words };
}

function power(block: Float32Array): number {
  let sum = 0;
  for (const sample of block) sum += sample * sample;
  return sum / block.length;
}
// The recognizer's Error belongs to a Gecko system module, not this window.
const timedOut = (error: unknown) => typeof error === "object" && error !== null && "name" in error && error.name === "TimeoutError";

type Frame = { pcm: Float32Array; power: number };

export function createDictation({ capture, open, onState, onWords, mode = "dictation" }: {
  mode?: "dictation" | "commands";
  capture: CaptureDictation;
  open: (signal: AbortSignal) => Promise<RecognizeDictation>;
  onState: (state: DictationState) => void;
  onWords: (words: string, canSubmit: boolean, signal: AbortSignal) => void | Promise<void>;
}) {
  const commands = mode === "commands";
  const quietLimit = commands ? COMMAND_QUIET : QUIET;
  type Take = {
    abort: AbortController; close?: () => void; listening: boolean;
    blocks: Frame[]; count: number; voiced: number; quiet: number;
    continued: boolean; pending: number; queue: Promise<void>;
    noise: number[]; discarding: boolean;
    /** A command is at work, and the phrase being said began before it ended. */
    answering: boolean; late: boolean;
    recognize?: RecognizeDictation; warning?: DictationWarning;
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

  function report(take: Take) {
    if (take.pending) onState({ status: "transcribing", listening: take.listening, warning: take.warning });
    else if (take.listening) onState({ status: "listening", warning: take.warning });
    else end(take.warning ? { status: "idle", warning: take.warning } : { status: "idle" });
  }

  function release(take: Take) {
    take.listening = false;
    take.close?.();
    take.close = undefined;
  }

  function flush(take: Take, mode: "pause" | "stop" | "limit") {
    const { blocks, count, voiced, continued, recognize, late } = take;
    take.late = false;
    // A fragment is never a command. Keep the tail on our side of the pipe.
    const canSubmit = !commands && mode !== "limit" && !continued;
    take.continued = mode === "limit";
    let split = blocks.length, length = count;
    if (mode === "limit") {
      // Prefer the end of the quietest recent block. If nothing is quieter,
      // use the limit. The worklet sends short, fixed-size blocks.
      let quietest = blocks.at(-1)?.power ?? Infinity;
      let at = count - (blocks.at(-1)?.pcm.length ?? 0);
      for (let i = blocks.length - 2; i >= 0 && at >= count - SPLIT_WINDOW; i--) {
        if (blocks[i].power < quietest) {
          split = i + 1;
          length = at;
          quietest = blocks[i].power;
        }
        at -= blocks[i].pcm.length;
      }
    }
    take.blocks = blocks.slice(split);
    take.count = count - length;
    take.voiced = take.blocks.reduce((sum, block) => sum + (block.power > VOICED ? block.pcm.length : 0), 0);
    take.quiet = mode === "limit" ? Math.min(take.quiet, take.count) : 0;
    // As in Goose, minimum duration includes the quiet that ends the phrase.
    if (!recognize || voiced === take.voiced || (commands ? voiced < MIN_COMMAND_VOICE :
      mode === "pause" && !continued && length < MIN_PHRASE)) return;
    // A command means the page as it is now, so none waits behind another.
    if (commands && (take.pending || late)) {
      take.warning = "command-busy";
      report(take);
      return;
    }
    if (take.warning === "long-command" || take.warning === "command-busy") take.warning = undefined;
    const pcm = new Float32Array(length);
    let offset = 0;
    for (let i = 0; i < split; i++) { pcm.set(blocks[i].pcm, offset); offset += blocks[i].pcm.length; }
    take.pending++;
    take.queue = take.queue.then(async () => {
      if (active !== take) return;
      try {
        const words = await recognize(pcm, take.abort.signal);
        if (active === take && words.trim()) {
          take.answering = true;
          if (take.count) take.late = true;
          await onWords(words, canSubmit, take.abort.signal);
        }
      } catch (error) {
        if (active === take) take.warning = timedOut(error) ? "timeout" : "recognition";
      }
      take.answering = false;
      if (active !== take) return;
      take.pending--;
      report(take);
    });
    // Don't evict any completed phrase. Stop visibly and drain what we have;
    // only the current capped phrase can have a short extra tail to keep.
    if (!commands && take.pending >= MAX_PENDING && take.listening) {
      release(take);
      take.warning = "queue";
      if (take.voiced) flush(take, "stop");
    }
    report(take);
  }

  function receive(take: Take, block: Float32Array) {
    if (active !== take || !take.listening || !block.length) return;
    const level = power(block);
    let threshold = VOICED;
    if (commands) {
      // The old listener took a low percentile of two seconds of input so a
      // quiet headset could still speak. Keep that gate without early preview.
      const floor = take.noise.length < 8 ? 0 : [...take.noise].sort((a, b) => a - b)[Math.floor(take.noise.length / 5)];
      threshold = Math.min(VOICED, Math.max(0.003 ** 2, 4 * floor));
      take.noise.push(level);
      if (take.noise.length > 2 * DICTATION_RATE / block.length) take.noise.shift();
    }
    const speech = level > threshold;
    if (take.discarding) {
      take.quiet = speech ? 0 : take.quiet + block.length;
      if (take.quiet >= quietLimit) { take.discarding = false; take.quiet = 0; }
      return;
    }
    if (!speech && !take.count && !take.continued) return;
    let offset = 0;
    while (offset < block.length && active === take && take.listening) {
      const size = Math.min(block.length - offset, MAX_PHRASE - take.count);
      take.blocks.push({ pcm: block.slice(offset, offset + size), power: level });
      take.count += size;
      if (take.answering) take.late = true;
      offset += size;
      if (speech) {
        take.voiced += size;
        take.quiet = 0;
      } else if ((take.quiet += size) >= quietLimit) {
        flush(take, "pause");
        return; // remaining silence isn't another phrase
      }
      if (take.count !== MAX_PHRASE) continue;
      if (!commands) flush(take, "limit");
      else {
        // In command mode neither half of an overlong utterance can act.
        take.blocks = [];
        take.count = take.voiced = take.quiet = 0;
        take.late = false;
        take.discarding = true;
        take.warning = "long-command";
        report(take);
        return;
      }
    }
  }

  return {
    async start() {
      if (active) return;
      const take: Take = {
        abort: new AbortController(), listening: false, blocks: [],
        count: 0, voiced: 0, quiet: 0, continued: false, pending: 0, queue: Promise.resolve(),
        noise: [], discarding: false, answering: false, late: false,
      };
      active = take;
      onState({ status: "starting" });
      try {
        take.recognize = await open(take.abort.signal);
        if (active !== take) return;
        const close = await capture(block => receive(take, block), take.abort.signal, () => {
          if (active === take) end({ status: "failed", reason: "microphone" });
        }, waiting => {
          if (active !== take || !take.listening || (take.warning && take.warning !== "no-signal")) return;
          take.warning = waiting ? "no-signal" : undefined;
          report(take);
        });
        if (active !== take) return close();
        take.close = close;
        take.listening = true;
        onState({ status: "listening" });
      } catch (error) {
        if (active === take) end({ status: "failed", reason: take.recognize ? "microphone" : timedOut(error) ? "timeout" : "recognition" });
      }
    },
    stop() {
      const take = active;
      if (!take) return;
      if (commands || !take.listening) return end({ status: "idle" });
      release(take);
      if (take.warning === "no-signal") take.warning = undefined;
      const pending = take.pending;
      flush(take, "stop");
      if (active === take && pending === take.pending) report(take);
    },
    cancel() { end({ status: "idle" }); },
  };
}
