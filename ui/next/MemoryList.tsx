/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useEffect, useRef, useState } from "react";
import { memoryLine, type Memories, type MemoriesState } from "./memories.ts";

export function MemoryList({ memories, state, online }: { memories: Memories; state: MemoriesState; online: string }) {
  const device = navigator.platform.startsWith("Mac") ? "this Mac" : "this computer";
  const list = useRef<HTMLUListElement>(null);
  const { query, rows, reading, failed, away, more, pending, notice } = state;
  const [asking, ask] = useState<string | null>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const reason = useRef<HTMLInputElement>(null);
  const status = useRef<HTMLLIElement>(null);
  useEffect(() => { if (asking) (reason.current ?? confirm.current)?.focus(); }, [asking]);
  const submit = (id: string) => {
    const draft = reason.current?.value ?? "";
    ask(null);
    void memories.forget(id, draft, online || "Local");
  };
  useEffect(() => { if (notice && !document.activeElement) status.current?.focus(); }, [notice]);
  const cancel = () => {
    ask(null);
    requestAnimationFrame(() => list.current?.querySelectorAll<HTMLButtonElement>("[data-testid=memory-forget]")[rows.findIndex(row => row.id === asking)]?.focus());
  };
  const next = async (button: HTMLButtonElement) => {
    const held = document.activeElement === button;
    await memories.more();
    // Continue at the first new entry without taking focus back from search.
    requestAnimationFrame(() => {
      if (held && (!document.activeElement || document.activeElement === button)) {
        list.current?.querySelectorAll<HTMLLIElement>("[data-testid=memory]")[rows.length]?.focus();
      }
    });
  };
  const items = rows.map(memory => (
    <li key={memory.id} tabIndex={-1} data-testid="memory" aria-busy={pending === memory.id}>
      <p>{memory.content}</p>
      <div className="skink-memory-actions" onKeyDown={event => {
        if (asking !== memory.id || event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }}>
        {asking === memory.id ? <>
          {state.reasonAI?.provider !== (online || "Local") || (online && !memory.checked) ? <span>Forget this memory?</span> : <label className="skink-memory-reason">
            Why forget this?
            <input ref={reason} type="text" data-testid="memory-why" placeholder="Just forget it" maxLength={300}
              autoComplete="off" aria-describedby="memory-reason-info" onKeyDown={event => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                event.stopPropagation();
                submit(memory.id);
              }} />
            <span id="memory-reason-info">{online ? `Skink sends your reason to ${online} to check for passwords.` :
              `Skink checks your reason for passwords on ${device}.`} Skink keeps it with your request, not for answers.</span>
          </label>}
          <button type="button" ref={confirm} className="skink-plain" data-testid="memory-confirm"
            aria-label={`Forget: ${memory.content}`} onClick={event => { if (event.detail <= 1) submit(memory.id); }}>Forget</button>
          <button type="button" className="skink-plain" data-testid="memory-keep"
            aria-label={`Keep: ${memory.content}`} onClick={cancel}>Keep</button>
        </> : <>
          <span>{pending === memory.id ? (state.checking ? "Checking the reason…" : "Forgetting…") : memoryLine(memory, online)}</span>
          <button type="button" className="skink-plain" data-testid="memory-forget" disabled={!!pending || reading}
            aria-label={`Forget: ${memory.content}`} onClick={() => ask(memory.id)}>Forget</button>
        </>}
      </div>
    </li>
  ));
  if (notice) items.splice(notice.index, 0,
    <li key="notice" role="status" tabIndex={-1} ref={status}>{notice.text}</li>);
  return (
    <div className="skink-memories">
      <p>
        What Skink remembers is stored on {device}. When it’s relevant, Skink can send it to the online AI you choose.
        {" "}When you forget something, Skink won’t bring it up on its own. It stays stored on {device}, and past chats don’t change.
      </p>
      <input type="text" placeholder="Find a memory" aria-label="Find a memory" data-testid="memory-find" maxLength={1000} value={query} disabled={!!pending} onChange={event => {
        ask(null);
        void memories.search(event.target.value);
      }} />
      <ul ref={list} aria-busy={reading}>{items}</ul>
      <p role="status">
        {failed ? "Skink couldn’t read this." : away ? "You can see this once Skink’s AI and memory are ready." :
          reading || rows.length || notice ? "" : query.trim() ? "Nothing with those words." : "Nothing yet"}
      </p>
      {(failed || away) && !more && <button type="button" className="skink-plain" onClick={() => void memories.search(query)}>Try again</button>}
      {more && (
        <button type="button" className="skink-plain" data-testid="memory-more" aria-disabled={reading || !!pending || !!asking} onClick={event => { if (!asking) void next(event.currentTarget); }}>
          Show more
        </button>
      )}
    </div>
  );
}
