import { useEffect, useId, useRef, useState, type CSSProperties, type PointerEvent } from "react";

import type { AnswerStop as Stop, AnswerChoices as Stops } from "../src/wire/client.ts";

/** The host chooses the model; moving the handle does not send a request. */
export function AnswerChoice({ value, busy, error, choose, change, refresh }: {
  value: Stops; busy: boolean; error: string; choose: (stop: Stop) => Promise<boolean>;
  change: () => void; refresh: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<number>();
  const root = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const { provider, options, selected, missing } = value;
  const active = missing ? undefined : selected;
  const index = preview ?? (active ? options.indexOf(active) : -1);
  const last = options.length - 1;
  const label = active ? `${provider} · ${active}` : provider;

  function close(restoreFocus: boolean) {
    if (restoreFocus) button.current?.focus({ preventScroll: true });
    setOpen(false);
    setPreview(undefined);
  }

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: Event) => {
      if (!event.composedPath().includes(root.current!)) close(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      close(!!root.current?.contains(document.activeElement));
    };
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);

  async function commit(stop: Stop) {
    if (busy) return;
    if (await choose(stop)) close(!!root.current?.contains(document.activeElement));
    else setPreview(undefined);
  }

  function at(event: PointerEvent<HTMLElement>) {
    const track = event.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(last, Math.round(last * (event.clientX - track.left) / track.width)));
  }

  return <span className="skink-answer-choice" ref={root} data-open={open || undefined}>
    <button type="button" ref={button} data-testid="model-change" aria-label={`Skink’s AI: ${label}. Change`}
      aria-controls={id} aria-expanded={open} onClick={() => {
        if (open) close(false);
        else { setOpen(true); refresh(); }
      }}>{label}</button>
    {missing && <span role="alert"> That choice is no longer available. Choose another.</span>}
    <span id={id} className="skink-answer-reveal" inert={!open}>
      <span className="skink-answer-clip">
        <span className="skink-answer-options" aria-busy={busy}>
          {last > 0 && <>
            <span role="slider" tabIndex={0} aria-label="How much help" aria-describedby={`${id}-keys`}
              aria-valuemin={0} aria-valuemax={last} aria-valuenow={Math.max(0, index)}
              aria-valuetext={options[index] ?? "No choice selected"} aria-disabled={busy}
              className="skink-wedge" data-marked={index >= 0 || undefined} dir="ltr"
              style={{ "--position": `${100 * Math.max(0, index) / last}%` } as CSSProperties}
              onKeyDown={event => {
                const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key];
                if (step === undefined && !["Home", "End", "Enter", " "].includes(event.key)) return;
                event.preventDefault();
                if (busy) return;
                if (event.key === "Enter" || event.key === " ") {
                  const stop = options[Math.max(0, index)];
                  if (stop) void commit(stop);
                } else {
                  setPreview(event.key === "Home" ? 0 : event.key === "End" ? last :
                    Math.max(0, Math.min(last, index + step!)));
                }
              }}
              onPointerDown={event => {
                if (busy || !event.isPrimary || event.button !== 0) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                setPreview(at(event));
              }}
              onPointerMove={event => {
                if (event.currentTarget.hasPointerCapture(event.pointerId)) setPreview(at(event));
              }}
              onPointerUp={event => {
                if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                const pick = at(event);
                setPreview(pick);
                const stop = options[pick];
                if (stop) void commit(stop);
              }}
              onPointerCancel={() => setPreview(undefined)} />
            <span className="skink-visually-hidden" id={`${id}-keys`}>Use arrow keys to move and Enter to choose.</span>
          </>}
          {(last > 0 || missing) && <span className="skink-stops" role="group" aria-label="Choices" dir="ltr">
            {options.map(stop => <button key={stop} type="button" data-stop={stop} aria-pressed={stop === active}
              disabled={busy} onClick={() => void commit(stop)}>{stop}</button>)}
          </span>}
          <span className="skink-answer-links">
            <span role="status">{error || (busy ? "Checking…" : "")}</span>
            <button type="button" data-testid="change-provider" onClick={() => { close(true); change(); }}>Change AI</button>
          </span>
        </span>
      </span>
    </span>
  </span>;
}
