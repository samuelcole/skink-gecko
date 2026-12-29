import { useState, type CSSProperties } from "react";

import type { AnswerStop as Stop, AnswerChoices as Stops } from "../src/wire/client.ts";

const examples: Record<Stop, [string, string]> = {
  Quick: ["For a simple question.", "When does the library close?"],
  Everyday: ["For most things. This is where you start.", "Find a pasta recipe for tonight and open it."],
  Deep: ["For a task with several steps.", "Compare the night trains to Lisbon and find one with a sleeper."],
};

/** The host chooses the model. The window only gets the names of the stops. */
export function AnswerChoice({ value, busy, error, choose, change, refresh }: {
  value: Stops; busy: boolean; error: string; choose: (stop: Stop) => void; change: () => void; refresh: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [details, setDetails] = useState(false);
  const { provider, options, selected, missing, detail } = value;
  const active = missing ? undefined : selected;
  const index = active ? options.indexOf(active) : -1;
  const label = active ? `${provider} · ${active}` : provider;
  return <span className="skink-answer-choice" onKeyDown={event => {
    if (open && event.key === "Escape") {
      event.preventDefault(); event.stopPropagation(); setOpen(false);
      event.currentTarget.querySelector<HTMLButtonElement>("[data-testid=model-change]")?.focus();
    }
  }}>
    <button type="button" data-testid="model-change" aria-label={`Skink’s AI: ${label}. Change`} aria-expanded={open} onClick={() => {
      if (!open) refresh();
      setOpen(!open);
    }}>{label}</button>
    {missing && <span role="alert"> That choice is no longer available. Choose another.</span>}
    {open && <span className="skink-answer-options" aria-busy={busy}>
      {options.length > 0 && <span className="skink-stops" role="group" aria-label="How much help" style={{
        "--position": `${100 * Math.max(index, 0) / Math.max(1, options.length - 1)}%`,
      } as CSSProperties}>
        {options.length > 1 && <span className="skink-wedge" aria-hidden="true" data-marked={index >= 0 || undefined} />}
        {options.map(stop => <button type="button" key={stop} data-stop={stop} aria-pressed={stop === active}
          disabled={busy} onClick={() => choose(stop)}>{stop}</button>)}
      </span>}
      <span aria-live="polite">
        {error || (busy ? "Checking…" : options.length < 2 ? `${provider} offers ${options.length ? "one choice" : "no choices"} here.` : active && <>
          {provider === "Otari" && active === "Quick" ? examples.Everyday[0] : examples[active][0]}
          <span className="skink-stop-example">“{examples[active][1]}”</span>
        </>)}
      </span>
      <span className="skink-answer-links">
        {detail && !missing && <button type="button" aria-expanded={details} onClick={() => setDetails(!details)}>Which AI is it?</button>}
        <button type="button" data-testid="change-provider" onClick={change}>Change AI</button>
      </span>
      {details && !missing && <span aria-live="polite">{detail}</span>}
    </span>}
  </span>;
}
