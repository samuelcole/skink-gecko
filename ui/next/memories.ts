/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The list of what Skink remembers, in Settings, with no DOM dependency
// (memories.test.ts). Memories can hold a page's words: show them as text only.
// Only words that aren't saved yet outlive the open list, so a forgotten memory
// leaves no trace here.

import type { Unsubscribe } from "../src/agent/connection.ts";
import type { Memory, MemoryPage } from "../src/wire/client.ts";

export type { Memory, MemoryPage };

export interface MemoriesHost {
  /** null while Skink's AI, and its memory with it, isn't running. The others
   * fail then. */
  list(query: string, after: string | null): Promise<MemoryPage | null>;
  /** The new memory, or null when the old one had changed or gone. */
  edit(id: string, words: string): Promise<Memory | null>;
  /** Whether it was still there to forget. `reason` can be "". */
  forget(id: string, reason: string): Promise<boolean>;
  restore(id: string): Promise<Memory | null>;
}

export interface MemoryRow {
  /** Stays when a rewording gives the memory another id. */
  key: number;
  memory: Memory;
  /** New words that aren't saved yet, shown in place of the old ones. */
  draft: string | null;
  /** The memory changed or went elsewhere, so they can't be saved. */
  stale: boolean;
  editing: boolean;
  /** Why it's being forgotten, while that's asked. */
  reason: string | null;
  /** Being saved, forgotten or brought back. */
  busy: boolean;
  /** Just forgotten, so it can still be undone. */
  gone: boolean;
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

/** skink-memory counts characters as Python does, not as JavaScript does. */
export const MEMORY_LIMIT = 4000;
export const REASON_LIMIT = 300;
const characters = (text: string) => [...text].length;

const CLOSED: Omit<MemoriesState, "count"> = { open: false, status: "reading", query: "", rows: [], more: false, adding: false, note: "" };

/** Where a memory is from, or why the AI in use isn't given it. `online` is the
 * name of that AI, or "" for the one on this computer. */
export function memoryLine({ provenance, checked }: Memory, online: string, now = new Date()): string {
  if (online && !checked) return "Only used on this computer";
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
  // Forgotten rows that what's looked for doesn't match, for Undo.
  #hidden: MemoryRow[] = [];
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
    const changed = (row: MemoryRow) => (row.key === key ? { ...row, ...change } : row);
    this.#hidden = this.#hidden.map(changed);
    this.#set({ rows: this.#state.rows.map(changed) });
  }

