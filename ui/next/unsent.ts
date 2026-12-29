/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What the person has typed and not sent, so that closing the window or
// quitting loses none of it. The agent keeps it (skink/drafts), this window
// only says what it is. It's never sent for them: it goes back in its box.

import { useEffect, useState } from "react";
import type { AcpClient, UnsentWords } from "../src/agent/connection.ts";

const PAUSE_MS = 500;

/** Words that go back in a box, before anything newer there. */
export function putBack(text: string, current: string): string {
  return current === "" ? text : text === "" ? current : `${text}\n\n${current}`;
}

/** Each task's words: those on their way to Skink, then those in its box. */
export function together(first: Record<string, string>, then: Record<string, string>): Record<string, string> {
  const all = { ...then };
  for (const [id, text] of Object.entries(first)) all[id] = putBack(text, all[id] ?? "");
  return all;
}

type Client = Pick<AcpClient, "readUnsent" | "saveUnsent">;

export class Unsent {
  #words: UnsentWords = { new: "", items: {} };
  // Last saved or in flight per box (undefined key for a new task).
  // Until we've read the agent's copy, don't risk writing over it.
  #told: Map<string | undefined, { text: string; refused?: boolean }> | null = null;
  #client: Client | null = null;
  #restored = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #pause: number;

  constructor(pause = PAUSE_MS) {
    this.#pause = pause;
  }

  /** An agent has started. The window's first one gives back what was there
   * when the last window closed. */
  async use(client: Client, restore: (words: UnsentWords) => void): Promise<void> {
    this.#client = client;
    this.#told = null;
    const saved = await client.readUnsent().catch(() => null);
    if (!saved || this.#client !== client) return;
    this.#told = new Map([[undefined, { text: saved.new }]]);
    for (const [id, text] of Object.entries(saved.items)) this.#told.set(id, { text });
    if (!this.#restored) {
      this.#restored = true;
      this.#words = { new: putBack(saved.new, this.#words.new), items: together(saved.items, this.#words.items) };
      restore(saved);
    }
    this.#later();
  }

  keep(words: UnsentWords): void {
    this.#words = words;
    this.#later();
  }

  // Not put off by more typing, so a crash costs half a second of it at most.
  #later(): void {
    this.#timer ??= setTimeout(() => this.save(false), this.#pause);
  }

  /** Retry unchanged refusals on pagehide, not on every render. */
  save(closing = true): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    const told = this.#told;
    if (!told || !this.#client) return;
    const { new: words, items } = this.#words;
    for (const id of new Set([...told.keys(), ...Object.keys(items)])) {
      const text = id === undefined ? words : items[id] ?? "";
      const last = told.get(id);
      if (text === (last?.text ?? "") && !(closing && last?.refused)) continue;
      // Don't wait for an earlier reply: pagehide may be our last chance.
      // A refusal invalidates only its own attempt, even after a reconnect.
      const attempt = { text, refused: false };
      told.set(id, attempt);
      this.#client.saveUnsent(text, id).catch(() => { attempt.refused = true; });
    }
  }
}

/** Keeps what's in the boxes now, and gives back what was in them. */
export function useUnsent(client: AcpClient | null, words: UnsentWords, restore: (words: UnsentWords) => void): void {
  const [unsent] = useState(() => new Unsent());
  useEffect(() => {
    if (client) void unsent.use(client, restore);
  }, [client]);
  useEffect(() => unsent.keep(words));
  // Before the window's "unload", when the host closes the agent.
  useEffect(() => {
    const save = () => unsent.save();
    window.addEventListener("pagehide", save);
    return () => window.removeEventListener("pagehide", save);
  }, []);
}
