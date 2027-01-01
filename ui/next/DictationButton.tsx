import { useLayoutEffect, useRef, useState } from "react";
import { createDictation, type DictationState } from "./dictation.ts";
import { captureDictationMic, type LocalDictation } from "./dictationMic.ts";

export const BUSY = "Skink is busy. Say that again when it’s done.";

function notice(state: DictationState, commands: boolean, note: string): string {
  const timeout = "Dictation took too long. Some words couldn’t be added.";
  const listening = commands ? "Listening for commands" : "Listening";
  const warning = state.warning === "queue" ? "Dictation stopped because it couldn’t keep up." :
    state.warning === "timeout" ? timeout :
    state.warning === "recognition" ? "Couldn’t add some of those words." :
    state.warning === "no-signal" ? "Waiting for microphone signal. Check your input device." :
    state.warning === "long-command" ? "That was too long for a command." :
    state.warning === "command-busy" ? BUSY : note;
  switch (state.status) {
    case "idle": return warning;
    case "starting": return commands ? "Preparing voice commands…" : "Preparing dictation…";
    case "listening": return warning ? `${listening} · ${warning}` : listening;
    case "transcribing": return [state.listening ? listening : "", commands ? "Working…" : "Adding words…", warning].filter(Boolean).join(" · ");
    case "failed":
      if (state.reason === "microphone") return "Couldn’t use the microphone. Check access and try again.";
      if (state.reason === "timeout") return "Dictation took too long to start. Try again.";
      return "Couldn’t start dictation. Try again.";
  }
}

export function DictationButton({ source, onWords, onActive, mode = "dictation", disabled = false, note = "" }: {
  source: LocalDictation;
  onWords: (words: string, canSubmit: boolean, signal: AbortSignal) => void | Promise<void>;
  onActive?: (active: boolean) => void;
  mode?: "dictation" | "commands";
  /** The other button has the microphone. */
  disabled?: boolean;
  note?: string;
}) {
  const commands = mode === "commands";
  const [state, setState] = useState<DictationState>({ status: "idle" });
  const latest = useRef(onWords);
  const recorder = useRef<ReturnType<typeof createDictation> | null>(null);
  useLayoutEffect(() => { latest.current = onWords; }, [onWords]);
  useLayoutEffect(() => {
    const take = createDictation({
      mode,
      capture: captureDictationMic(source),
      open: source.open,
      onWords: (text, canSubmit, signal) => latest.current(text, canSubmit, signal),
      onState: state => { if (recorder.current === take) setState(state); },
    });
    recorder.current = take;
    setState({ status: "idle" });
    const close = () => take.cancel();
    window.addEventListener("pagehide", close);
    window.addEventListener("unload", close);
    return () => {
      window.removeEventListener("pagehide", close);
      window.removeEventListener("unload", close);
      recorder.current = null;
      close();
    };
  }, [source, mode]);
  const stopping = state.status === "transcribing" && !state.listening;
  const active = state.status === "starting" || state.status === "listening" || (state.status === "transcribing" && state.listening);
  const using = active || stopping;
  const tell = useRef(onActive);
  useLayoutEffect(() => { tell.current = onActive; }, [onActive]);
  useLayoutEffect(() => tell.current?.(using), [using]);
  return (
    <div className="skink-dictation">
      <button type="button" className="skink-dictate" data-testid={commands ? "voice-commands" : "dictate"}
        aria-label={commands ? "Voice commands" : "Dictation"} aria-pressed={active} aria-disabled={stopping || disabled}
        title={commands ? (active ? "Stop listening for commands" : "Voice commands · Say what you want Skink to do") : active ? "Stop dictation" : 'Dictation · Say “submit” on its own to send'}
        onClick={() => {
          if (active) recorder.current?.stop();
          else if (!stopping && !disabled) void recorder.current?.start();
        }}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round">
          {commands ? <path d="M2 6.5v3m3-6v9m3-11v13m3-10v7m3-5v3" /> : <>
            <rect x="6" y="1.5" width="4" height="8" rx="2" />
            <path d="M3.8 7.5a4.2 4.2 0 0 0 8.4 0M8 12v2.5m-2 0h4" />
          </>}
        </svg>
      </button>
      <span role="status" data-testid={commands ? "commands-status" : "dictation-status"}>{notice(state, commands, note)}</span>
    </div>
  );
}
