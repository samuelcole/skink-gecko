import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AcpClient } from "../src/agent/connection.ts";
import { applyEdits, fit, limits, pageMinimum, readSides, saveLayout, type Choice, type Edits, type Side } from "./edges.ts";

const sides = ["tasks", "conversation"] as const;
type Drag = { side: Side; pointer: number; start: number; size: number; preview: number };

export function PageEdges({ client, active, required, needsList, stop }: {
  client: AcpClient | null; active: boolean; required: boolean; needsList: boolean; stop: (() => void) | null;
}) {
  const [choices, setChoices] = useState(() => readSides(null));
  const [width, setWidth] = useState(window.innerWidth);
  const [drag, setDrag] = useState<Drag | null>(null);
  const snapshot = useRef<{revision: number; values: unknown} | undefined>(undefined);
  const changed = useRef<Edits>({});
  const generation = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const [announcement, announce] = useState("");
  const toggle = useRef<Partial<Record<Side, HTMLButtonElement | null>>>({});
  useEffect(() => {
    if (!client) return;
    const start = ++generation.current;
    void client.readPreferences().then(data => {
      if (generation.current !== start) return;
      snapshot.current = data;
      setChoices(applyEdits(data.values, changed.current));
      if (Object.keys(changed.current).length) void persist(client);
    }).catch(() => {});
    // As with drafts, send the final change before unload closes the
    // transport. Never delay quit waiting for the agent to answer.
    function flush() {
      if (timer.current === undefined) return;
      window.clearTimeout(timer.current);
      timer.current = undefined;
      void persist(client!);
    }
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.clearTimeout(timer.current);
      timer.current = undefined;
      generation.current++;
      snapshot.current = undefined;
    };
  }, [client]);

  async function persist(connection: AcpClient) {
    // Never wait behind a previous reply. Every save includes all changes
    // the agent hasn't confirmed yet, and only the newest can update us.
    const id = ++generation.current;
    const current = () => generation.current === id;
    const base = snapshot.current;
    snapshot.current = undefined;
    try {
      const data = await saveLayout(connection, changed.current, base, current);
      if (!data || !current()) return;
      snapshot.current = data;
      changed.current = {};
      setChoices(readSides(data.values));
    } catch {
      if (current() && !connection.closed) console.warn("Could not save the page layout");
    }
  }

  function change(side: Side, next: Choice) {
    const edit = next.hidden === choices[side].hidden ? next : { hidden: next.hidden };
    changed.current = { ...changed.current, [side]: { ...changed.current[side], ...edit } };
    setChoices(old => ({ ...old, [side]: next }));
    if (next.hidden !== choices[side].hidden) {
      announce(`${side === "tasks" ? "Tasks" : "Conversation"} ${next.hidden ? "hidden" : "shown"}`);
    }
    if (next.hidden) toggle.current[side]?.focus();
    if (client) {
      // A burst of arrow presses or quick toggles is one layout change.
      const gesture = ++generation.current;
      if (!snapshot.current) {
        // An earlier write is still unanswered. Read its committed revision
        // now, not when quitting, so the flush can send a single replace.
        void client.readPreferences().then(data => {
          if (generation.current === gesture) snapshot.current = data;
        }).catch(() => {});
      }
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        timer.current = undefined;
        void persist(client);
      }, 180);
    }
  }

  useLayoutEffect(() => {
    function resize() { setWidth(window.innerWidth); setDrag(null); }
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  useLayoutEffect(() => { setDrag(null); }, [active, required, needsList]);
  useEffect(() => {
    if (!drag) return;
    function cancel() { setDrag(null); }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", cancel);
    };
  }, [!!drag]);

  const shown = { ...choices };
  if (required) shown.conversation = { ...choices.conversation, hidden: false };
  if (needsList) shown.tasks = { ...choices.tasks, hidden: false };
  const [left, right] = fit(width, shown);
  const wide = active && width >= 900;
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--edge-list", `${drag?.side === "tasks" ? drag.preview : left}px`);
    root.style.setProperty("--edge-talk", `${drag?.side === "conversation" ? drag.preview : right}px`);
    if (drag) root.style.setProperty("--site-width", `${width - left - right}px`);
    root.toggleAttribute("dragging-edge", !!drag);
    root.toggleAttribute("tasks-hidden", shown.tasks.hidden);
    root.toggleAttribute("talk-hidden", shown.conversation.hidden);
    return () => {
      for (const name of ["--edge-list", "--edge-talk", "--site-width"]) root.style.removeProperty(name);
      for (const name of ["dragging-edge", "tasks-hidden", "talk-hidden"]) root.removeAttribute(name);
    };
  }, [wide, width, left, right, drag, shown.tasks.hidden, shown.conversation.hidden]);

  if (!wide) return null;
  return <><span role="status" className="skink-visually-hidden">{announcement}</span>{sides.map(side => {
    const tasks = side === "tasks";
    const name = tasks ? "Tasks" : "Conversation";
    const choice = shown[side];
    const label = `${choice.hidden ? "Show" : "Hide"} ${tasks ? "tasks" : "the conversation"}`;
    const size = tasks ? left : right;
    const direction = tasks ? 1 : -1;
    const [min, limit] = limits[side];
    const max = Math.min(limit, width - pageMinimum - (tasks ? right : left));
    const canHide = tasks ? !needsList : !required;
    const reset = () => change(side, { hidden: false, width: null });
    const resize = (px: number) => change(side, { hidden: false, width: Math.min(max, Math.max(min, px)) / width });
    const preview = (x: number) => drag ? Math.min(max, Math.max(canHide ? 16 : min, drag.size + direction * (x - drag.start))) : size;
    return <div key={side} className={`skink-edge ${side}`}>
      <button type="button" className="edge-toggle" ref={el => { toggle.current[side] = el; }}
        aria-label={label} title={label} aria-expanded={!choice.hidden} disabled={!canHide}
        onClick={() => change(side, { ...choice, hidden: !choice.hidden })}>
        <svg viewBox="0 0 18 18" aria-hidden="true">
          {tasks ? <><rect x="1" y="2" width="16" height="14" rx="2"/><path d="M7 2v14M3 6h1M3 9h1M3 12h1"/></>
            : <path d="M3 2.5h12q2 0 2 2v6q0 2-2 2H9l-5 3.5v-3.5H3q-2 0-2-2v-6q0-2 2-2Z"/>}
        </svg>
      </button>
      {!tasks && choice.hidden && stop && <button type="button" className="edge-stop" onClick={stop}>Stop</button>}
      {!choice.hidden && <div role="separator" tabIndex={0} aria-orientation="vertical" aria-label={`${name} width`}
        aria-valuemin={min} aria-valuemax={Math.round(max)} aria-valuenow={Math.round(size)}
        aria-valuetext={`${Math.round(size)} pixels${choice.width === null ? ", automatic" : ""}`}
        onDoubleClick={reset}
        onKeyDown={event => {
          if (drag) return;
          switch (event.key) {
            case "ArrowLeft": resize(size - direction * 16); break;
            case "ArrowRight": resize(size + direction * 16); break;
            case "Home": resize(min); break;
            case "End": resize(max); break;
            case "Enter": reset(); break;
            default: return;
          }
          event.preventDefault();
        }}
        onPointerDown={event => {
          if (event.button !== 0 || drag) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          setDrag({ side, pointer: event.pointerId, start: event.clientX, size, preview: size });
        }}
        onPointerMove={event => {
          if (drag?.side === side && drag.pointer === event.pointerId) setDrag({ ...drag, preview: preview(event.clientX) });
        }}
        onLostPointerCapture={() => setDrag(null)}
        onPointerUp={event => {
          if (drag?.side !== side || drag.pointer !== event.pointerId) return;
          setDrag(null);
          const px = preview(event.clientX);
          if (px < min / 2) change(side, { ...choice, hidden: true });
          else if (px !== size) resize(px);
        }} />}
    </div>;
  })}</>;
}
