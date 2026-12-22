/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What the to-do list screen does, with no DOM dependency (list.test.ts).
// The agent keeps the list; this holds only what's true of this window
// right now: which item is running, which are waiting their turn, and which
// one is open. Losing it on a restart loses nothing the person entered.

import { AcpError, type AcpClient, type Item, type ItemChange, type Unsubscribe } from "../src/agent/connection.ts";
import { createTaskStore, type TaskStore } from "../src/agent/store.ts";

export interface ListState {
  /** Null until the agent first answers. */
  items: Item[] | null;
  running: string | null;
  /** Items waiting for the running one to finish, in order. */
  queued: string[];
  removing: string[];
  /** Finished since this window opened, and not looked at yet. */
  unseen: string[];
  /** The item whose conversation is showing, if any. */
  open: string | null;
  error: string | null;
}

/** Whether an item waits for the person: it's open, and Skink isn't on it or
 * about to be. That includes one Skink stopped on to ask something. */
export function needsYou(item: Item, state: ListState): boolean {
  const id = item.identifier;
  if (item.state !== "open" || state.removing.includes(id) || state.queued.includes(id)) return false;
  return item.status === "waiting" || state.running !== id;
}

const MAX_TEXT_BYTES = 4096; // the agent's own limit

function readable(error: unknown): string {
  if (error instanceof AcpError) {
    if (error.reason === "items_unreadable") return "Skink can't read your list. The file wasn't changed.";
    if (error.reason === "other_provider") {
      return "This was done with a different model, so it can't be removed while you're using this one.";
    }
  }
  return error instanceof Error ? error.message : String(error);
}

export class TaskList {
  #client: AcpClient;
  #cwd: string;
  #state: ListState = { items: null, running: null, queued: [], removing: [], unseen: [], open: null, error: null };
  #listeners = new Set<() => void>();
  #stores = new Map<string, TaskStore>();
  // The session the browser's page tools are bound to: the last one created
  // or loaded. Prompting any other needs a load first.
  #bound: string | null = null;
  // The agent runs one turn at a time and refuses to load or delete a chat
  // meanwhile, so everything that touches a chat goes through here in order.
  #chain: Promise<unknown> = Promise.resolve();
  // One per waiting request, so stopping it can't be undone by a later one
  // for the same item.
  #tickets = new Map<string, symbol>();
  #refreshes = 0;
  // The running item was stopped, perhaps before there was a turn to cancel.
  #stopped = false;
  #disposed = false;
  #stopTask: Unsubscribe;

