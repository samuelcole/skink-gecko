/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useEffect, useRef, type KeyboardEvent } from "react";
import { memoryLine, type Memories, type MemoriesState, type MemoryRow } from "./memories.ts";

const nothingFocused = () => !document.activeElement || document.activeElement === document.body || document.activeElement === document.documentElement;

function Row({ row, memories, online }: { row: MemoryRow; memories: Memories; online: string }) {
  const { key, memory, editing, busy, note } = row;
  const text = row.draft ?? memory.content;
  const field = useRef<HTMLTextAreaElement | null>(null);
  const edit = useRef<HTMLButtonElement | null>(null);
  const was = useRef(editing);
  useEffect(() => {
    if (was.current === editing) return;
    was.current = editing;
    if (!editing) return edit.current?.focus();
    // A failed save can reopen this row after the person moved elsewhere.
    if (note && !nothingFocused()) return;
    field.current?.focus();
    field.current?.setSelectionRange(-1, -1);
  }, [editing, note]);
  // Either can take the row away, and then the keyboard has nowhere to be.
  const keepKeyboard = () => {
    const list = field.current?.closest(".skink-memories");
    setTimeout(() => {
      if (nothingFocused()) list?.querySelector("input")?.focus();
    });
  };
  const save = () => {
    keepKeyboard();
    void memories.save(key, text);
  };
  const cancel = () => {
    keepKeyboard();
    memories.edit(key, false);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    // Escape is for these words here, not for the whole page.
    if (event.key === "Escape") cancel();
    else if (event.key === "Enter" && !event.shiftKey) save();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  const onRowKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    // Return held down would open the words, save them, and open them again.
    if (event.key !== "Enter" || !event.repeat || event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <li className="skink-memory" data-testid="memory" data-editing={editing || undefined} aria-busy={busy} onKeyDownCapture={onRowKeyDown}>
      {editing ? <textarea ref={field} aria-label="Memory" rows={1} value={text} onChange={event => memories.type(key, event.target.value)} onKeyDown={onKeyDown} /> : <p>{text}</p>}
      <div>
        <span>{busy ? "Saving…" : editing ? "" : memoryLine(memory, online)}</span>
        {editing ? (
          <>
            <button type="button" className="skink-plain" onClick={save}>Save</button>
            <button type="button" className="skink-plain" onClick={cancel}>Cancel</button>
          </>
        ) : (
          <button ref={edit} type="button" className="skink-plain" aria-label={`Edit: ${text}`} aria-disabled={busy} onClick={() => !busy && memories.edit(key)}>Edit</button>
        )}
      </div>
      <p role="alert" className="skink-memory-note">{note}</p>
    </li>
  );
}

/** `online` is the name of the online AI in use, or "". */
export function MemoryList({ memories, state, online }: { memories: Memories; state: MemoriesState; online: string }) {
  const { status, rows, query } = state;
  // Skink's AI, or its memory, may only be starting, or starting again.
  useEffect(() => {
    if (status !== "away" && status !== "failed") return;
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
      // Unless the keyboard has gone elsewhere meanwhile.
      if (held && !button.isConnected && nothingFocused()) list.current?.children[from]?.querySelector("button")?.focus();
    });
  };

  return (
    <div className="skink-memories">
      <p>
        What Skink remembers is stored on {navigator.platform.startsWith("Mac") ? "this Mac" : "this computer"}. When it’s relevant, Skink can send it to the online AI you choose.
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
