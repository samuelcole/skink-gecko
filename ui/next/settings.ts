/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What the settings page knows and says, with no DOM dependency
// (settings.test.ts). It keeps nothing: each opening reads it all again.

import type { Unsubscribe } from "../src/agent/connection.ts";
import type { SignedInAccount, SignOutResult } from "../src/wire/client.ts";

export type { SignedInAccount, SignOutResult };

export interface SettingsHost {
  accounts(): Promise<SignedInAccount[]>;
  signOut(account: SignedInAccount): Promise<SignOutResult>;
  isDefaultBrowser(): Promise<boolean>;
  makeDefaultBrowser(): Promise<void>;
  /** The AI in use has been signed out of. */
  lost(): void;
}

export interface SettingsState {
  open: boolean;
  /** null until it's known. */
  accounts: SignedInAccount[] | null;
  /** The account being signed out of. */
  leaving: string | null;
  /** What signing out left to know, by provider. */
  notes: Partial<Record<SignedInAccount["provider"], string>>;
  isDefault: boolean | null;
}

/** What to say after signing out, or "" when there's nothing left to do. */
export function signOutNote(provider: SignedInAccount["provider"], outcome: SignOutResult["outcome"]): string {
  switch (outcome) {
    case "revoked":
      return "";
    case "locked":
      return "You’re still signed in. Your saved sign-ins are locked: enter your primary password, then try again.";
    case "unrevoked":
      return provider === "Otari"
        ? "Signed out here, but its key still works. Turn it off on Otari’s own site."
        : "Signed out here, but OpenAI didn’t confirm it.";
    case "failed":
      return `You’re still signed in: ${provider} didn’t answer. Try again later.`;
  }
}

export function accountLine({ provider, name, inUse, search }: SignedInAccount): string {
  return [
    provider === "Otari" ? `Signed in at ${name}.` : `Signed in${name === "ChatGPT" ? "" : ` as ${name}`}.`,
    search && "Skink also searches the web with it.",
    inUse && "If you sign out, Skink asks where its AI should run.",
  ].filter(Boolean).join(" ");
}

export class Settings {
  #host: SettingsHost;
  #state: SettingsState = { open: false, accounts: null, leaving: null, notes: {}, isDefault: null };
  #listeners = new Set<() => void>();
  // Changes with each reading, so an older one can't answer over a newer.
  #reading = 0;

  constructor(host: SettingsHost) {
    this.#host = host;
  }

  subscribe = (listener: () => void): Unsubscribe => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  getSnapshot = (): SettingsState => this.#state;

  #set(change: Partial<SettingsState>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of [...this.#listeners]) listener();
  }

  open(): void {
    if (!this.#state.open) this.#set({ open: true, notes: {} });
    void this.refresh();
  }

  close(): void {
    this.#set({ open: false });
  }

  /** Also when the window gets the keyboard back: the system asks its own
   * question about the default browser, and says nothing when it's answered. */
  async refresh(): Promise<void> {
    const reading = ++this.#reading;
    const [accounts, isDefault] = await Promise.all([
      this.#host.accounts().catch(() => this.#state.accounts),
      this.#host.isDefaultBrowser().catch(() => null),
    ]);
    if (reading === this.#reading) this.#set({ accounts, isDefault });
  }

  async signOut(account: SignedInAccount): Promise<void> {
    if (this.#state.leaving !== null) return;
    const { provider } = account;
    this.#set({ leaving: account.id, notes: { ...this.#state.notes, [provider]: undefined } });
    let result: SignOutResult = { outcome: "failed", lost: false };
    try {
      result = await this.#host.signOut(account);
    } catch {
      // Whatever went wrong, the list below says who is still signed in.
    }
    await this.refresh();
    const note = signOutNote(provider, result.outcome);
    this.#set({ leaving: null, notes: { ...this.#state.notes, [provider]: note || undefined } });
    if (!result.lost) return;
    // What's left to know has to be read before the next question covers it.
    if (!note) this.close();
    this.#host.lost();
  }

  async makeDefault(): Promise<void> {
    await this.#host.makeDefaultBrowser().catch(() => {});
    await this.refresh();
  }
}