  constructor(client: AcpClient, cwd: string) {
    this.#client = client;
    this.#cwd = cwd;
    this.#stopTask = client.onTask((sessionId, task) => {
      const items = this.#state.items;
      if (!items?.some(item => item.sessionId === sessionId && item.status !== task.status)) return;
      this.#set({ items: items.map(item => (item.sessionId === sessionId ? { ...item, status: task.status } : item)) });
    });
  }

  subscribe = (listener: () => void): Unsubscribe => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  getSnapshot = (): ListState => this.#state;

  dispose(): void {
    this.#disposed = true;
    this.#stopTask();
    for (const store of this.#stores.values()) store.dispose();
    this.#listeners.clear();
  }

  /** The conversation of an item, once it has been run or loaded here. */
  conversation(id: string): TaskStore | null {
    const session = this.#item(id)?.sessionId;
    return (session && this.#stores.get(session)) || null;
  }

  #set(change: Partial<ListState>): void {
    if (this.#disposed) return;
    this.#state = { ...this.#state, ...change };
    for (const listener of [...this.#listeners]) listener();
  }

  #item(id: string): Item | undefined {
    return this.#state.items?.find(item => item.identifier === id);
  }

  /** Runs one change and shows its failure; true if it worked. */
  async #try(change: () => Promise<unknown>): Promise<boolean> {
    let error: string | null = null;
    try {
      await change();
    } catch (caught) {
      error = readable(caught);
    }
    if (error !== this.#state.error) this.#set({ error });
    await this.#refresh(error !== null);
    return error === null;
  }

  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#chain.then(work);
    this.#chain = next.catch(() => {});
    return next;
  }

  refresh(): Promise<void> {
    return this.#refresh(false);
  }

  /** `keepError` when a change has just failed: its message says more than
   * this read failing too. */
  async #refresh(keepError: boolean): Promise<void> {
    const turn = ++this.#refreshes;
    try {
      const items = await this.#client.listItems();
      if (turn !== this.#refreshes) return; // a later one has newer answers
      const open = items.some(item => item.identifier === this.#state.open) ? this.#state.open : null;
      this.#set({ items, open });
    } catch (error) {
      if (turn === this.#refreshes && !keepError) this.#set({ error: readable(error) });
    }
  }

  /** First read of the list. Items ticked off just before the last close
   * never got to leave it, so they do now. */
  async start(): Promise<void> {
    await this.refresh();
    const done = this.#state.items?.filter(item => item.state === "done") ?? [];
    if (done.length) await this.#try(() => Promise.all(done.map(item => this.#update(item.identifier, { state: "archived" }))));
  }

  #update(id: string, change: ItemChange): Promise<Item> {
    return this.#client.updateItem(id, change);
  }

  #clean(text: string): string {
    const clean = text.toWellFormed().replaceAll("\0", "").trim();
    if (new TextEncoder().encode(clean).length > MAX_TEXT_BYTES) {
      throw new Error("That's too long for one item. Try a shorter version.");
    }
    return clean;
  }

  /** Adds an item and has Skink start on it, and goes to its conversation
   * unless `stay`. True once it's on the list. */
  async ask(text: string, stay = false): Promise<boolean> {
    let id = "";
    const added = await this.#try(async () => {
      const clean = this.#clean(text);
      if (clean) id = (await this.#client.addItem({ text: clean })).identifier;
    });
    if (added && this.#item(id)) {
      if (!stay) void this.show(id);
      void this.run(id);
    }
    return added;
  }

  edit(id: string, text: string): Promise<boolean> {
    return this.#try(async () => {
      const clean = this.#clean(text);
      if (clean && clean !== this.#item(id)?.text) await this.#update(id, { text: clean });
    });
  }

  tick(id: string, done: boolean): Promise<boolean> {
    if (done) this.stop(id);
    return this.#try(() => this.#update(id, { state: done ? "done" : "open" }));
  }

  /** Ticks off an item from its conversation, and goes back to the list. */
  async finish(id: string): Promise<void> {
    if ((await this.tick(id, true)) && this.#state.open === id) await this.show(null);
  }

  /** Takes a ticked-off item off the list, unless it was unticked since. */
  async archive(id: string): Promise<void> {
    if (this.#state.running === id || this.#tickets.has(id)) return;
    if (this.#item(id)?.state === "done") await this.#try(() => this.#update(id, { state: "archived" }));
  }

  remove(id: string): Promise<boolean> {
    if (this.#state.removing.includes(id)) return Promise.resolve(false);
    this.stop(id);
    this.#set({ removing: [...this.#state.removing, id] });
    return this.#inTurn(async () => {
      const session = this.#item(id)?.sessionId;
      const removed = await this.#try(() => this.#client.removeItem(id));
      if (removed && session) {
        this.#stores.get(session)?.dispose();
        this.#stores.delete(session);
      }
      this.#set({ removing: this.#state.removing.filter(other => other !== id) });
      return removed;
    });
  }

  /** Stops an item that's running, or takes it out of the queue. */
  stop(id: string): void {
    if (this.#tickets.delete(id)) this.#set({ queued: this.#state.queued.filter(other => other !== id) });
    const session = this.#item(id)?.sessionId;
    if (this.#state.running !== id) return;
    this.#stopped = true;
    if (session) this.#client.cancel(session);
  }

  /** Has Skink work on an item: with its own text, or with a follow-up in
   * its conversation. A ticked-off item goes back to open, since it isn't
   * done after all. One that's running or waiting already is left alone. */
  run(id: string, followUp?: string): Promise<boolean> {
    if (this.#state.running === id || this.#state.queued.includes(id)) return Promise.resolve(false);
    const ticket = Symbol(id);
    this.#tickets.set(id, ticket);
    this.#set({ queued: [...this.#state.queued, id] });
    return this.#inTurn(async () => {
      if (this.#tickets.get(id) !== ticket) return false; // stopped while waiting
      this.#tickets.delete(id);
      this.#set({ queued: this.#state.queued.filter(other => other !== id), running: id, unseen: this.#state.unseen.filter(other => other !== id) });
      this.#stopped = false;
      const ran = await this.#try(async () => {
        const item = this.#item(id);
        const text = followUp === undefined ? (item?.text ?? item?.url) : this.#clean(followUp);
        if (!item || !text) return;
        if (item.state !== "open") await this.#update(id, { state: "open" });
        const sessionId = item.sessionId ?? (await this.#newSession(id));
        if (this.#bound !== sessionId) await this.#load(sessionId);
        if (this.#stopped) return;
        await this.#client.prompt({ sessionId, prompt: [{ type: "text", text }] });
      });
      const unseen = ran && !this.#stopped && this.#state.open !== id && this.#item(id);
      this.#set({ running: null, unseen: unseen ? [...this.#state.unseen, id] : this.#state.unseen });
      return ran;
    });
  }

  async #newSession(id: string): Promise<string> {
    const { sessionId } = await this.#client.newSession({ cwd: this.#cwd, mcpServers: [] });
    this.#bound = sessionId;
    // Follow it before anything is sent, so nothing it says is missed.
    this.#stores.set(sessionId, createTaskStore(sessionId, this.#client));
    await this.#update(id, { sessionId });
    await this.refresh();
    return sessionId;
  }

  async #load(sessionId: string): Promise<void> {
    let store = this.#stores.get(sessionId);
    if (!store) this.#stores.set(sessionId, (store = createTaskStore(sessionId, this.#client)));
    this.#bound = null;
    try {
      await store.load({ cwd: this.#cwd, mcpServers: [] });
    } catch (error) {
      // Forget it, so reopening the item tries again.
      store.dispose();
      this.#stores.delete(sessionId);
      throw error;
    }
    this.#bound = sessionId;
  }

  /** Shows an item's conversation, or the list again with null. */
  async show(id: string | null): Promise<void> {
    this.#set({ open: id, error: null, unseen: this.#state.unseen.filter(other => other !== id) });
    const session = id !== null && this.#item(id)?.sessionId;
    if (!session || this.#stores.has(session)) return;
    await this.#inTurn(async () => {
      if (this.#state.open === id && !this.#stores.has(session)) await this.#try(() => this.#load(session));
    });
  }
}
