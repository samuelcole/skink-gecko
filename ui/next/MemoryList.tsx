/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useRef } from "react";
import { memoryLine, type Memories, type MemoriesState } from "./memories.ts";

export function MemoryList({ memories, state, online }: { memories: Memories; state: MemoriesState; online: string }) {
  const list = useRef<HTMLUListElement>(null);
  const { query, rows, reading, failed, away, more } = state;
  const next = async (button: HTMLButtonElement) => {
    const held = document.activeElement === button;
    await memories.more();
    // Continue at the first new entry without taking focus back from search.
    requestAnimationFrame(() => {
      if (held && (!document.activeElement || document.activeElement === button)) {
        list.current?.querySelectorAll("li")[rows.length]?.focus();
      }
    });
  };
  return (
    <div className="skink-memories">
      <p>
        What Skink remembers is stored on {navigator.platform.startsWith("Mac") ? "this Mac" : "this computer"}. When it’s relevant, Skink can send it to the online AI you choose.
      </p>
      <input type="text" placeholder="Find a memory" aria-label="Find a memory" data-testid="memory-find" maxLength={1000} value={query} onChange={event => void memories.search(event.target.value)} />
      <ul ref={list} aria-busy={reading}>
        {rows.map(memory => (
          <li key={memory.id} tabIndex={-1} data-testid="memory">
            <p>{memory.content}</p>
            <span>{memoryLine(memory, online)}</span>
          </li>
        ))}
      </ul>
      <p role="status">
        {failed ? "Skink couldn’t read this." : away ? "You can see this once Skink’s AI and memory are ready." :
          reading || rows.length ? "" : query.trim() ? "Nothing with those words." : "Nothing yet"}
      </p>
      {(failed || away) && !more && <button type="button" className="skink-plain" onClick={() => void memories.search(query)}>Try again</button>}
      {more && (
        <button type="button" className="skink-plain" data-testid="memory-more" aria-disabled={reading} onClick={event => void next(event.currentTarget)}>
          Show more
        </button>
      )}
    </div>
  );
}
