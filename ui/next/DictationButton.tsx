import { useLayoutEffect, useRef, useState } from "react";
import { createDictation, type DictationState } from "./dictation.ts";
import { captureDictationMic, type LocalDictation } from "./dictationMic.ts";

function notice(state: DictationState): string {
  switch (state.status) {
    case "idle": return "";
    case "starting": return "Starting microphone…";
    case "listening": return "Listening";
    case "transcribing": return state.listening ? "Listening · Adding words…" : "Adding words…";
    case "failed":
      if (state.reason === "microphone") return "Couldn’t use the microphone. Check access and try again.";
      if (state.reason === "length") return "That was too long. Try a shorter phrase.";
      if (state.reason === "queue") return "Couldn’t keep up. Try again.";
      return "Couldn’t add those words. Try again.";
  }
}

export function DictationButton({ source, onWords }: { source: LocalDictation; onWords: (words: string) => void }) {
  const [state, setState] = useState<DictationState>({ status: "idle" });
  const latest = useRef(onWords);
  const recorder = useRef<ReturnType<typeof createDictation> | null>(null);
  useLayoutEffect(() => { latest.current = onWords; }, [onWords]);
  useLayoutEffect(() => {
    const take = createDictation({
      capture: captureDictationMic(source.preferredMic),
      recognize: source.recognize,
      onWords: text => latest.current(text),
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