  #rows(memories: Memory[]): MemoryRow[] {
    return memories.map(memory => ({ key: ++this.#keys, memory, draft: null, stale: false, editing: false, reason: null, busy: false, gone: false, note: "" }));
  }

  /** For the line on the settings page. The list itself isn't read again. */
  async recount(): Promise<void> {
    const page = await this.#host.list("", null).catch(() => null);
    this.#set({ count: page?.total ?? null });
  }

  open(): void {
    this.#time++;
    this.#set({ ...CLOSED, open: true });
    void this.#read();
  }

  /** Lets go of every row, and with it the way to undo. */
  close(): void {
    if (!this.#state.open) return;
    this.#time++;
    this.#unsaved.push(...this.#state.rows.filter(row => row.editing && !row.stale && row.draft !== null && row.draft !== row.memory.content));
    this.#last = null;
    this.#hidden = [];
    this.#set(CLOSED);
    void this.recount();
  }

  /** Read again after "away" or "failed". */
  retry(): void {
    if (this.#state.open && this.#state.status !== "ready") void this.#read();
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

  /** Rows that another reading mustn't take away: those with words that aren't
   * saved, and those that can be undone. */
  #kept(): MemoryRow[] {
    return this.#state.rows.filter(row => row.editing || row.reason !== null || row.busy || row.gone);
  }

  /** What the service gave, with the kept rows where they belong. A forgotten
   * one shows only where its words are looked for, as before. */
  #merge(memories: Memory[], unsaved: MemoryRow[]): MemoryRow[] {
    const wanted = this.#state.query.trim().toLowerCase();
    this.#hidden.push(...this.#kept().filter(row => row.gone));
    const gone = this.#hidden.filter(row => row.memory.content.toLowerCase().includes(wanted));
    this.#hidden = this.#hidden.filter(row => !gone.includes(row));
    const kept = [...this.#kept().filter(row => !row.gone), ...unsaved, ...gone];
    const rows = this.#rows(memories).map(row => kept.find(one => one.memory.id === row.memory.id) ?? row);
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
    const there = await Promise.all(rows.map(({ memory }) => this.#listed(memory).catch(() => null)));
    this.#unsaved.push(...rows.filter((_, i) => there[i] === null));
    return rows.filter((_, i) => there[i]);
  }

  /** Null when the list can't be read. Newer memories may have the same words,
   * so it may not be on the first page. */
  async #listed({ id, content }: Memory): Promise<boolean | null> {
    for (let after: string | null = null; ;) {
      const page: MemoryPage | null = await this.#host.list(content, after);
      if (!page) return null;
      if (page.memories.some(one => one.id === id)) return true;
      after = page.memories.at(-1)?.id ?? null;
      if (!page.more || after === null) return false;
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
    else this.#change(key, { editing, draft: null, note: "" });
  }

  type(key: number, draft: string): void {
    this.#change(key, { draft });
  }

  /** The row says the new words at once: an AI may look for passwords in them
   * before the answer comes. */
  async save(key: number, text: string): Promise<void> {
    const row = this.#idle(key);
    const words = text.trim();
    if (!row) return;
    if (!words || words === row.memory.content) return this.edit(key, false);
    if (characters(words) > MEMORY_LIMIT) return this.#change(key, { draft: words, note: `That’s too long. ${MEMORY_LIMIT.toLocaleString()} characters is the most.` });
    this.#change(key, { busy: true, editing: false, note: "", draft: words });
    await this.#act(key, () => this.#host.edit(row.memory.id, words),
      memory => memory && { memory, draft: null },
      { editing: true, note: "Skink couldn’t save this. Try again." });
  }

  /** Asks why, first. null lets it be. */
  why(key: number, reason: string | null = ""): void {
    this.#change(key, { reason, note: "" });
  }

  /** The reason goes with the row's question: nothing here keeps it. */
  async forget(key: number, reason = ""): Promise<void> {
    const row = this.#idle(key);
    if (!row) return;
    this.#change(key, { busy: true, reason: null, note: "" });
    await this.#act(key, () => this.#host.forget(row.memory.id, reason.trim()), forgotten => forgotten && { gone: true },
      { reason, note: "Skink couldn’t forget this. Try again." });
  }

  async undo(key: number): Promise<void> {
    const row = this.#idle(key);
    if (!row?.gone) return;
    this.#change(key, { busy: true, note: "" });
    await this.#act(key, () => this.#host.restore(row.memory.id), memory => memory && { memory, gone: false }, { note: "Skink couldn’t bring this back. Try again." });
  }

  #idle(key: number): MemoryRow | undefined {
    return this.#state.rows.find(row => row.key === key && !row.busy);
  }

  async #act<T>(key: number, ask: () => Promise<T>, done: (answer: T) => Partial<MemoryRow> | null | false, failed: Partial<MemoryRow>): Promise<void> {
    const asked = this.#state.rows.find(row => row.key === key)!;
    let change: Partial<MemoryRow> | null | false;
    try {
      change = done(await ask());
    } catch {
      change = failed;
    }
    const all = [...this.#state.rows, ...this.#hidden];
    if (!all.some(row => row.key === key)) {
      // The list closed. What was typed is there the next time.
      if (change !== failed || asked.draft === null) return;
      this.#unsaved.push({ ...asked, ...failed, busy: false });
      if (this.#state.open) await this.#read();
      return;
    }
    if (change) {
      // A reading during the save may have found the new words already.
      const id = change.memory?.id;
      if (id) this.#set({ rows: this.#state.rows.filter(row => row.key === key || row.memory.id !== id) });
      return this.#change(key, { ...change, busy: false });
    }
    // It had changed or gone meanwhile, as when it was forgotten in a task.
    if (asked.draft !== null) this.#change(key, { busy: false, editing: true, stale: true, note: "This had changed since, so Skink couldn’t save your words." });
    else {
      this.#set({ rows: this.#state.rows.filter(row => row.key !== key), note: "That one had changed, so Skink read the list again." });
    }
    await this.#read();
  }
}
