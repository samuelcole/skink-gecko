/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What the to-do list screen does, with no DOM dependency (list.test.ts).
// The agent keeps the list; this holds only what's true of this window
// right now: which items are running, which are waiting their turn, and which
// one is open. Losing it on a restart loses nothing the person entered.

import { AcpError, type AcpClient, type Item, type ItemChange, type ModelState, type Suggestion, type Unsubscribe } from "../src/agent/connection.ts";
import { createTaskStore, type TaskStore } from "../src/agent/store.ts";
import type { Place } from "./choice.ts";
import { putBack } from "./unsent.ts";

export interface ListState {
  /** Null until the agent first answers. */
  items: Item[] | null;
  /** Completed tasks that match what's in the box. None is on the list. */
  found: Item[];
  /** The words `found` answers. */
  foundFor: string;
  /** A completed task that was found and opened: still on show once it isn't
   * found any more. */
  visiting: Item | null;
  /** What Skink offers, not on the list until it's accepted. */
  suggestions: Suggestion[];
  /** Whether the agent takes several tasks at once. If not, one runs and the
   * others wait for it. */
  together: boolean;
  /** Items whose turn is under way, the first one first. */
  running: string[];
  /** Items waiting for one before them to finish, in order. */
  queued: string[];
  /** Items `run()` was asked to start while the model was loading, in
   * order; moved into `queued` once it's ready or has given up. */
  modelWaiting: string[];
  /** What was written while Skink was still busy with an item, by item id. It
   * has a place in the line like any other. `first`: nothing else is before
   * it but what Skink is on now. */
  next: Record<string, { text: string; first: boolean }>;
  /** Chats whose turn waits for this computer's AI, which does one at a time. */
  waitsForLocal: string[];
  removing: string[];
  /** Finished since this window opened, and not looked at yet. */
  unseen: string[];
  /** The item whose conversation is showing, if any. */
  open: string | null;
  error: string | null;
  /** A run's own failure, by item id, shown on that item, not the shared
   * banner above. Cleared by that item's next run, or by Stop. */
  runErrors: Record<string, string>;
  /** Items whose AI service said no, by item id: sending the same again won't
   * help, but another AI or signing in again may. */
  refusals: Record<string, Refusal>;
  /** What was written that the browser asked about before it goes anywhere, by
   * item id, until that run is over. The agent didn't have it then, with `turns` in the
   * conversation; once there are more, the conversation shows it itself. */
  asking: Record<string, { text: string; turns: number }>;
}

/** What the service wouldn't take: the request, the key it came with, or the
 * plan's own limit. "changed": the sign-in was replaced as it worked. */
export type Refusal = "request" | "limit" | "changed" | { place: "otari" | "chatgpt"; server: string | null };
const REFUSALS = new Map<string, "request" | "key" | "limit" | "changed">([
  ["model_refused", "request"], ["otari_credit", "request"], ["key_refused", "key"], ["limit_reached", "limit"], ["signed_out", "changed"],
]);

/** Pressed, not written: "Hand back", by the page. */
const HAND_BACK = Symbol("hand back");
const LOOK = Symbol("look");
const GO_ON = Symbol("go on");
/** Pressed to send the last thing again: see `#work`. */
const AGAIN = Symbol("again");
/** The choice of what's sent while another AI is being set up: whichever that
 * turns out to be. The browser sends nothing with it. */
const NEXT_AI = Infinity;
type FollowUp = string | typeof HAND_BACK | typeof LOOK | typeof GO_ON | typeof AGAIN;

export interface ModelWaitingEntry {
  id: string;
  closeVersion?: number;
  followUp: FollowUp | undefined;
  choice: number;
  resolve(sent: Sent): void;
}

/** An item on the list, found, or on show. */
export function itemOf(state: ListState, id: string | null): Item | undefined {
  const is = (item: Item | null) => item?.identifier === id;
  return state.items?.find(is) ?? state.found.find(is) ?? (is(state.visiting) ? state.visiting! : undefined);
}

/** One of those on its way to another agent's list, with the reply written
 * while it waited. */
export interface HeldEntry extends ModelWaitingEntry {
  next?: Pick<Waiting, "text" | "choice" | "later">;
  /** The item itself, if it's completed: no agent lists those. */
  item?: Item;
  /** There's no agent to take it after all: its words go back in the box. */
  giveUp(): void;
}

/** Only what was written: handing the page back isn't words. */
function wordsOf(replies: [string, FollowUp | undefined][]): Record<string, string> {
  const words: Record<string, string> = {};
  for (const [id, text] of replies) if (typeof text === "string" && text) words[id] = putBack(words[id] ?? "", text);
  return words;
}

/** The replies among what one agent's list left for the next, by item id. */
export function unsentIn(held: HeldEntry[]): Record<string, string> {
  return wordsOf(held.flatMap(({ id, followUp, next }): [string, FollowUp | undefined][] => [[id, followUp], [id, next && allWords(next)]]));
}

/** Whether an item waits for the person: it's open, and Skink isn't on it,
 * about to be, or still waiting for the model (Skink's own to do). */
export function needsYou(item: Item, state: ListState): boolean {
  const id = item.identifier;
  if (item.state !== "open" || state.removing.includes(id) ||
      state.queued.includes(id) || state.modelWaiting.includes(id)) return false;
  return item.status === "waiting" || !state.running.includes(id);
}

/** A task that was sent, and then nobody chose an AI. */
export const NO_MODEL = "Not started. Skink's AI isn't set up.";

export const TOO_LONG = "That's too long to send. Try a shorter version.";
const device = navigator.platform.startsWith("Mac") ? "this Mac" : "this device";
export const NO_SPACE = `Skink couldn’t save that. Free up some space on ${device}, then try again.`;
const MAX_TEXT_BYTES = 4096; // the agent's own limit

function readable(error: unknown, ai = "", action: "save" | "remove" = "save"): string {
  if (error instanceof AcpError) {
    const refusal = REFUSALS.get(error.reason ?? "");
    if (error.reason === "otari_credit" && error.provider === "Otari") return "Otari says there isn't enough credit for this request.";
    if (refusal === "limit") return `${ai || "The AI"} turned this down because of a request limit. Try again later, or choose another AI.`;
    if (refusal && refusal !== "changed") return `${ai || "The AI"} ${refusal === "key" ? "needs you to sign in again" : "turned this down"}.`;
    if (error.reason === "no_space") {
      return action === "remove" ? `Skink couldn’t remove that. Free up some space on ${device}, then try again.` : NO_SPACE;
    }
    if (error.reason === "items_unreadable") return "Skink can't read your list. The file wasn't changed.";
    if (error.reason === "other_provider") {
      return "A different AI worked on this task. Switch back to it to remove the task.";
    }
    if (error.reason === "context_too_long") return "That was too much for the AI to read at once. Try asking for less.";
    if (error.reason === "turn_failed") return "This didn't work. Try again.";
  }
  return error instanceof Error ? error.message : String(error);
}

