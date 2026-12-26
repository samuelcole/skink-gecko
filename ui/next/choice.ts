/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Asking where Skink's AI should run, with no DOM dependency
// (choice.test.ts). A download outlives the question, so this keeps its
// state, not the component that shows it.

import type { Unsubscribe } from "../src/agent/connection.ts";
import { HOSTED_OTARI_ADDRESS, HOSTED_OTARI_EU_ADDRESS, otariRequestApi } from "../src/skink/otari/otariAddress.ts";

export type Place = "local" | "otari" | "chatgpt";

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
  choose(place: Place, onProgress: (text: string) => void, address: string | undefined, number: number): Promise<boolean | "cancelled">;
  cancel(place: Place): void;
  /** There's a model to use from here on: the choice with this number. */
  ready?(number: number): void;
  /** There won't be another model after all. */
  stayed?(): void;
}

export interface ChoiceState {
  /** Whether the question is showing. */
  asking: boolean;
  working: Place | null;
  progress: string | null;
  error: string | null;
}

/** Only a request to sign in again starts at a particular destination. */
export function otariStep(server?: string | null): { kind: "hosted" | "custom"; address: string } {
  const address = server ? new URL(otariRequestApi(server + "/api/v1")).origin : HOSTED_OTARI_ADDRESS;
  const hosted = address === HOSTED_OTARI_ADDRESS || address === HOSTED_OTARI_EU_ADDRESS;
  return { kind: hosted ? "hosted" : "custom", address };
}

/** Offer the last custom server only after the person asks for one. */
export function customAddress(known: string[]): string {
  return [...known].reverse().find(server => otariStep(server).kind === "custom") ?? "";
}

export class ModelChoice {
  #host: ChoiceHost;
  #state: ChoiceState = { asking: false, working: null, progress: null, error: null };
  #listeners = new Set<() => void>();
  // Everything started before there's a model waits for the same answer.
  #answer: PromiseWithResolvers<boolean> | null = null;
  #forTasks = false;
  #at: SignIn | null = null;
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

  /** Asks because the person wants to change it, not because a task needs
   * it. A download that failed says why here. */
  change(at: SignIn | null = null): void {
    if (this.#state.working) return;
    this.#at = at;
    this.#set({ asking: true });
  }

  /** Leaving a failed setup step shouldn't carry its warning to another one. */
  clearError(): void {
    if (this.#state.error) this.#set({ error: null });
  }

  /** `address` is Otari's server. */
  async choose(place: Place, address?: string): Promise<void> {
    if (this.#state.working) return;
    const attempt = ++this.#attempt;
    this.#at = null;
    this.#forTasks = this.#answer !== null;
    // A download takes a while and shows in the list, and Otari's sign-in is
    // a page in this window, so for those the question goes. ChatGPT's goes when
    // there's word that its page is in this window too.
    this.#set({ asking: place === "chatgpt", working: place, progress: null, error: null });
    let result: boolean | "cancelled" = false;
    let error: string | null = null;
    try {
      result = await this.#host.choose(place, progress => {
        if (attempt === this.#attempt && this.#state.working) this.#set({ progress, asking: false });
      }, address, attempt);
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
    }
    if (attempt !== this.#attempt) return;
    // A failed sign-in asks again. Closing its last page counts as Cancel.
    const ready = result === true;
    this.#set({ asking: result === false && place !== "local", working: null, progress: null, error });
    if (ready) this.#host.ready?.(attempt);
    if (!this.#state.asking) this.#settle(ready);
  }

  /** Closes the question and stops whatever it started. */
  cancel(): void {
    const { working } = this.#state;
    this.#attempt++;
    this.#at = null;
    this.#set({ asking: false, working: null, progress: null, error: null });
    if (working) this.#host.cancel(working);
    this.#settle(false);
  }
}
