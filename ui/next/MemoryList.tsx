/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useEffect, useRef, type KeyboardEvent } from "react";
import { REASON_LIMIT, memoryLine, type Memories, type MemoriesState, type MemoryRow } from "./memories.ts";

function Row({ row, memories, online }: { row: MemoryRow; memories: Memories; online: string }) {
  const { key, memory, editing, reason, busy, gone, note } = row;
  const text = row.draft ?? memory.content;
  const field = useRef<HTMLTextAreaElement | null>(null);
  const edit = useRef<HTMLButtonElement | null>(null);
  const was = useRef(editing);
  useEffect(() => {
    if (was.current === editing) return;
    was.current = editing;
    if (!editing) return edit.current?.focus();
    field.current?.focus();
    field.current?.setSelectionRange(-1, -1);
  }, [editing]);
  const asking = reason !== null;
  const why = useRef<HTMLInputElement | null>(null);
  const forget = useRef<HTMLButtonElement | null>(null);
  const asked = useRef(asking);
  useEffect(() => {
    if (asked.current === asking) return;
    asked.current = asking;
    // It asks again when forgetting failed. By then the keyboard may be elsewhere.
    const at = document.activeElement;
    if (asking && note && at && at !== document.body && !why.current?.closest("li")?.contains(at)) return;
    (asking ? why : forget).current?.focus();
  }, [asking]);

  const save = () => void memories.save(key, text);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    // Escape is for these words here, not for the whole page.
    if (event.key === "Escape") memories.edit(key, false);
    else if (event.key === "Enter" && !event.shiftKey) save();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  const onReasonKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key !== "Enter") return;
    void memories.forget(key, reason ?? "");
    event.preventDefault();
    event.stopPropagation();
  };
  const onRowKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && asking) memories.why(key, null);
    // Return held down would answer the question it opened, then press Undo.
    else if (event.key !== "Enter" || !event.repeat || event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
  };
  // A second click of a double one would take back what the first did.
  const once = (act: () => unknown) => ({ detail }: { detail: number }) => void (detail < 2 && !busy && act());
  const named = (what: string) => `${what}: ${text}`;

  return (
    <li className="skink-memory" data-testid="memory" data-gone={gone || undefined} data-editing={editing || undefined} data-asking={asking || undefined} aria-busy={busy} onKeyDownCapture={onRowKeyDown}>
      {editing ? <textarea ref={field} aria-label="Memory" rows={1} value={text} onChange={event => memories.type(key, event.target.value)} onKeyDown={onKeyDown} /> : <p>{text}</p>}
      <div>
        {asking ? (
          <label>
            Why forget this?
            <input ref={why} type="text" data-testid="memory-why" placeholder="Just forget it" maxLength={REASON_LIMIT} value={reason} onChange={event => memories.why(key, event.target.value)} onKeyDown={onReasonKeyDown} />
          </label>
        ) : (
          <span>{busy ? (row.draft === null ? "" : "Saving…") : gone ? "Marked as forgotten" : editing ? "" : memoryLine(memory, online)}</span>
        )}
        {asking ? (
          <>
            <button type="button" className="skink-plain" aria-label={named("Forget")} onClick={once(() => memories.forget(key, reason))}>Forget</button>
            <button type="button" className="skink-plain" onClick={once(() => memories.why(key, null))}>Cancel</button>
          </>
        ) : editing ? (
          <>
            <button type="button" className="skink-plain" onClick={save}>Save</button>
            <button type="button" className="skink-plain" onClick={() => memories.edit(key, false)}>Cancel</button>
          </>
        ) : (
          <>
            {!gone && <button ref={edit} type="button" className="skink-plain" aria-label={named("Edit")} aria-disabled={busy} onClick={once(() => memories.edit(key))}>Edit</button>}
            {/* One button for both, so the keyboard stays on it. */}
            <button
              key="forget"
              ref={forget}
              type="button"
              className="skink-plain"
              aria-label={named(gone ? "Undo forgetting" : "Forget")}
              aria-disabled={busy}
              onClick={once(() => (gone ? memories.undo(key) : memories.why(key)))}
            >
              {gone ? "Undo" : "Forget"}
            </button>
          </>
        )}
      </div>
      <p role="alert" className="skink-memory-note">{note}</p>
    </li>
  );
}

/** `online` is the name of the online AI in use, or "". */
export function MemoryList({ memories, state, online }: { memories: Memories; state: MemoriesState; online: string }) {
  const { status, rows, query } = state;
  // Skink's AI, or its memory, may only be starting.
  useEffect(() => {
    if (status !== "away") return;
    const timer = setInterval(() => memories.retry(), 3000);
    return () => clearInterval(timer);
  }, [status, memories]);
  const list = useRef<HTMLUListElement | null>(null);
  // The button goes with the last page, so its keyboard goes to what came.
  const more = async (button: HTMLButtonElement) => {
    const from = rows.length;
    const held = document.activeElement === button;
    await memories.more();
    setTimeout(() => {
      if (held && !button.isConnected) list.current?.children[from]?.querySelector("button")?.focus();
    });
  };

  return (
    <div className="skink-memories">
      <p>
        The same for every AI you use{online ? `, except that ${online} only gets what’s been checked for passwords` : ""}. You can edit any of it. Forgetting doesn’t
        erase anything: Skink keeps the memory, marked as forgotten, and knows that you asked.
      </p>
      <input type="text" placeholder="Find a memory" aria-label="Find a memory" data-testid="memory-find" maxLength={1000} value={query} onChange={event => memories.search(event.target.value)} />
      <p role="status" className="skink-memory-note">
        {state.note || {
          reading: "",
          away: "You can see this once Skink’s AI and memory are ready.",
          failed: "Skink couldn’t read this.",
          ready: rows.length ? "" : query.trim() ? "Nothing with those words." : "Nothing yet. Tell Skink something in a task, and it’s kept here.",
        }[status]}
      </p>
      {status === "failed" && <button type="button" className="skink-plain" onClick={() => memories.retry()}>Try again</button>}
      <ul ref={list}>
        {rows.map(row => <Row key={row.key} row={row} memories={memories} online={online} />)}
      </ul>
      {state.more && (
        <button type="button" className="skink-plain" data-testid="memory-more" aria-disabled={state.adding} onClick={event => void more(event.currentTarget)}>
          Show more
        </button>
      )}
    </div>
  );
}
