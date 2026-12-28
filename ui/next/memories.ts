/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The list of what Skink remembers, in Settings, with no DOM dependency
// (memories.test.ts). Memories can hold a page's words: show them as text only.
// Only words that aren't saved yet outlive the open list.

import type { Unsubscribe } from "../src/agent/connection.ts";
import type { Memory, MemoryPage } from "../src/wire/client.ts";

export type { Memory, MemoryPage };

export interface MemoriesHost {
  /** null while Skink's AI, and its memory with it, isn't running. An edit
   * fails then. */
  list(query: string, after: string | null): Promise<MemoryPage | null>;
  /** The new memory, also when an earlier try had saved these words and its
   * answer was lost. Null when the old one had changed or gone. "unsure" when
   * it can't be known now: asking again with the same words finds out, and
   * never saves them twice. */
  edit(id: string, words: string): Promise<Memory | null | "unsure">;
}

export interface MemoryRow {
  /** Stays when a rewording gives the memory another id. */
  key: number;
  memory: Memory;
  /** New words that aren't saved yet, shown in place of the old ones. */
  draft: string | null;
  /** The words of a save that may have worked: `memory` can be the old one. */
  tried?: string;
  /** The memory changed or went elsewhere, so they can't be saved. */
  stale: boolean;
  editing: boolean;
  /** Being saved. */
  busy: boolean;
  note: string;
}

export interface MemoriesState {
  open: boolean;
  /** "away" while Skink's AI isn't running. */
  status: "reading" | "ready" | "away" | "failed";
  /** All there are, whatever is searched for. null until it's known. */
  count: number | null;
  query: string;
  rows: MemoryRow[];
  more: boolean;
  /** The next page is being read. */
  adding: boolean;
  note: string;
}

/** The agent skips memories over 1,000 code points. Show older, longer
 * memories in full but don't save corrections the agent can't use. */
export const MEMORY_LIMIT = 1000;
const characters = (text: string) => [...text].length;
/** The most it looks for at once. */
const QUERY_LIMIT = 1000;

const CLOSED: Omit<MemoriesState, "count"> = { open: false, status: "reading", query: "", rows: [], more: false, adding: false, note: "" };

/** Where a memory is from, or why the AI in use isn't given it. `online` is the
 * name of that AI, or "" for the one on this computer. */
export function memoryLine({ provenance, checked, edited }: Memory, online: string, now = new Date()): string {
  if (online && !checked && !edited) return "Not brought up with an online AI";
  const at = new Date(provenance?.at ?? "");
  if (Number.isNaN(at.getTime())) return "";
  const day = at.toLocaleDateString(undefined, { day: "numeric", month: "long", ...(at.getFullYear() !== now.getFullYear() && { year: "numeric" }) });
  switch (provenance?.source) {
    case "user_turn":
      return provenance.chat_id === "settings" ? `You wrote this on ${day}` : `You said this on ${day}`;
    case "conversation":
      return `From a conversation, ${day}`;
    case "import":
      return `Brought in on ${day}`;
  }
  let site = "";
  try {
    site = new URL(provenance?.site ?? "").host;
  } catch {
    // Not from a site.
  }
  return site ? `From ${site}, ${day}` : day;
}

export class Memories {
  #host: MemoriesHost;
  #state: MemoriesState = { ...CLOSED, count: null };
  #listeners = new Set<() => void>();
  #keys = 0;
  // Changes when the list is opened, closed or read again, so that a late page
  // isn't added to another list.
  #time = 0;
  // Rows with words that weren't saved when the list closed.
  #unsaved: MemoryRow[] = [];
  #reading = false;
  #again = false;
  // The last id the service gave: it says where the next page starts, whatever
  // happened to that memory since.
  #last: string | null = null;

  constructor(host: MemoriesHost) {
    this.#host = host;
  }

  subscribe = (listener: () => void): Unsubscribe => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  getSnapshot = (): MemoriesState => this.#state;

