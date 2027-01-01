/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Asking where Skink's AI should run, with no DOM dependency
// (choice.test.ts). A download outlives the question, so this keeps its
// state, not the component that shows it.

import type { SignedInAccount } from "../src/wire/client.ts";
import type { Unsubscribe } from "../src/agent/connection.ts";
import { HOSTED_OTARI_ADDRESS, HOSTED_OTARI_EU_ADDRESS, otariRequestApi, parseOtariAddress } from "../src/skink/otari/otariAddress.ts";

export type Place = "local" | "otari" | "chatgpt";

/** The default for new tasks, not an individual conversation's model. */
export function choiceNote(place: Place, accounts: SignedInAccount[] | null, model: string): string {
  if (!accounts) return "";
  if (place === "local") return model === "On this Mac" || model === "On this device" ? "Using now" : "";
  const provider = place === "otari" ? "Otari" : "ChatGPT";
  const signedIn = accounts.filter(account => account.provider === provider);
  if (signedIn.some(account => account.inUse)) return "Using now";
  return signedIn.length ? "Signed in" : "";
}

/** Where to sign in again, and Otari's server if it's known. */
export interface SignIn {
  place: Place;
  server: string | null;
  /** It's only the person's yes that's missing, not a sign-in. */
  yes?: true;
}

export interface ChoiceHost {
  /** Signs in or downloads, then switches the agent over. False if the
   * person backed out of a question or sign-in the host showed. */
  choose(place: Place, onProgress: (text: string, percent?: number) => void, address: string | undefined, number: number, anyway?: true): Promise<boolean | "cancelled">;
  cancel(place: Place): void;
  /** What to ask before anything goes to this Otari server, if anything. */
  unsure?(address: string): Promise<string | null>;
  /** There's a model to use from here on: the choice with this number. */
  ready?(number: number, place: Place): void;
  /** There won't be another model after all. */
  stayed?(): void;
}

export interface ChoiceState {
  /** Whether the question is showing. */
  asking: boolean;
  working: Place | null;
  progress: string | null;
  /** How much of a download is here. Once the local AI it brought is in use,
   * it stays at 100; nothing is kept of one that stopped. */
  percent: number | null;
  error: string | null;
}

/** The Otari server to offer: the last one signed in to, at the address it
 * has now. The saved sign-in itself keeps the old address. */
export function offeredServer(known: string[]): string {
  const last = known.at(-1);
  if (!last) return HOSTED_OTARI_ADDRESS;
  const parsed = parseOtariAddress(last);
  if (!parsed.ok) return "";
  const api = otariRequestApi(parsed.origin + (parsed.prefix ?? "/api/v1"));
  const { origin } = new URL(api);
  return !parsed.prefix || origin === HOSTED_OTARI_ADDRESS || origin === HOSTED_OTARI_EU_ADDRESS ? origin : api;
}

export class ModelChoice {
  #host: ChoiceHost;
  #state: ChoiceState = { asking: false, working: null, progress: null, percent: null, error: null };
  #listeners = new Set<() => void>();
  // Everything started before there's a model waits for the same answer.
  #answer: PromiseWithResolvers<boolean> | null = null;
  #forTasks = false;
  #at: SignIn | null = null;
  #unmarked: string | null = null;
  // Changes with each attempt, so a cancelled one can't report back.
  #attempt = 0;

  constructor(host: ChoiceHost) {
    this.#host = host;
  }

  subscribe = (listener: () => void): Unsubscribe => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  getSnapshot = (): ChoiceState => this.#state;

  #set(change: Partial<ChoiceState>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of [...this.#listeners]) listener();
  }

  #settle(ready: boolean): void {
    if (!ready) this.#host.stayed?.();
    const answer = this.#answer;
    this.#answer = null;
    answer?.resolve(ready);
  }

  /** True once there's a model to use, false if there won't be one yet. */
  ask(): Promise<boolean> {
    this.#answer ??= Promise.withResolvers<boolean>();
    const { promise } = this.#answer;
    if (!this.#state.working && !this.#state.asking) this.#set({ asking: true, error: null });
    return promise;
  }

  /** Whether a task is waiting for the answer. */
  get wanted(): boolean {
    return this.#answer !== null;
  }

  /** Whether what's under way was started for a task, so that it should stop
   * when none is left. One the person started themselves goes on. */
  get forTasks(): boolean {
    return this.#state.working !== null && this.#forTasks;
  }

  /** Where the question opens, until something is chosen. */
  get at(): SignIn | null {
    return this.#at;
  }

  /** Otari's server, when the last try found no AI there that's marked as
   * storing nothing; `error` says so. A yes is `choose` with `anyway`. */
  get unmarked(): string | null {
    return this.#unmarked;
  }

  /** Asks because the person wants to change it, not because a task needs
   * it. A download that failed says why here. */
  change(at: SignIn | null = null): void {
    if (this.#state.working) return;
    this.#at = at;
    this.#set({ asking: true });
  }

  /** Connects to an Otari server, unless it's one to ask about first. Then
   * it returns what to ask, and nothing has gone there. */
  async connect(address: string): Promise<string | null> {
    const attempt = this.#attempt;
    const question = (await this.#host.unsure?.(address).catch(() => null)) ?? null;
    if (attempt !== this.#attempt) return null; // closed meanwhile
    if (question) this.#set({ error: null });
    else void this.choose("otari", address);
    return question;
  }

  /** `address` is Otari's server. `anyway` is a yes to one asked about. */
  async choose(place: Place, address?: string, anyway?: true): Promise<void> {
    if (this.#state.working) return;
    const attempt = ++this.#attempt;
    this.#at = null;
    this.#unmarked = null;
    this.#forTasks = this.#answer !== null;
    // A download takes a while and shows in the box, and Otari's sign-in is
    // a page in this window, so for those the question goes. ChatGPT's goes when
    // there's word that its page is in this window too.
    this.#set({ asking: place === "chatgpt", working: place, progress: null, percent: null, error: null });
    let result: boolean | "cancelled" = false;
    let error: string | null = null;
    let unmarked = false;
    try {
      result = await this.#host.choose(place, (progress, percent) => {
        if (attempt === this.#attempt && this.#state.working) this.#set({ progress, percent: percent ?? null, asking: false });
      }, address, attempt, anyway);
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
      unmarked = (caught as { unmarked?: unknown } | null)?.unmarked === true;
    }
    if (attempt !== this.#attempt) return;
    this.#unmarked = unmarked && address !== undefined ? address : null;
    // A failed sign-in asks again. Closing its last page counts as Cancel.
    const ready = result === true;
    const percent = ready && place === "local" && this.#state.percent !== null ? 100 : null;
    this.#set({ asking: result === false && place !== "local", working: null, progress: null, percent, error });
    if (ready) this.#host.ready?.(attempt, place);
    if (!this.#state.asking) this.#settle(ready);
  }

  /** Back to every place, after `unmarked`. */
  another(): void {
    this.#unmarked = null;
    this.#set({ error: null });
  }

  /** Closes the question and stops whatever it started. */
  cancel(): void {
    const { working } = this.#state;
    this.#attempt++;
    this.#at = null;
    this.#unmarked = null;
    this.#set({ asking: false, working: null, progress: null, percent: null, error: null });
    if (working) this.#host.cancel(working);
    this.#settle(false);
  }
}
