/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { ForgetResult, Memory, MemoryPage } from "../src/wire/client.ts";

interface MemoriesHost {
  /** Null while the agent or memory service is starting. */
  list(query: string, after: string | null): Promise<MemoryPage | null>;
  forget?(id: string, reason?: string, revision?: number): Promise<ForgetResult>;
}

export interface MemoriesState {
  open: boolean;
  count: number | null;
  query: string;
  rows: Memory[];
  more: boolean;
  reading: boolean;
  failed: boolean;
  away: boolean;
  pending: string | null;
  checking: boolean;
  reasonAI: MemoryPage["reasonAI"];
  notice: { index: number; text: string } | null;
}

const closed: MemoriesState = {
  open: false, count: null, query: "", rows: [], more: false, reading: false, failed: false, away: false,
  pending: null, notice: null, checking: false, reasonAI: undefined,
};

export function memoryLine({ provenance, checked, browsing, visits }: Memory, online: string): string {
  if (browsing && visits?.length) {
    // The saved offset belongs to the visit, not to the computer showing it now.
    const times = visits.slice(-3).reverse().map(at => at.slice(0, 16).replace("T", " "));
    return `${visits.length === 1 ? "First visit" : `First visits on ${visits.length} days`} · ${times.join(" · ")}`;
  }
  if (online && !checked && !browsing) return "Not brought up with an online AI";
  const at = new Date(provenance?.at ?? "");
  if (Number.isNaN(at.getTime())) return "";
  const day = at.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
  switch (provenance?.source) {
    case "user_turn":
      return provenance.chat_id === "settings" ? `You wrote this on ${day}` : `You said this on ${day}`;
    case "conversation":
      return `From a conversation, ${day}`;
    case "import":
      return `Brought in on ${day}`;
  }
  if (provenance?.site) {
    try {
      const site = new URL(provenance.site).host;
      if (site) return `From ${site}, ${day}`;
    } catch {
      // The date still stands on its own.
    }
  }
  return day;
}

export class Memories {
  #host: MemoriesHost;
  #state = closed;
  #listeners = new Set<() => void>();

  constructor(host: MemoriesHost) {
    this.#host = host;
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };

  getSnapshot = () => this.#state;

  #set(change: Partial<MemoriesState>) {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }

  recount() {
    if (!this.#state.open && !this.#state.reading) return this.#read(false);
  }

  open() {
    this.#set({ ...closed, open: true });
    return this.#read(false);
  }

  close() {
    this.#set({ ...closed, count: this.#state.pending ? null : this.#state.count });
  }

  search(query: string) {
    if (this.#state.pending) return;
    this.#set({ query, rows: [], more: false, notice: null });
    return this.#read(false);
  }

  more() {
    if (this.#state.more && !this.#state.reading && !this.#state.pending) return this.#read(true);
  }

  async forget(id: string, draft = "", provider = "") {
    const { rows, reading, pending, count, reasonAI } = this.#state;
    const index = rows.findIndex(row => row.id === id);
    if (index < 0 || reading || pending || !this.#host.forget) return;
    const eligible = reasonAI?.provider === provider && (provider === "Local" || rows[index].checked);
    const reason = eligible ? draft.trim() || undefined : undefined;
    this.#set({ pending: id, checking: !!reason, notice: null });
    const request = this.#state;
    let result: ForgetResult | undefined;
    try {
      result = await this.#host.forget(id, reason, reason ? reasonAI?.revision : undefined);
    } catch {
      // Losing the answer doesn't tell us whether the mark was saved.
    }
    if (request !== this.#state) return;
    if (result?.forgotten === true) {
      this.#set({ pending: null, checking: false, rows: rows.filter(row => row.id !== id),
        count: count === null ? null : Math.max(0, count - 1),
        notice: { index, text: draft.trim() && (!reason || result.reason_kept !== true)
          ? "Marked as forgotten. Skink couldn’t keep the reason." : "Marked as forgotten" } });
    } else {
      this.#set({ pending: null, checking: false, notice: { index: index + 1, text: result?.forgotten === false
        ? "Skink couldn’t forget this memory." : "Skink couldn’t confirm whether this memory was forgotten." } });
    }
  }

  async #read(append: boolean) {
    this.#set({ reading: true, failed: !this.#state.open && this.#state.failed, away: false });
    // Any change, including closing and reopening with the same query,
    // supersedes this page. A count never keeps a copy of the rows.
    const request = this.#state;
    const query = request.query.trim();
    try {
      const page = await this.#host.list(query, append ? request.rows.at(-1)?.id ?? null : null);
      if (this.#state !== request) return;
      if (!page) return this.#set({ reading: false, failed: false, away: true, count: null });
      this.#set({
        reading: false, failed: false,
        count: query ? request.count : page.total,
        rows: !request.open ? [] : append ? request.rows.concat(page.memories) : page.memories,
        more: request.open && page.more,
        reasonAI: request.open ? page.reasonAI : undefined,
      });
    } catch {
      if (this.#state === request) this.#set({ reading: false, failed: true, count: null });
    }
  }
}
