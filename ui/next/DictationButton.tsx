import { useLayoutEffect, useRef, useState } from "react";
import { createDictation, type DictationState } from "./dictation.ts";
import { captureDictationMic, type LocalDictation } from "./dictationMic.ts";

function notice(state: DictationState): string {
  const timeout = "Dictation took too long. Some words couldn’t be added.";
  const warning = state.warning === "queue" ? "Dictation stopped because it couldn’t keep up." :
    state.warning === "timeout" ? timeout :
    state.warning === "recognition" ? "Couldn’t add some of those words." :
    state.warning === "no-signal" ? "Waiting for microphone signal. Check your input device." : "";
  switch (state.status) {
    case "idle": return warning;
    case "starting": return "Preparing dictation…";
    case "listening": return warning ? `Listening · ${warning}` : "Listening";
    case "transcribing": return [state.listening ? "Listening" : "", "Adding words…", warning].filter(Boolean).join(" · ");
    case "failed":
      if (state.reason === "microphone") return "Couldn’t use the microphone. Check access and try again.";
      if (state.reason === "timeout") return "Dictation took too long to start. Try again.";
      return "Couldn’t start dictation. Try again.";
  }
}

export function DictationButton({ source, onWords }: { source: LocalDictation; onWords: (words: string, canSubmit: boolean) => void }) {
  const [state, setState] = useState<DictationState>({ status: "idle" });
  const latest = useRef(onWords);
  const recorder = useRef<ReturnType<typeof createDictation> | null>(null);
  useLayoutEffect(() => { latest.current = onWords; }, [onWords]);
  useLayoutEffect(() => {
    const take = createDictation({
      capture: captureDictationMic(source),
      open: source.open,
      onWords: (text, canSubmit) => latest.current(text, canSubmit),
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
  }, [source]);
  const stopping = state.status === "transcribing" && !state.listening;
  const active = state.status === "starting" || state.status === "listening" || (state.status === "transcribing" && state.listening);
  return (
    <div className="skink-dictation">
      <button type="button" className="skink-dictate" data-testid="dictate"
        aria-label="Dictation" aria-pressed={active} aria-disabled={stopping}
        title={active ? "Stop dictation" : 'Dictation · Say “submit” on its own to send'}
        onClick={() => {
          if (active) recorder.current?.stop();
          else if (!stopping) void recorder.current?.start();
        }}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round">
          <rect x="6" y="1.5" width="4" height="8" rx="2" />
          <path d="M3.8 7.5a4.2 4.2 0 0 0 8.4 0M8 12v2.5m-2 0h4" />
        </svg>
      </button>
      <span role="status" data-testid="dictation-status">{notice(state)}</span>
    </div>
  );
}