  #set(change: Partial<MemoriesState>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of [...this.#listeners]) listener();
  }

  #change(key: number, change: Partial<MemoryRow>): void {
    this.#set({ rows: this.#state.rows.map(row => (row.key === key ? { ...row, ...change } : row)) });
  }

  #rows(memories: Memory[]): MemoryRow[] {
    return memories.map(memory => ({ key: ++this.#keys, memory, draft: null, stale: false, editing: false, busy: false, note: "" }));
  }

  /** For the line on the settings page. The list itself isn't read again. */
  async recount(): Promise<void> {
    const page = await this.#host.list("", null).catch(() => undefined);
    // undefined when it couldn't be read this once: the last count stands.
    if (page !== undefined) this.#set({ count: page?.total ?? null });
  }

  open(): void {
    this.#time++;
    this.#set({ ...CLOSED, open: true });
    void this.#read();
  }

  /** Lets go of every row, but not of words that aren't saved. */
  close(): void {
    if (!this.#state.open) return;
    this.#time++;
    this.#unsaved.push(...this.#state.rows.filter(row => row.editing && !row.stale && row.draft !== null && (row.tried !== undefined || row.draft !== row.memory.content)));
    this.#last = null;
    this.#set(CLOSED);
    void this.recount();
  }

  /** Read again after "away" or "failed". */
  retry(): void {
    if (!this.#reading && this.#state.open && this.#state.status !== "ready") void this.#read();
  }

  search(query: string): void {
    if (query === this.#state.query) return;
    this.#set({ query, note: "" });
    void this.#read();
  }

  // One at a time, so typing quickly asks only for the first and the last.
  async #read(): Promise<void> {
    if (this.#reading) {
      this.#again = true;
      return;
    }
    this.#reading = true;
    try {
      do {
        this.#again = false;
        const { query } = this.#state;
        const time = ++this.#time;
        // First, because it can still make that save: the list then has it.
        if (this.#unsaved.some(row => row.tried !== undefined)) {
          const settled = await Promise.all(this.#unsaved.splice(0).map(row => this.#settled(row)));
          this.#unsaved.push(...settled.filter(row => row !== null));
        }
        const page = await this.#host.list(query.trim(), null).catch(() => undefined);
        const unsaved = page ? await this.#stillThere() : [];
        if (this.#again || time !== this.#time || !this.#state.open) {
          this.#unsaved.push(...unsaved);
          continue;
        }
        if (!page) this.#set({ status: page === null ? "away" : "failed", rows: this.#kept(), more: false, adding: false });
        else {
          this.#last = page.memories.at(-1)?.id ?? null;
          this.#set({
            status: "ready", rows: this.#merge(page.memories, unsaved), more: page.more, adding: false,
            ...(!query.trim() && { count: page.total }),
          });
        }
      } while (this.#again && this.#state.open);
    } finally {
      this.#reading = false;
    }
  }

  /** Rows that another reading mustn't take away: their words aren't saved. */
  #kept(): MemoryRow[] {
    return this.#state.rows.filter(row => row.editing || row.busy);
  }

  /** What the service gave, with the kept rows where they belong. */
  #merge(memories: Memory[], unsaved: MemoryRow[]): MemoryRow[] {
    const kept = [...this.#kept(), ...unsaved];
    // One that's still there keeps its key, and with it the keyboard.
    const rows = this.#rows(memories).map(row => kept.find(one => one.memory.id === row.memory.id) ??
      { ...row, key: this.#state.rows.find(one => one.memory.id === row.memory.id)?.key ?? row.key });
    for (const row of kept.filter(one => !rows.includes(one))) {
      const at = rows.findIndex(one => (one.memory.provenance?.at ?? "") <= (row.memory.provenance?.at ?? ""));
      rows.splice(at < 0 ? rows.length : at, 0, row);
    }
    return rows;
  }

  /** The unsaved rows whose memory is still listed. One that was forgotten or
   * reworded since is let go. When there's no telling, it waits for another time. */
  async #stillThere(): Promise<MemoryRow[]> {
    const rows = this.#unsaved.splice(0);
    const there = await Promise.all(rows.map(row => row.tried === undefined ? this.#listed(row.memory).catch(() => null) : null));
    this.#unsaved.push(...rows.filter((_, i) => there[i] === null));
    return rows.filter((row, i) => there[i] && row.draft !== row.memory.content);
  }

  /** The row once it's known what became of its last save, null when its memory
   * had changed or gone, and the same row when that still can't be known. */
  async #settled(row: MemoryRow): Promise<MemoryRow | null> {
    if (row.tried === undefined) return row;
    const memory = await this.#host.edit(row.memory.id, row.tried).catch(() => "unsure" as const);
    if (memory === "unsure") return row;
    return memory && { ...row, memory, tried: undefined, note: "" };
  }

  /** Null when the list can't be read. Newer memories may have the same words,
   * so it may not be on the first page. */
  async #listed({ id, content }: Memory): Promise<boolean | null> {
    const found = await this.#find(content, one => one.id === id);
    return found && found !== "none";
  }

  /** The newest memory with these words that is meant, or "none". */
  async #find(words: string, meant: (memory: Memory) => boolean): Promise<Memory | "none" | null> {
    const query = [...words].slice(0, QUERY_LIMIT).join("").trim();
    for (let after: string | null = null; ;) {
      const page: MemoryPage | null = await this.#host.list(query, after);
      if (!page) return null;
      const found = page.memories.find(meant);
      if (found) return found;
      after = page.memories.at(-1)?.id ?? null;
      if (!page.more || after === null) return "none";
    }
  }

  async more(): Promise<void> {
    const { more, adding, query } = this.#state;
    if (!more || adding || this.#reading) return;
    const time = this.#time;
    this.#set({ adding: true, note: "" });
    const page = await this.#host.list(query.trim(), this.#last).catch(() => null);
    if (time !== this.#time) return;
    if (!page) return this.#set({ adding: false, note: "Skink couldn’t show more. Try again." });
    this.#last = page.memories.at(-1)?.id ?? this.#last;
    const shown = new Set(this.#state.rows.map(row => row.memory.id));
    this.#set({ adding: false, rows: [...this.#state.rows, ...this.#rows(page.memories.filter(memory => !shown.has(memory.id)))], more: page.more });
  }

  /** `editing` false gives the old words back. */
  edit(key: number, editing = true): void {
    if (this.#state.rows.some(row => row.key === key && row.stale)) this.#set({ rows: this.#state.rows.filter(row => row.key !== key) });
    else if (!editing && this.#state.rows.some(row => row.key === key && row.tried !== undefined)) {
      // Its memory may be the old one. The list knows.
      this.#set({ rows: this.#state.rows.filter(row => row.key !== key) });
      void this.#read();
    } else this.#change(key, { editing, draft: null, note: "" });
    // Kept only for the words that were being typed there: it goes. The list
    // isn't read again, which would take away the pages after the first.
    const wanted = this.#state.query.trim().toLowerCase();
    if (!editing) this.#set({ rows: this.#state.rows.filter(row => row.key !== key || row.memory.content.toLowerCase().includes(wanted)) });
  }

  type(key: number, draft: string): void {
    this.#change(key, { draft });
  }

  async save(key: number, words: string): Promise<void> {
    const row = this.#state.rows.find(one => one.key === key && !one.busy);
    if (!row) return;
    if (!words.trim() || (words === row.memory.content && row.tried === undefined)) return this.edit(key, false);
    if (characters(words) > MEMORY_LIMIT) return this.#change(key, { draft: words, note: `That’s too long. ${MEMORY_LIMIT.toLocaleString()} characters is the most.` });
    const saving = { ...row, busy: true, editing: false, note: "", draft: words };
    const failed = { busy: false, editing: true, note: "Skink couldn’t save this. Try again." };
    this.#change(key, saving);
    // First what became of the last try, unless this is the same one again.
    const from = row.tried === undefined || row.tried === words ? row : await this.#settled(row);
    // undefined when it failed, null when the old one had changed or gone.
    const answer = from && (from.tried !== undefined && from.tried !== words ? "unsure"
      : from.memory.content === words ? from.memory
      : await this.#host.edit(from.memory.id, words).catch(() => (from.tried === undefined ? undefined : "unsure")));
    const memory = answer === "unsure" ? undefined : answer;
    if (answer === "unsure") failed.note = "Skink couldn’t check whether this was saved. Try again.";
    if (from) Object.assign(saving, { memory: from.memory, tried: answer === "unsure" ? from.tried ?? words : answer === undefined ? from.tried : undefined });
    if (!this.#state.rows.some(one => one.key === key)) {
      // The list closed. What was typed is there the next time.
      if (memory !== undefined) return;
      this.#unsaved.push({ ...saving, ...failed });
      if (this.#state.open) await this.#read();
      return;
    }
    if (memory === undefined) return this.#change(key, { ...failed, memory: saving.memory, tried: saving.tried });
    if (memory) {
      // A reading during the save may have found the new words already. With
      // other words being typed there, that row stays and this one goes.
      if (this.#state.rows.some(one => one.key !== key && one.memory.id === memory.id && (one.editing || one.busy)))
        return this.#set({ rows: this.#state.rows.filter(one => one.key !== key) });
      this.#set({ rows: this.#state.rows.filter(one => one.key === key || one.memory.id !== memory.id) });
      return this.#change(key, { memory, draft: null, tried: undefined, stale: false, busy: false });
    }
    // As when it was forgotten in a task.
    this.#change(key, { busy: false, editing: true, tried: undefined, stale: true, note: "This memory has changed. Skink can’t save these words to the previous version." });
    await this.#read();
  }
}