/** What became of text someone sent: true if it was handled, false if Skink
 * got it but failed, null if it never reached the agent, so only the box it
 * came from can keep it. */
export type Sent = boolean | null;

/** Words waiting to be sent to an item's conversation. */
type Waiting = { text: string; closes: boolean; choice: number; before: object[]; answered?: boolean; held?: boolean; later: { text: string; choice: number }[] };
const allWords = ({ text, later }: Pick<Waiting, "text" | "later">) => [text, ...later.map(other => other.text)].join("\n\n");

export class TaskList {
  /** What people call the AI in use, such as "Otari". */
  ai = "";
  #client: AcpClient;
  #cwd: string;
  #state: ListState = {
    items: null, found: [], foundFor: "", visiting: null, suggestions: [], together: false, running: [], queued: [], modelWaiting: [], next: {}, waitsForLocal: [], removing: [], unseen: [], open: null, error: null,
    runErrors: {}, refusals: {}, asking: {},
  };
  #listeners = new Set<() => void>();
  #stores = new Map<string, TaskStore>();
  #opening = new Map<string, symbol>();
  // Whether `run()` can proceed straight to the chain below; only
  // "loading" blocks, not a failed load.
  #modelReady: boolean;
  #modelWaitingEntries: ModelWaitingEntry[] = [];
  // There's no model at all, so a run asks where to get one first.
  #modelMissing = false;
  #askForModel: (() => Promise<boolean | string>) | undefined;
  #asking = false;
  // What a task says that was left because setting one up failed.
  #setUpFailed = new Map<string, string>();
  // The sessions the browser's page tools are bound to: those created or
  // loaded here, or only the last one if the agent runs one turn at a time.
  // Prompting any other needs a load first.
  #bound = new Set<string>();
  // The agent refuses to load or delete a chat during its turn, so everything
  // that touches a chat goes through its item's line, in order. An agent that
  // runs one turn at a time refuses it during any turn: one line for all.
  #lines = new Map<string, Promise<unknown>>();
  // One per waiting request, so stopping it can't be undone by a later one
  // for the same item.
  #tickets = new Map<string, { giveUp(): void; text: FollowUp | undefined; choice: number }>();
  // The same for what's in `next`, with what was in the line before it.
  // `answered`: the answer before it came while the item wasn't open.
  // `held`: its item still waits for the model, so it has no place yet.
  // `closes`: it was written instead of answering a question, so it goes on
  // with the turn that asked, ahead of the rest of the line.
  // `later`: words for an AI chosen since, which follow in turns of their own.
  #next = new Map<string, Waiting>();
  // Replies on their way to the agent, by item id, until it says it has them.
  #sending = new Map<string, string>();
  /** Told of words in `next` that Skink didn't take, so they can go back in
   * the box they came from. `shown`: the conversation has them already. */
  returned: ((id: string, text: string, shown: boolean) => void) | null = null;
  /** Told of a reply that's sent again. It's in its box as well, where a reply
   * goes when it fails, and would be sent twice from there. */
  retaken: ((id: string, text: string) => void) | null = null;
  // Completed items that something waits to run, found or not: the agent's list
  // doesn't have them until it does.
  #kept = new Map<string, Item>();
  // The conversations the browser asks about, and their items' own status.
  #asks = new Map<string, Item["status"]>();
  /** What an item's last turn was sent, if it failed or was stopped. */
  #unanswered = new Map<string, FollowUp>();
  /** Items at work on what was handed back, until their page is closed. */
  #activeHandBacks = new Set<string>();
  #words = new Map<string, string>(); // of the turns under way, by item id, a task's own as well
  // The number of the model that's chosen now. What's sent belongs to the one
  // chosen then, however long it waits and whichever agent runs it.
  #choice: number;
  #before = 0; // what it was, while it's NEXT_AI
  #refreshes = 0;
  #reading: Promise<void> = Promise.resolve(); // the latest of them
  // Undo or Reopen is on its way to the agent, so they can't leave the list.
  #reopening = new Set<string>();
  #query = "";
  #finds = 0;
  #suggestionReads = 0;
  // Suggestions being started. Each stays where it is until its task is there.
  #accepting = new Set<string>();
  #accepted = new Set<string>();
  // Running items that were stopped, perhaps before there was a turn to cancel.
  #stopped = new Set<string>();
  // A refresh can still show the item as it was before session/new.
  #activeSession = new Map<string, string>();
  #disposed = false;
  #hushed = 0;
  #stopTask: Unsubscribe;

  /** `askForModel` resolves true once there's a model to use, or to what
   * went wrong, if anything did. `choice` is the number of the
   * model this agent started with. */
  constructor(client: AcpClient, cwd: string, model: ModelState["state"] = "ready", askForModel?: () => Promise<boolean | string>, choice = 0) {
    this.#choice = choice;
    this.#askForModel = askForModel;
    this.#client = client;
    this.#cwd = cwd;
    this.#modelReady = model !== "loading";
    this.#stopTask = client.onTask((sessionId, task) => {
      const items = this.#state.items;
      if (task.status === "running" || task.status === "queued") {
        const sent = [...this.#sending.keys()].find(id => this.#item(id)?.sessionId === sessionId);
        if (sent !== undefined) this.#sent(sent);
      }
      const local = task.status === "queued" && task.local === true;
      if (local !== this.#state.waitsForLocal.includes(sessionId)) {
        const others = this.#state.waitsForLocal.filter(other => other !== sessionId);
        this.#set({ waitsForLocal: local ? [...others, sessionId] : others });
      }
      if (!items?.some(item => item.sessionId === sessionId && item.status !== task.status)) return;
      this.#set({ items: this.#asked(items.map(item => (item.sessionId === sessionId ? { ...item, status: task.status } : item))) });
    });
  }

  subscribe = (listener: () => void): Unsubscribe => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  getSnapshot = (): ListState => this.#state;

  /** What the agent said when it started. Set before anything runs. */
  set severalTasks(together: boolean) {
    this.#set({ together });
  }

  dispose(): void {
    for (const id of [...this.#next.keys()]) this.takeBack(id);
    this.#disposed = true;
    this.#stopTask();
    for (const store of this.#stores.values()) store.dispose();
    this.#listeners.clear();
    this.releaseWaiting();
  }

  /** Gives up on what waits for the model, once the agent is gone. */
  releaseWaiting(): void {
    const waiting = this.#modelWaitingEntries;
    this.#modelWaitingEntries = [];
    if (waiting.length) this.#set({ modelWaiting: [] });
    for (const entry of waiting) {
      this.#kept.delete(entry.id);
      this.takeBack(entry.id);
      entry.resolve(null);
    }
  }

  /** Hands over what's waiting for a model, for the list of a new agent to
   * run and settle: this one's agent has closed. */
  release(): HeldEntry[] {
    const waiting = this.#modelWaitingEntries;
    this.#modelWaitingEntries = [];
    const held = waiting.map(entry => {
      const next = this.#next.get(entry.id);
      this.#next.delete(entry.id);
      return {
        ...entry,
        next,
        item: this.#kept.get(entry.id),
        giveUp: () => {
          if (next) this.returned?.(entry.id, allWords(next), false);
          entry.resolve(null);
        },
      };
    });
    this.#set({ modelWaiting: [], next: this.#line() });
    return held;
  }

  /** Runs what another agent's list was holding. */
  take({ id, followUp, choice, resolve, next, item }: HeldEntry): void {
    if (item) this.#kept.set(id, item);
    void this.run(id, followUp, choice).then(resolve);
    if (next) for (const { text, choice } of [next, ...next.later]) this.sendNext(id, text, { choice });
  }

  /** The model's state, at the start or from a later `_skink/model` push.
   * A failed load reaches the agent through the chain below, for its own
   * retry, unless there's no model to load. */
  setModelState(state: ModelState["state"], reason?: ModelState["reason"]): void {
    this.#modelMissing = state === "failed" && reason === "model_missing" && !!this.#askForModel;
    this.#modelReady = state !== "loading" && !this.#modelMissing;
    if (this.#modelReady) this.#startWaiting();
    else if (this.#modelWaitingEntries.length) void this.#findModel();
  }

  async #findModel(): Promise<void> {
    if (this.#asking || !(this.#modelMissing || this.#modelWaitingEntries.some(entry => entry.choice === NEXT_AI))) return;
    this.#asking = true;
    const ready = await this.#askForModel!();
    this.#asking = false;
    if (ready === true) {
      this.setModelState("ready");
      return;
    }
    // With one still loading, what was sent to that goes on waiting for it.
    const left = (entry: ModelWaitingEntry) => this.#modelMissing || entry.choice === NEXT_AI;
    const waiting = this.#modelWaitingEntries.filter(left);
    this.#modelWaitingEntries = this.#modelWaitingEntries.filter(entry => !left(entry));
    const runErrors = { ...this.#state.runErrors };
    for (const { id } of waiting) {
      runErrors[id] = ready || NO_MODEL;
      if (ready) this.#setUpFailed.set(id, ready);
    }
    this.#set({ modelWaiting: this.#modelWaitingEntries.map(entry => entry.id), runErrors });
    for (const entry of waiting) {
      this.#kept.delete(entry.id);
      this.takeBack(entry.id);
      entry.resolve(null);
    }
  }

  /** The AI at this place is being set up. From here on nothing goes to the one
   * before: what's sent waits. Going to this computer's, so does what was
   * already in the line, which would otherwise still go online. With several
   * tasks, what was sent already stays with the AI it was sent to. */
  settingUp(place: Place): void {
    if (this.#choice !== NEXT_AI) this.#before = this.#choice;
    this.#choice = NEXT_AI;
    if (place === "local" && !this.#state.together) for (const entry of this.#inLine()) entry.choice = NEXT_AI;
    // Why the last try failed is old news.
    const runErrors = { ...this.#state.runErrors };
    const old = [...this.#setUpFailed].filter(([id, reason]) => runErrors[id] === reason);
    this.#setUpFailed.clear();
    if (!old.length) return;
    for (const [id] of old) runErrors[id] = NO_MODEL;
    this.#set({ runErrors });
  }

  /** Everything sent that has yet to go. */
  #inLine(): { choice: number }[] {
    return [...this.#modelWaitingEntries, ...[...this.#next.values()].flatMap(next => [next, ...next.later]), ...this.#tickets.values()];
  }

  /** The AI stays the one it was. What waited for another isn't sent to it. */
  stayed(): void {
    this.#set({}); // `replaceAgent` in shell.tsx waits for the question to be over
    if (this.#choice !== NEXT_AI) return;
    this.#choice = this.#before;
    const left = [...this.#tickets].filter(([, { choice }]) => choice === NEXT_AI).map(([id]) => id);
    for (const id of left) this.stop(id);
    if (left.length) this.#set({ runErrors: { ...this.#state.runErrors, ...Object.fromEntries(left.map(id => [id, NO_MODEL])) } });
    // Behind something that waits for the next AI too, they go when that does: see #findModel.
    const waits = (id: string) => !this.#state.together || this.#modelWaitingEntries.some(entry => entry.id === id && entry.choice === NEXT_AI);
    for (const [id, { choice, held }] of [...this.#next]) if (choice === NEXT_AI && !(held && waits(id))) this.takeBack(id);
    for (const [id, entry] of this.#next) {
      const words = entry.later.filter(other => other.choice === NEXT_AI);
      if (!words.length) continue;
      entry.later = entry.later.filter(other => other.choice !== NEXT_AI);
      this.#set({ next: this.#line() });
      this.returned?.(id, words.map(other => other.text).join("\n\n"), false);
    }
  }

  #startWaiting(): void {
    const waiting = this.#modelWaitingEntries.filter(entry => entry.choice !== NEXT_AI);
    this.#modelWaitingEntries = this.#modelWaitingEntries.filter(entry => entry.choice === NEXT_AI);
    this.#set({ modelWaiting: this.#modelWaitingEntries.map(entry => entry.id) });
    // Entered in order, so the chain below (which itself serializes) runs
    // them in the order they were asked to start.
    for (const entry of waiting) {
      void this.#enqueue(entry.id, entry.followUp, entry.choice, entry.closeVersion).then(entry.resolve);
      if (this.#next.get(entry.id)?.held) this.#lineUp(entry.id);
    }
  }

  /** A replay requested by show(), including its wait behind another turn. */
  opening(sessionId: string): boolean {
    return this.#opening.has(sessionId);
  }

  /** The conversation of an item, once it has been run or loaded here. */
  conversation(id: string): TaskStore | null {
    const session = this.#item(id)?.sessionId;
    return (session && this.#stores.get(session)) || null;
  }

  #set(change: Partial<ListState>): void {
    if (this.#disposed) return;
    this.#state = { ...this.#state, ...change };
    if (!this.#hushed) for (const listener of [...this.#listeners]) listener();
  }

  /** With no model set up, a new item is told of only once it's on the list,
   * open and asking for one: one change, so nothing shows of it before the
   * question does. */
  async #atOnce(add: () => Promise<Sent>): Promise<Sent> {
    if (!this.#modelMissing) return add();
    this.#hushed++;
    try {
      return await add();
    } finally {
      this.#hushed--;
      this.#set({});
    }
  }

  #item(id: string): Item | undefined {
    return itemOf(this.#state, id) ?? this.#kept.get(id);
  }

  /** What's open, for the next agent's list to show: see `show`. */
  openItem(): Item | null {
    const { open } = this.#state;
    return (open !== null && this.#item(open)) || null;
  }

  /** Runs one change and shows its failure; true if it worked. */
  async #try(change: () => Promise<unknown>, action: "save" | "remove" = "save"): Promise<boolean> {
    let error: string | null = null;
    try {
      await change();
    } catch (caught) {
      error = readable(caught, "", action);
    }
    if (error !== this.#state.error) this.#set({ error });
    await this.#refresh(error !== null);
    return error === null;
  }

  /** Like `#try`, but a failure shows on this item, not the shared banner. */
  async #tryRun(id: string, change: () => Promise<unknown>): Promise<boolean> {
    // In a narrow window the last save warning shares the reply status.
    if (this.#state.error === NO_SPACE && this.#state.open === id) this.#set({ error: null });
    let error: string | null = null;
    let refusal: Refusal | undefined;
    try {
      await change();
    } catch (caught) {
      const ai = (caught instanceof AcpError && caught.provider) || this.ai;
      error = readable(caught, ai);
      if (caught instanceof AcpError) {
        const kind = REFUSALS.get(caught.reason ?? "");
        refusal = kind !== "key" ? kind
          : ai === "ChatGPT" ? { place: "chatgpt", server: null }
          : ai === "Otari" ? { place: "otari", server: caught.otariOrigin ?? "" }
          : "request";
      }
    }
    if (refusal || error !== (this.#state.runErrors[id] ?? null)) {
      const runErrors = { ...this.#state.runErrors };
      const refusals = { ...this.#state.refusals };
      delete refusals[id];
      if (error === null) delete runErrors[id];
      else runErrors[id] = error;
      if (refusal) refusals[id] = refusal;
      this.#set({ runErrors, refusals });
    }
    await this.#refresh(false);
    return error === null;
  }

  /** Clears a run error for an item that's about to run again, or stop. */
  #clearRunError(id: string): Partial<ListState> {
    if (!(id in this.#state.runErrors)) return {};
    const runErrors = { ...this.#state.runErrors };
    delete runErrors[id];
    const refusals = { ...this.#state.refusals };
    delete refusals[id];
    return { runErrors, refusals };
  }

  #inTurn<T>(id: string, work: () => Promise<T>): Promise<T> {
    const line = this.#state.together ? id : "";
    const next = (this.#lines.get(line) ?? Promise.resolve()).then(work);
    const rest = next.catch(() => {}).then(() => this.#goOn(line)).then(() => {
      if (this.#lines.get(line) === rest) this.#lines.delete(line);
    });
    this.#lines.set(line, rest);
    return next;
  }

  /** Sends what closed the question of the turn that just ended, and what
   * closes the next one, before anything else in the line. */
  async #goOn(line: string): Promise<void> {
    for (;;) {
      const found = [...this.#next].find(([id, entry]) => entry.closes && (!line || id === line));
      if (!found) return;
      await this.#sendWaiting(...found).catch(() => {});
    }
  }

  /** The conversations the browser asks about now. Their items wait for the
   * person, like one the agent asks about. */
  asks(sessionIds: string[]): void {
    const { items } = this.#state;
    const before = this.#asks;
    this.#asks = new Map(sessionIds.map(sessionId => [sessionId, before.has(sessionId) ? before.get(sessionId) : items?.find(item => item.sessionId === sessionId)?.status]));
    const asking = { ...this.#state.asking };
    for (const id of this.#state.running) {
      const sessionId = this.#item(id)?.sessionId;
      const text = this.#words.get(id);
      if (!sessionId || text === undefined || before.has(sessionId) || !this.#asks.has(sessionId)) continue;
      asking[id] = { text, turns: this.#stores.get(sessionId)?.getSnapshot().turns.length ?? 0 };
    }
    this.#set({ asking });
    if (!items) return;
    const over = (item: Item) => !!item.sessionId && before.has(item.sessionId) && !this.#asks.has(item.sessionId);
    this.#set({ items: this.#asked(items.map(item => (over(item) ? { ...item, status: before.get(item.sessionId!) } : item))) });
  }

  #asked(items: Item[]): Item[] {
    return items.map(item => {
      if (!item.sessionId || !this.#asks.has(item.sessionId) || item.status === "waiting") return item;
      this.#asks.set(item.sessionId, item.status); // its latest, for when the question is over
      return { ...item, status: "waiting" };
    });
  }

  refresh(): Promise<void> {
    return this.#refresh(false);
  }

  /** `keepError` when a change has just failed: its message says more than
   * this read failing too. */
  #refresh(keepError: boolean): Promise<void> {
    return (this.#reading = this.#read(keepError));
  }

  async #read(keepError: boolean): Promise<void> {
    const turn = ++this.#refreshes;
    try {
      const items = await this.#client.listItems();
      if (turn !== this.#refreshes) return; // a later one has newer answers
      const has = (id: string | null) => items.some(item => item.identifier === id);
      // One that's back on the list isn't found any more.
      const found = this.#state.found.filter(item => !has(item.identifier));
      const visiting = has(this.#state.visiting?.identifier ?? null) ? null : this.#state.visiting;
      const open = has(this.#state.open) || visiting ? this.#state.open : null;
      const suggestions = this.#state.suggestions.filter(({ identifier }) => !this.#accepted.has(identifier));
      this.#set({ items: this.#asked(items), found, visiting, open, suggestions });
    } catch (error) {
      if (turn === this.#refreshes && !keepError) this.#set({ error: readable(error) });
    }
  }

  /** Finds completed tasks by what's in the box. */
  async find(query: string): Promise<void> {
    this.#query = query.trim();
    const turn = ++this.#finds;
    if (!this.#query) {
      if (this.#state.foundFor) this.#set({ found: [], foundFor: "" });
      return;
    }
    // The box is for starting tasks first, so a search that fails is quiet.
    const answer = await this.#client.findItems(this.#query).catch(() => []);
    if (turn !== this.#finds) return;
    // One can have gone back on the list meanwhile.
    const found = answer.filter(item => item.state === "archived" && !this.#state.items?.some(other => other.identifier === item.identifier));
    this.#set({ found, foundFor: this.#query });
  }

  /** First read of the list. Items ticked off just before the last close
   * never got to leave it, so they do now. */
  async start(): Promise<void> {
    // Before anything can be added: the agent offers its first-day
    // suggestions only while the list has never been used.
    void this.#refreshSuggestions();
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
      throw new Error(TOO_LONG);
    }
    return clean;
  }

  /** Whether a new item is on the list, once the last read of it is in: what
   * another task does can start one that overtakes the item's own. */
  async #listed(id: string): Promise<boolean> {
    for (let read; !this.#item(id) && read !== this.#reading; ) {
      read = this.#reading;
      await read;
    }
    return !!this.#item(id);
  }

  /** Adds an item and has Skink start on it, and goes to its conversation
   * unless `stay`. True once it's on the list. */
  /** `page`: the text is only a page's address, so there's nothing for Skink
   * to do yet. It opens the page for the new item, before the item shows. */
  ask(text: string, stay = false, page?: (id: string) => void): Promise<Sent> {
    return this.#atOnce(() => this.#ask(text, stay, page));
  }

  async #ask(text: string, stay: boolean, page?: (id: string) => void): Promise<Sent> {
    let id = "";
    const added = await this.#try(async () => {
      const clean = this.#clean(text);
      if (!clean) return;
      id = (await this.#client.addItem({ text: clean, typed: true })).identifier;
    });
    if (added && (await this.#listed(id))) {
      page?.(id);
      if (!stay) void this.show(id);
      if (!page) void this.run(id);
    }
    return added || null;
  }

  /** Not being able to read these shows none: nothing in them is the
   * person's own. */
  async #refreshSuggestions(): Promise<void> {
    const turn = ++this.#suggestionReads;
    const suggestions = await this.#client.listSuggestions().catch(() => []);
    if (turn === this.#suggestionReads) this.#set({ suggestions });
  }

  /** Takes a suggestion off the screen at once, and lets the agent's answer
   * bring it back if the change fails. */
  async #settleSuggestion(id: string, change: () => Promise<unknown>): Promise<boolean> {
    const suggestions = this.#state.suggestions.filter(other => other.identifier !== id);
    if (suggestions.length === this.#state.suggestions.length) return false;
    this.#suggestionReads++; // an answer already on its way still has it
    this.#set({ suggestions });
    const settled = await this.#try(change);
    void this.#refreshSuggestions();
    return settled;
  }

  /** Puts a suggestion on the list and starts it, as `ask` does. */
  accept(id: string): Promise<Sent> {
    return this.#atOnce(() => this.#accept(id));
  }

  async #accept(id: string): Promise<Sent> {
    if (this.#accepting.has(id) || !this.#state.suggestions.some(other => other.identifier === id)) return false;
    this.#accepting.add(id);
    let item = "";
    const added = await this.#try(async () => {
      item = (await this.#client.acceptSuggestion(id)).identifier;
      this.#suggestionReads++; // an answer already on its way still has it
      this.#accepted.add(id);
    });
    this.#accepting.delete(id);
    void this.#refreshSuggestions();
    if (added && (await this.#listed(item))) {
      void this.show(item);
      void this.run(item);
    }
    return added;
  }

  dismiss(id: string): Promise<boolean> {
    return this.#settleSuggestion(id, () => this.#client.dismissSuggestion(id));
  }

  edit(id: string, text: string): Promise<boolean> {
    return this.#try(async () => {
      const clean = this.#clean(text);
      const before = this.#item(id)?.text;
      if (!clean || clean === before) return;
      await this.#update(id, { text: clean });
    });
  }

  async tick(id: string, done: boolean): Promise<boolean> {
    if (done) this.stop(id);
    else this.#reopening.add(id);
    try {
      // A second failed close must reveal the warning again, even if the
      // person put the conversation away after the first failure.
      if (this.#state.error === NO_SPACE) this.#set({ error: null });
      return await this.#try(() => this.#update(id, { state: done ? "done" : "open" }));
    } finally {
      this.#reopening.delete(id);
    }
  }

  /** Ticks off an item from its conversation, and goes back to the list. One
   * that's completed already is only closed. */
  async finish(id: string): Promise<void> {
    if (this.#item(id)?.state === "archived") return this.show(null);
    if ((await this.tick(id, true)) && this.#state.open === id) await this.show(null);
  }

  /** Takes a ticked-off item off the list, unless it was unticked since. */
  async archive(id: string): Promise<void> {
    if (this.#state.running.includes(id) || this.#tickets.has(id) || this.#state.modelWaiting.includes(id)) return;
    if (this.#item(id)?.state !== "done" || this.#reopening.has(id)) return;
    await this.#try(() => this.#update(id, { state: "archived" }));
    if (this.#query) await this.find(this.#query);
  }

  remove(id: string): Promise<boolean> {
    if (this.#state.removing.includes(id)) return Promise.resolve(false);
    this.stop(id);
    this.#set({ removing: [...this.#state.removing, id] });
    return this.#inTurn(id, async () => {
      const session = this.#item(id)?.sessionId;
      const removed = await this.#try(async () => {
        await this.#client.removeItem(id);
        this.#finds++; // an answer on its way can still have it
        const { visiting, found } = this.#state;
        this.#set({ found: found.filter(item => item.identifier !== id), visiting: visiting?.identifier === id ? null : visiting });
      }, "remove");
      if (removed) this.#kept.delete(id);
      if (removed && session) {
        this.#stores.get(session)?.dispose();
        this.#stores.delete(session);
        this.#bound.delete(session);
      }
      this.#set({ removing: this.#state.removing.filter(other => other !== id) });
      // That answer was let go, so ask again.
      if (removed && this.#state.foundFor !== this.#query) void this.find(this.#query);
      return removed;
    });
  }

  /** Stops an item that's running, waiting for its turn, or waiting for the
   * model, or takes it out of whichever of those it's in. */
  stop(id: string): void {
    this.takeBack(id);
    // Stopping work doesn't change an unsent draft. In particular, a failed
    // completion leaves the task open and mustn't restore the old retry.
    const cleared = this.#state.runErrors[id] === TOO_LONG ? {} : this.#clearRunError(id);
    const waitingIndex = this.#modelWaitingEntries.findIndex(entry => entry.id === id);
    if (waitingIndex !== -1) {
      const [entry] = this.#modelWaitingEntries.splice(waitingIndex, 1);
      this.#set({ ...cleared, modelWaiting: this.#state.modelWaiting.filter(other => other !== id) });
      this.#kept.delete(id);
      entry!.resolve(null);
      return;
    }
    const ticket = this.#tickets.get(id);
    if (ticket) {
      this.#kept.delete(id);
      this.#tickets.delete(id);
      ticket.giveUp();
      this.#set({ ...cleared, queued: this.#state.queued.filter(other => other !== id) });
    } else if ("runErrors" in cleared) this.#set(cleared);
    this.#cancelTurn(id);
  }

  #cancelTurn(id: string): void {
    if (!this.#state.running.includes(id) || this.#stopped.has(id)) return;
    const session = this.#activeSession.get(id) ?? this.#item(id)?.sessionId;
    this.#stopped.add(id);
    if (session) this.#client.cancel(session);
  }

  /** Has Skink work on an item: with its own text, or with a follow-up in
   * its conversation. A ticked-off item goes back to open, since it isn't
   * done after all. One that's running, waiting its turn or waiting for the
   * model already is left alone. While the model is still loading, this
   * holds the item here instead — `show`/`edit`/`tick`/`remove` on any item
   * keep working, since none of them goes through `#inTurn` to get here. */
  run(id: string, followUp?: FollowUp, choice = this.#choice, closeVersion?: number): Promise<Sent> {
    if (this.#going(id)) return Promise.resolve(null);
    const item = this.#item(id);
    if (item?.state === "archived") this.#kept.set(id, item);
    if (!this.#modelReady || choice === NEXT_AI) return new Promise(resolve => this.#wait({ id, followUp, choice, resolve, closeVersion }));
    return this.#enqueue(id, followUp, choice, closeVersion);
  }

  #wait(entry: ModelWaitingEntry): void {
    if (this.#disposed) return entry.resolve(null);
    const { id } = entry;
    this.#modelWaitingEntries.push(entry);
    const next = this.#next.get(id);
    if (next) next.held = true;
    this.#set({ ...this.#clearRunError(id), queued: this.#state.queued.filter(other => other !== id), modelWaiting: [...this.#state.modelWaiting, id], next: this.#line() });
    void this.#findModel();
  }

  /** Under way, or waiting to be. */
  #going(id: string): boolean {
    const { running, queued, modelWaiting } = this.#state;
    return running.includes(id) || queued.includes(id) || modelWaiting.includes(id) || this.#next.has(id);
  }

  /** Gives the page back to Skink, which goes on with what it left: see
   * `TurnView.handBack`. */
  handBack(id: string): Promise<Sent> {
    return this.run(id, HAND_BACK);
  }

  closedPage(id: string): void {
    const retry = this.#unanswered.get(id) === HAND_BACK;
    const withdrawn = (words?: FollowUp) => words === HAND_BACK || (retry && words === AGAIN);
    // What they wrote to follow it isn't about the page: it keeps its place.
    const next = this.#next.get(id);
    this.#next.delete(id);
    const at = this.#modelWaitingEntries.findIndex(entry => entry.id === id && withdrawn(entry.followUp));
    if (at !== -1 && next) {
      const { resolve } = this.#modelWaitingEntries[at]!;
      this.#modelWaitingEntries[at] = { id, followUp: next.text, choice: next.choice, resolve: sent => this.#giveBack(id, next.text, sent) };
      resolve(null);
      this.#set({ next: this.#line() });
      // Those written for another AI follow these, as in #sendWaiting.
      const [then, ...later] = next.later;
      if (then) this.#follow(id, { ...then, closes: false, later });
      void this.#findModel(); // they may be for the next AI, which the hand-back wasn't
    } else {
      if (at !== -1 || withdrawn(this.#tickets.get(id)?.text)) this.stop(id);
      if (next) this.#next.set(id, next);
      this.#set({ next: this.#line() });
    }
    if (retry) this.#unanswered.delete(id);
    this.#activeHandBacks.delete(id);
    this.conversation(id)?.forgetHandBack();
  }

  /** Carries on with an answer that was cut short. */
  goOn(id: string): Promise<Sent> {
    return this.run(id, GO_ON);
  }

  /** Runs what didn't work once more: the last thing sent, or the item's own
   * text if that's all there was. */
  async again(id: string): Promise<Sent> {
    if (this.#going(id)) return null;
    const session = this.#item(id)?.sessionId;
    const failed = this.#unanswered.get(id);
    const turns = this.#stores.get(session ?? "")?.getSnapshot().turns ?? [];
    // Only the person's own words: sent from the box, any others would count as theirs.
    const last = turns.length > 1 ? turns.at(-1)! : undefined;
    const words = failed ?? (last?.typed ? last.question : "");
    // Out of the box as it's pressed: it may have to wait for its turn.
    const boxed = typeof words === "string" ? words : "";
    if (boxed) this.retaken?.(id, boxed);
    const sent = await this.run(id, session ? AGAIN : undefined);
    if (boxed && !sent) this.returned?.(id, boxed, true);
    return sent;
  }

  /** Has Skink say something about the page that's open, and only read it. */
  look(id: string): Promise<Sent> {
    return this.run(id, LOOK);
  }

  /** The AI for new messages was signed out of. They go to this computer's, the
   * choice 0, or wait for one if it has none. What was sent already doesn't move. */
  left(missing: boolean): void {
    this.#choice = 0;
    this.setModelState(missing ? "failed" : "ready", missing ? "model_missing" : undefined);
  }

  /** Another model was chosen. What was sent with none to use was waiting for
   * this one. */
  chose(choice: number, place?: Place): void {
    this.#choice = choice;
    for (const entry of this.#inLine()) if (entry.choice === NEXT_AI) entry.choice = choice;
    // What the last one said no to is worth another try. With several tasks,
    // one that ended with its sign-in goes on saying so until that AI is chosen
    // again, or it's sent again: Try again would send its words to this one.
    const stays = (refusal: Refusal) => this.#state.together && (refusal === "changed" || (typeof refusal === "object" && refusal.place !== place));
    const refused = Object.keys(this.#state.refusals).filter(id => !stays(this.#state.refusals[id]!));
    if (refused.length) {
      const runErrors = { ...this.#state.runErrors };
      const refusals = { ...this.#state.refusals };
      for (const id of refused) delete runErrors[id], delete refusals[id];
      this.#set({ runErrors, refusals });
    }
    if (!this.#modelMissing) return;
    for (const entry of this.#modelWaitingEntries) {
      entry.choice = choice;
      const next = this.#next.get(entry.id);
      if (next) for (const words of [next, ...next.later]) words.choice = choice;
    }
  }

  #enqueue(id: string, followUp: FollowUp | undefined, choice: number, closeVersion?: number): Promise<Sent> {
    return new Promise<Sent>((resolve, reject) => {
      // Settles at Stop, not when its turn would have come.
      const ticket: { giveUp(): void; text: FollowUp | undefined; choice: number } = { giveUp: () => resolve(null), text: followUp, choice };
      this.#tickets.set(id, ticket);
      this.#set({ ...this.#clearRunError(id), queued: [...this.#state.queued, id] });
      this.#inTurn(id, async () => {
        if (this.#tickets.get(id) !== ticket) return; // stopped while waiting
        this.#tickets.delete(id);
        // It waits for the other AI outside this line.
        if (ticket.choice === NEXT_AI) this.#wait({ id, followUp, choice: NEXT_AI, resolve, closeVersion });
        else resolve(await this.#work(id, followUp, ticket.choice, { closeVersion }));
      }).catch(reject);
    });
  }

  /** Puts words for an item that Skink is busy with in the line, or for one
   * that waits for the model, to follow it. More of them join the ones already
   * waiting, and are answered together, unless another AI was chosen in between
   * (with several tasks). `closes`: they were written instead of answering its
   * question. */
  sendNext(id: string, text: string, { choice = this.#choice, closes = false } = {}): void {
    const waiting = this.#next.get(id);
    if (waiting) {
      const last = waiting.later.at(-1) ?? waiting;
      if (this.#state.together && last.choice !== choice) waiting.later.push({ text, choice });
      else last.text = `${last.text}\n\n${text}`;
      waiting.closes ||= closes;
      this.#set({ next: this.#line() });
      return;
    }
    this.#follow(id, { text, closes, choice, later: [] });
  }

  #follow(id: string, words: Pick<Waiting, "text" | "closes" | "choice" | "later">): void {
    const held = this.#state.modelWaiting.includes(id);
    this.#next.set(id, { ...words, before: [], held });
    if (held) this.#set({ next: this.#line() });
    else this.#lineUp(id);
  }

  #lineUp(id: string): void {
    const entry = this.#next.get(id)!;
    entry.held = false;
    const before = [...this.#tickets, ...[...this.#next].filter(([, other]) => other !== entry && !other.held)];
    entry.before = before.filter(([other]) => !this.#state.together || other === id).map(([, waiting]) => waiting);
    this.#set({ next: this.#line() });
    void this.#inTurn(id, () => this.#sendWaiting(id, entry));
  }

  async #sendWaiting(id: string, entry: Waiting): Promise<void> {
    if (this.#next.get(id) !== entry || entry.held) return; // taken back, sent already, or waiting again
    // What they were a reply to went wrong: they may want to say something else.
    if (this.#state.runErrors[id]) return this.takeBack(id);
    this.#next.delete(id);
    const back = (sent: Sent) => this.#giveBack(id, entry.text, sent);
    // Once these are on their way, the words for the next AI are next.
    const [then, ...later] = entry.later;
    const follow = () => then && this.#follow(id, { ...then, closes: false, later });
    if (this.#modelReady && entry.choice !== NEXT_AI) {
      const work = this.#work(id, entry.text, entry.choice, { closes: entry.closes });
      follow();
      return back(await work);
    }
    // Not awaited: it waits for the model outside this line.
    this.#set({ next: this.#line() });
    void this.run(id, entry.text, entry.choice).then(back);
    follow();
  }

  /** Gives words back that weren't answered. */
  #giveBack(id: string, text: string, sent: Sent): void {
    if (!sent) this.returned?.(id, text, sent === false);
  }

  /** Takes them out of the line, and gives them back. */
  takeBack(id: string): void {
    const entry = this.#next.get(id);
    if (!entry) return;
    this.#next.delete(id);
    const unseen = entry.answered && this.#state.open !== id && !this.#state.unseen.includes(id);
    this.#set({ next: this.#line(), unseen: unseen ? [...this.#state.unseen, id] : this.#state.unseen });
    this.returned?.(id, allWords(entry), false);
  }

  /** Replies that were sent but that the agent doesn't have yet, by item id.
   * Only this window has them, whatever they wait for. */
  unsent(): Record<string, string> {
    return wordsOf([
      ...this.#sending,
      ...[...this.#tickets].map(([id, { text }]): [string, FollowUp | undefined] => [id, text]),
      ...this.#modelWaitingEntries.map(({ id, followUp }): [string, FollowUp | undefined] => [id, followUp]),
      ...[...this.#next].map(([id, next]): [string, FollowUp | undefined] => [id, allWords(next)]),
    ]);
  }

  #sent(id: string): void {
    this.#sending.delete(id);
    this.#set({});
  }

  #line(): ListState["next"] {
    const still = new Set<object>([...this.#tickets.values(), ...this.#next.values()]);
    return Object.fromEntries([...this.#next].map(([id, { closes, before, held, ...words }]) => [id, { text: allWords(words), first: closes || (!held && !before.some(other => still.has(other))) }]));
  }

  /** One turn, once it's an item's place in the line. `closes`: it's a reply
   * to a question the item asked, so it goes ahead of the agent's own line. */
  async #work(id: string, followUp: FollowUp | undefined, choice: number, { closeVersion, closes = false }: { closeVersion?: number; closes?: boolean } = {}): Promise<Sent> {
    const retry = followUp === AGAIN; // before resolving the unanswered words
    let unopened = ""; // the words, if `again` couldn't know them yet
    if (followUp === AGAIN && this.#unanswered.has(id)) followUp = this.#unanswered.get(id);
    if (followUp === HAND_BACK) this.#activeHandBacks.add(id);
    const known = this.#stores.has(this.#item(id)?.sessionId ?? "");
    if (typeof followUp === "string") this.#sending.set(id, followUp);
    this.#set({ queued: this.#state.queued.filter(other => other !== id), next: this.#line(), running: [...this.#state.running, id], unseen: this.#state.unseen.filter(other => other !== id) });
    this.#stopped.delete(id);
    let prompted = false;
    const ran = await this.#tryRun(id, async () => {
      const item = this.#item(id);
      const handBack = followUp === HAND_BACK;
      const look = followUp === LOOK;
      // The agent keeps whether the person typed the task's own words, over a
      // restart too. Any it says nothing about count as not typed.
      const goOn = followUp === GO_ON;
      let typed = typeof followUp === "string" || (!goOn && !handBack && !look && !!item?.text && item.typed === true);
      // The words are for the model: the conversation doesn't show them.
      let text = goOn ? "Go on" : handBack ? "Handed back the page" : look ? "Looked at the page" : typeof followUp === "string" ? this.#clean(followUp) : (item?.text ?? item?.url);
      if (!item || !text) return;
      if (item.state !== "open") {
        await this.#update(id, { state: "open" });
        await this.refresh(); // on the list while Skink works, not once it's done
      }
      const sessionId = item.sessionId ?? (await this.#newSession(id));
      if (!this.#bound.has(sessionId)) await this.#load(sessionId);
      if (this.#stopped.has(id) || (handBack && !this.#activeHandBacks.has(id))) return;
      if (followUp === AGAIN) {
        // After a restart the conversation says what was sent last. The first
        // is the task's own text, which may have been edited since.
        // One with no words was a press, to look or hand back.
        const turns = this.#stores.get(sessionId)?.getSnapshot().turns ?? [];
        if (turns.length > 1) {
          const last = turns.at(-1)!;
          text = last.question || "Go on";
          typed = text !== "Go on" && last.typed === true;
        }
        if (turns.length > 1 && !known && typed) this.retaken?.(id, (unopened = text));
      }
      this.#activeSession.set(id, sessionId);
      prompted = !this.#client.closed;
      const shown = () => this.#stores.get(sessionId)?.getSnapshot().turns.length ?? 0;
      const before = shown();
      if (!handBack && !look) this.#words.set(id, text);
      try {
        const { _meta } = (await this.#client.prompt({ sessionId, prompt: [{ type: "text", text }], typed, choice, ...(closeVersion !== undefined ? { closeVersion } : {}), ...(retry && !handBack && !look ? { retry } : {}), ...(handBack ? { handBack } : {}), ...(look ? { look } : {}), ...(closes && this.#state.together ? { reply: true } : {}) })) ?? {};
        if (_meta?.skink?.notSent) prompted = false;
      } catch (error) {
        // The browser kept it from the agent, so no conversation has it.
        // The same when Skink's AI stopped while the browser still asked.
        const asking = this.#state.asking[id];
        // Or if the agent went, or has more to go back in the box, before the
        // conversation showed them.
        const kept = asking !== undefined ? shown() <= asking.turns
          : typeof followUp === "string" && (this.#client.closed || (!retry && this.#next.has(id))) && shown() <= before;
        if (kept || (error as { reason?: string }).reason === "not_sent") prompted = false;
        throw error;
      }
    });
    // Words that never reached the agent go back in the box instead.
    if (prompted || followUp === undefined || typeof followUp === "symbol") {
      if (followUp !== undefined && (!ran || this.#stopped.has(id)) &&
          (followUp !== HAND_BACK || this.#activeHandBacks.has(id))) this.#unanswered.set(id, followUp);
      else this.#unanswered.delete(id);
    }
    this.#activeHandBacks.delete(id);
    this.#kept.delete(id);
    this.#sending.delete(id);
    const answered = ran && !this.#stopped.has(id) && this.#state.open !== id && !!this.#item(id);
    // With more to answer it isn't ready yet.
    const more = this.#next.get(id);
    if (more) more.answered = answered;
    const unseen = answered && !more;
    this.#stopped.delete(id);
    this.#activeSession.delete(id);
    this.#words.delete(id);
    const { [id]: _, ...asking } = this.#state.asking;
    this.#set({ running: this.#state.running.filter(other => other !== id), asking, unseen: unseen ? [...this.#state.unseen, id] : this.#state.unseen });
    const sent = prompted ? ran : null;
    // What was to follow goes back first: each goes before what's in the box.
    if (!sent && this.#state.together && this.#state.runErrors[id]) this.takeBack(id);
    if (unopened && !sent) this.returned?.(id, unopened, true);
    return sent;
  }

  async #newSession(id: string): Promise<string> {
    const { sessionId } = await this.#client.newSession({ cwd: this.#cwd, mcpServers: [] });
    this.#bind(sessionId);
    // Follow it before anything is sent, so nothing it says is missed.
    this.#stores.set(sessionId, createTaskStore(sessionId, this.#client));
    await this.#update(id, { sessionId });
    await this.refresh();
    return sessionId;
  }

  #bind(sessionId: string): void {
    if (!this.#state.together) this.#bound.clear();
    this.#bound.add(sessionId);
  }

  async #load(sessionId: string): Promise<void> {
    let store = this.#stores.get(sessionId);
    if (!store) this.#stores.set(sessionId, (store = createTaskStore(sessionId, this.#client)));
    if (this.#state.together) this.#bound.delete(sessionId);
    else this.#bound.clear();
    try {
      await store.load({ cwd: this.#cwd, mcpServers: [] });
    } catch (error) {
      // Forget it, so reopening the item tries again.
      store.dispose();
      this.#stores.delete(sessionId);
      throw error;
    }
    this.#bind(sessionId);
  }

  /** Shows an item's conversation, or the list again with null. `was` is the
   * item as another agent's list had it open: a completed one isn't on this
   * list, so it couldn't be found here. */
  async show(id: string | null, was?: Item): Promise<void> {
    const item = id === null ? undefined : (this.#item(id) ?? (was?.state === "archived" ? was : undefined));
    const visiting = item?.state === "archived" ? item : null;
    this.#set({ open: id, visiting, error: null, unseen: this.#state.unseen.filter(other => other !== id) });
    const session = id !== null && this.#item(id)?.sessionId;
    if (!session || this.#stores.has(session)) return;
    // A second open can already be queued when a failed load finishes.
    const request = Symbol();
    this.#opening.set(session, request);
    this.#set({});
    try {
      await this.#inTurn(id, async () => {
        if (this.#state.open === id && !this.#stores.has(session)) await this.#try(() => this.#load(session));
      });
    } finally {
      if (this.#opening.get(session) === request) {
        this.#opening.delete(session);
        this.#set({});
      }
    }
  }
}
