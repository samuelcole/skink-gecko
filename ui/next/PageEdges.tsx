import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { MOVE, still } from "./travel.ts";
import type { AcpClient } from "../src/agent/connection.ts";
import { applyEdits, fit, limits, pageMinimum, pull, pulledOut, readSides, resist, saveLayout, type Choice, type Edits, type Side } from "./edges.ts";

const sides = ["tasks", "conversation"] as const;
type Drag = {
  side: Side; pointer: number; start: number; size: number; preview: number; moved: boolean;
  siteWidth: number;
  /** Whether the page was aside when it began: Escape goes back to that. */
  began: boolean;
  /** Whether this is the handle of a hidden side, rather than a resize. */
  hidden: boolean;
  /** The inert drawing of a side that was still closing when grabbed. */
  drawing?: string;
  /** For the task it began on. */
  put: PutAside | null;
};
/** `hold`: the hand is still on the edge. False when the page couldn't go. */
export type PutAside = (on: boolean, hold?: boolean, fromButton?: boolean) => boolean;

export function PageEdges({ client, about, active, aside, putAside, required, needsList, stop, onConversationHidden }: {
  client: AcpClient | null; active: boolean;
  /** The task, and what it asks: a change calls a drag off. */
  about: string;
  required: boolean; needsList: boolean; stop: (() => void) | null;
  onConversationHidden?: (hidden: boolean) => void;
  /** The page is out of the way, for the conversation to have its room. */
  aside: boolean;
  /** Null beside no task, where no conversation can have the room, and on a sign-in. */
  putAside: PutAside | null;
}) {
  const [choices, setChoices] = useState(() => readSides(null));
  const [width, setWidth] = useState(window.innerWidth);
  const [drag, setDrag] = useState<Drag | null>(null);
  const snapshot = useRef<{revision: number; values: unknown} | undefined>(undefined);
  const changed = useRef<Edits>({});
  const generation = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const [announcement, announce] = useState("");
  const edgeMotion = useRef<Animation | null>(null);
  const layout = useRef<{ wide: boolean; width: number; about: string; left: number; right: number;
    tasksHidden: boolean; talkHidden: boolean; drag: Drag | null } | null>(null);
  // A click that brought a side or the page back isn't a click to reset width.
  const returned = useRef<Partial<Record<Side, number>>>({});
  const live = useRef<Drag | null>(null); // the drag as events see it, between renders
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
    // Hiding or showing a side leaves its width as another window saved it.
    const was = choices[side];
    const edit = next.hidden === was.hidden || next.width !== was.width ? next : { hidden: next.hidden };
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
    function resize() { setWidth(window.innerWidth); cancel(); }
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  // What a drag was for has changed under it.
  useLayoutEffect(cancel, [about, active, required, needsList, !putAside]);
  useEffect(() => () => cancel(), []);
  useEffect(() => {
    if (!drag) return;
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
    // Another finger's is nothing to do with it.
    const ended = (event: Event) => {
      if ((event as PointerEvent).pointerId === live.current?.pointer) cancel();
    };
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancel);
    // A button pressed from the keyboard: the drag is over before it acts.
    window.addEventListener("click", cancel, true);
    // Let go where the edge no longer is. On the edge itself, it's over by now.
    for (const end of ["pointerup", "pointercancel"]) window.addEventListener(end, ended);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("click", cancel, true);
      for (const end of ["pointerup", "pointercancel"]) window.removeEventListener(end, ended);
    };
  }, [!!drag]);
  function put(on: boolean, was = aside, by = putAside, fromButton = false) {
    if (by?.(on, false, fromButton) && on !== was) announce(on ? "Page hidden" : "Page shown");
  }
  function hold(next: Drag | null) {
    live.current = next;
    setDrag(next);
  }
  /** Everything goes back to how it was when the drag began. */
  function cancel() {
    const now = live.current;
    if (!now) return;
    hold(null);
    if (now.side === "conversation" && !now.hidden) now.put?.(now.began);
  }

  const shown = { ...choices };
  if (required) shown.conversation = { ...choices.conversation, hidden: false };
  if (aside || drag?.began) shown.conversation = { ...choices.conversation, hidden: false }; // never both away
  if (needsList) shown.tasks = { ...choices.tasks, hidden: false };
  const [left, right] = fit(width, shown);
  const wide = active && width >= 900;
  // Don't continue a gesture if the side changed under the hand.
  const lost = !!drag && (shown[drag.side].hidden !== drag.hidden || drag.side === "tasks" && aside !== drag.began);
  useLayoutEffect(() => { if (lost) cancel(); }, [lost]);
  const tasksHidden = shown.tasks.hidden;
  const talkHidden = shown.conversation.hidden;
  useLayoutEffect(() => { onConversationHidden?.(wide && talkHidden); }, [onConversationHidden, wide, talkHidden]);
  function clearMotion() {
    edgeMotion.current?.cancel();
    edgeMotion.current = null;
    const root = document.documentElement;
    for (const name of ["side-travel", "list-travel", "talk-travel"]) root.removeAttribute(name);
  }
  useLayoutEffect(() => {
    const root = document.documentElement;
    const before = layout.current;
    const next = { wide, width, about, left: drag?.side === "tasks" ? drag.preview : left,
      right: drag?.side === "conversation" ? drag.preview : right, tasksHidden, talkHidden, drag };
    layout.current = next;
    const previousMove = edgeMotion.current;
    const samePlace = wide && before?.wide && before.width === width && before.about === about;
    const settles = samePlace && !drag && (before.tasksHidden !== tasksHidden || before.talkHidden !== talkHidden ||
      (before.drag && (before.left !== left || before.right !== right)));
    const keepMoving = previousMove && samePlace && !drag && !settles && before.left === left && before.right === right && !still();
    const style = settles && previousMove ? getComputedStyle(root) : null;
    const oldSite = before?.drag?.siteWidth ?? (style && Number.parseFloat(style.getPropertyValue("--site-width")));
    const fromLeft = (before?.left ?? left) + (Number.parseFloat(style?.getPropertyValue("--list-motion") ?? "") || 0);
    const fromRight = (before?.right ?? right) + (Number.parseFloat(style?.getPropertyValue("--talk-motion") ?? "") || 0);
    if (!keepMoving) clearMotion();
    if (drag?.drawing) {
      const part = drag.side === "tasks" ? "list" : "talk";
      root.setAttribute(`${part}-travel`, "");
      root.style.setProperty(`--${part}-drawing`, drag.drawing);
    }
    root.style.setProperty("--edge-list", `${next.left}px`);
    root.style.setProperty("--edge-talk", `${next.right}px`);
    if (!keepMoving) {
      const target = width - left - right;
      // Clip the wider of the two site viewports under the moving edge. A
      // growing page takes the extra room now; a shrinking one waits until
      // the edge arrives. Neither exposes the mat inside the page.
      const held = settles && !still() ? Math.max(target, oldSite || width - fromLeft - fromRight) : target;
      root.style.setProperty("--site-width", `${drag?.siteWidth ?? held}px`);
    }
    // The edge gives a little before the page comes back.
    root.style.setProperty("--edge-pull", `${aside && drag?.moved ? resist(Math.max(0, drag.size - drag.preview)) * .6 : 0}px`);
    root.toggleAttribute("dragging-edge", !!drag);
    root.toggleAttribute("tasks-hidden", tasksHidden);
    root.toggleAttribute("talk-hidden", talkHidden);
    // Keep the closing drawing, not its controls, until it passes the edge.
    for (const [selector, hidden] of [[".skink-new, .skink-rows, .skink-model", wide && tasksHidden],
      ["#conversation-root > .skink-pane-root", wide && talkHidden]] as const) {
      for (const part of document.querySelectorAll<HTMLElement>(selector)) part.inert = hidden;
    }
    if (!settles || still() || (fromLeft === left && fromRight === right)) return;
    root.setAttribute("side-travel", "");
    root.toggleAttribute("list-travel", fromLeft !== left);
    root.toggleAttribute("talk-travel", fromRight !== right);
    root.style.setProperty("--list-drawing", `${Math.max(170, fromLeft, left)}px`);
    root.style.setProperty("--talk-drawing", `${Math.max(220, fromRight, right)}px`);
    const motion = root.animate([
      { "--list-motion": `${fromLeft - left}px`, "--talk-motion": `${fromRight - right}px` },
      { "--list-motion": "0px", "--talk-motion": "0px" },
    ], { ...MOVE, id: "skink-edge-travel" });
    edgeMotion.current = motion;
    motion.onfinish = () => {
      if (edgeMotion.current === motion) clearMotion();
    };
  }, [wide, width, about, left, right, drag, aside, tasksHidden, talkHidden]);
  useLayoutEffect(() => {
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    reduced.addEventListener("change", clearMotion);
    return () => {
      const root = document.documentElement;
      reduced.removeEventListener("change", clearMotion);
      clearMotion();
      for (const name of ["--edge-list", "--edge-talk", "--site-width", "--edge-pull", "--list-drawing", "--talk-drawing"]) root.style.removeProperty(name);
      for (const name of ["dragging-edge", "tasks-hidden", "talk-hidden"]) root.removeAttribute(name);
      for (const part of document.querySelectorAll<HTMLElement>(".skink-new, .skink-rows, .skink-model, #conversation-root > .skink-pane-root")) part.inert = false;
    };
  }, []);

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
    const parked = !tasks && aside;
    const reveal = () => {
      // Beside a page put aside, the tasks separator goes when tasks return.
      if (tasks && aside) toggle.current.tasks?.focus();
      change(side, { ...choice, hidden: false });
    };
    const reset = () => change(side, { hidden: false, width: null });
    const resize = (px: number) => change(side, { hidden: false, width: Math.min(max, Math.max(min, px)) / width });
    // Where a hand at `x` has the edge, and whether that puts the page aside.
    const follow = (now: Drag, x: number) => {
      if (now.hidden) return { aside, size: now.size + resist(Math.max(0, direction * (x - now.start))) };
      const raw = Math.max(canHide ? 16 : min, now.size + direction * (x - now.start));
      // Leave some of the shade in view under the hand even far past the
      // close point. Letting go there still has a short distance to snap.
      const hand = raw < min / 2 && !now.began ? min / 2 - resist(min / 2 - raw) : raw;
      if (tasks) return { aside, size: Math.min(max, hand) };
      if (now.began) return { aside: !pulledOut(x - now.start, aside), size: aside ? now.size - (x - now.start) : size };
      return putAside ? pull(width, left, hand, aside) : { aside, size: Math.min(max, hand) };
    };
    return <div key={side} className={`skink-edge ${side}`}>
      <button type="button" className="edge-toggle" ref={el => { toggle.current[side] = el; }}
        aria-label={label} title={label} aria-expanded={!choice.hidden} disabled={!canHide}
        onClick={() => {
          cancel();
          if (!tasks) put(false);
          change(side, { ...choice, hidden: !choice.hidden });
        }}>
        <svg viewBox="0 0 18 18" aria-hidden="true">
          {tasks ? <><rect x="1" y="2" width="16" height="14" rx="2"/><path d="M7 2v14M3 6h1M3 9h1M3 12h1"/></>
            : <path d="M3 2.5h12q2 0 2 2v6q0 2-2 2H9l-5 3.5v-3.5H3q-2 0-2-2v-6q0-2 2-2Z"/>}
        </svg>
      </button>
      {!tasks && putAside && <button type="button" className="edge-page" data-testid="page-toggle"
        aria-label={aside ? "Show the page" : "Hide the page"} title={aside ? "Show the page" : "Hide the page"} aria-expanded={!aside}
        onClick={() => {
          cancel();
          if (!aside && choice.hidden) change(side, { ...choice, hidden: false });
          put(!aside, aside, putAside, true);
        }}>
        <svg viewBox="0 0 18 18" aria-hidden="true"><rect x="1" y="2" width="16" height="14" rx="2.4"/><path d="M1 6h16M3.5 4h.01M5.500 4h.01"/></svg>
      </button>}
      {!tasks && choice.hidden && stop && <button type="button" className="edge-stop" onClick={stop}>Stop</button>}
      {(!tasks || !aside || choice.hidden) && <div role="separator" tabIndex={0} aria-orientation="vertical" aria-label={`${name} width`}
        data-hidden={choice.hidden || undefined} aria-valuemin={choice.hidden ? size : min}
        aria-valuemax={Math.round(parked ? width - left : max)} aria-valuenow={Math.round(parked ? width - left : size)}
        aria-valuetext={choice.hidden ? "hidden" : parked ? "page hidden" : `${Math.round(size)} pixels${choice.width === null ? ", automatic" : ""}`}
        onClick={event => { if (choice.hidden && event.detail === 0) reveal(); }}
        onDoubleClick={() => {
          if (!choice.hidden && !aside && performance.now() - (returned.current[side] ?? -Infinity) > 600) reset();
        }}
        onKeyDown={event => {
          if (drag) return;
          const step = event.key === "ArrowLeft" ? -direction : event.key === "ArrowRight" ? direction : 0;
          if (choice.hidden) {
            if (step <= 0 && event.key !== "Enter" && event.key !== "End") return;
            event.preventDefault();
            reveal();
            return;
          }
          if (parked) {
            if (!step && !["Home", "End", "Enter"].includes(event.key)) return;
            event.preventDefault();
            if (step < 0 || event.key === "Home" || event.key === "Enter") put(false);
            return;
          }
          switch (event.key) {
            // At its limit one more press goes past it. A key held down stops there.
            case "ArrowLeft": case "ArrowRight":
              if (step > 0 && !tasks && putAside && size >= max - 1) { if (!event.repeat) put(true); }
              else if (step < 0 && canHide && size <= min + 1) { if (!event.repeat) change(side, { ...choice, hidden: true }); }
              else resize(size + step * 16);
              break;
            case "Home": resize(min); break;
            case "End": resize(max); break;
            case "Enter": reset(); break;
            default: return;
          }
          event.preventDefault();
        }}
        onPointerDown={event => {
          if (event.button !== 0 || live.current) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          const style = getComputedStyle(document.documentElement);
          const part = tasks ? "list" : "talk";
          const offset = Number.parseFloat(style.getPropertyValue(`--${part}-motion`)) || 0;
          const drawing = choice.hidden && offset > 0 ? style.getPropertyValue(`--${part}-drawing`) : undefined;
          const siteWidth = edgeMotion.current ? Number.parseFloat(style.getPropertyValue("--site-width")) : width - left - right;
          hold({ side, pointer: event.pointerId, start: event.clientX, size: size + offset, preview: size + offset,
            moved: false, hidden: choice.hidden, drawing, siteWidth, began: aside, put: putAside });
        }}
        onPointerMove={event => {
          const drag = live.current;
          if (drag?.side !== side || drag.pointer !== event.pointerId) return;
          if (!drag.moved && Math.abs(event.clientX - drag.start) < 3) return;
          const next = follow(drag, event.clientX);
          if (!tasks && !drag.hidden) drag.put?.(next.aside, true);
          hold({ ...drag, moved: true, preview: next.size });
        }}
        onLostPointerCapture={event => { if (event.pointerId === live.current?.pointer) cancel(); }}
        onPointerUp={event => {
          const drag = live.current;
          if (drag?.side !== side || drag.pointer !== event.pointerId) return;
          hold(null);
          if (drag.hidden) {
            if (!drag.moved || pulledOut(direction * (event.clientX - drag.start), true)) {
              returned.current[side] = performance.now();
              reveal();
            }
            return;
          }
          if (!drag.moved) {
            if (!parked) return;
            returned.current[side] = performance.now();
            put(false);
            return;
          }
          const next = follow(drag, event.clientX);
          if (!tasks) put(next.aside, drag.began, drag.put);
          // The width from before stays the one to come back to.
          if (!tasks && (next.aside || drag.began)) return;
          if (next.size < min / 2) return change(side, { ...choice, hidden: true });
          resize(next.size);
        }} />}
    </div>;
  })}</>;
}
