/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What the settings page knows and says, with no DOM dependency
// (settings.test.ts). It keeps nothing: each opening reads it all again.

import type { Unsubscribe } from "../src/agent/connection.ts";
import type { Phones, SignedInAccount, SignOutResult } from "../src/wire/client.ts";

export type { Phones, SignedInAccount, SignOutResult };

export interface SettingsHost {
  accounts(): Promise<SignedInAccount[]>;
  signOut(account: SignedInAccount): Promise<SignOutResult>;
  isDefaultBrowser(): Promise<boolean>;
  makeDefaultBrowser(): Promise<void>;
  phones(): Promise<Phones | null>;
  addPhone(): Promise<Phones | null>;
  cancelPhone(): Promise<Phones | null>;
  removePhone(id: string): Promise<Phones | null>;
  /** The AI in use has been signed out of. */
  lost(): void;
  /** Ask where Skink's AI should run. */
  ask(): void;
}

export interface SettingsState {
  open: boolean;
  /** null until it's known. */
  accounts: SignedInAccount[] | null;
  /** The last reading of them failed. */
  unread: boolean;
  /** The account being signed out of. */
  leaving: string | null;
  /** What signing out left to know, by provider. */
  notes: Partial<Record<SignedInAccount["provider"], string>>;
  isDefault: boolean | null;
  /** null when phones can't be used, and until it's known. */
  phones: Phones | null;
  phoneNote: string;
}

/** Under a phone's name. */
export function phoneLine({ since, here }: Phones["phones"][number], now = new Date()): string {
  const added = new Date(since);
  const day = added.toDateString() === now.toDateString() ? "today"
    : added.toLocaleDateString("en-US", { day: "numeric", month: "long", ...(added.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
  return `Added ${day}.${here ? " Connected now." : ""}`;
}

/** What to say after signing out, or "" when there's nothing left to do. */
export function signOutNote(provider: SignedInAccount["provider"], outcome: SignOutResult["outcome"]): string {
  switch (outcome) {
    case "revoked":
    case "gone":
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
  #state: SettingsState = { open: false, accounts: null, unread: false, leaving: null, notes: {}, isDefault: null, phones: null, phoneNote: "" };
  #listeners = new Set<() => void>();
  // Changes with each reading, so an older one can't answer over a newer.
  #reading = 0;
  // Where Skink's AI should run has to be asked, once the page is closed.
  #asks = false;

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
    if (!this.#state.open) this.#set({ open: true });
    void this.refresh();
  }

  /** The notes go now, not when it opens: one that comes after is still to be
   * read the next time. */
  close(): void {
    if (this.#state.phones?.code) this.#phones(this.#host.cancelPhone());
    this.#set({ open: false, notes: {}, phoneNote: "" });
    this.#askNow();
  }

  #askNow(): void {
    if (!this.#asks) return;
    this.#asks = false;
    this.#host.ask();
  }

  /** Also when the window gets the keyboard back: the system asks its own
   * question about the default browser, and says nothing when it's answered. */
  async refresh(): Promise<void> {
    const reading = ++this.#reading;
    this.#phones(this.#host.phones());
    let unread = false;
    const [accounts, isDefault] = await Promise.all([
      this.#host.accounts().catch(() => {
        unread = true;
        return this.#state.accounts;
      }),
      this.#host.isDefaultBrowser().catch(() => null),
    ]);
    if (reading === this.#reading) this.#set({ accounts, unread, isDefault });
  }

  // The last thing asked is what counts.
  #asked: Promise<Phones | null> | null = null;
  #phones(asked: Promise<Phones | null>, failed = ""): Promise<void> {
    this.#asked = asked;
    return asked.then(
      phones => {
        if (this.#asked === asked) this.#set({ phones, phoneNote: "" });
      },
      () => {
        if (this.#asked === asked && failed) this.#set({ phoneNote: failed });
      },
    );
  }

  phonesChanged(): void {
    if (this.#state.open) void this.#phones(this.#host.phones());
  }

  addPhone(): Promise<void> {
    const added = this.#host.addPhone().then(phones => (this.#state.open ? phones : this.#host.cancelPhone()));
    return this.#phones(added, "Skink couldn’t get ready for a phone. Try again later.");
  }

  cancelPhone(): Promise<void> {
    return this.#phones(this.#host.cancelPhone());
  }

  removePhone(id: string): Promise<void> {
    return this.#phones(this.#host.removePhone(id), "Skink couldn’t save that. The phone is shut out now, but could connect again after you restart Skink.");
  }

  async signOut(account: SignedInAccount): Promise<void> {
    if (this.#state.leaving !== null) return;
    const { provider } = account;
    this.#set({ leaving: account.id, notes: { ...this.#state.notes, [provider]: undefined } });
    // Nothing came back, so nothing is known about the provider.
    const result = await this.#host.signOut(account).catch(() => null);
    await this.refresh();
    const note = result ? signOutNote(provider, result.outcome) : "Skink couldn’t sign you out. Try again later.";
    this.#set({ leaving: null, notes: { ...this.#state.notes, [provider]: note || undefined } });
    if (!result?.lost) return;
    this.#host.lost();
    this.#asks = true;
    // What's left to know is read before the question covers it, or the next
    // time if the page is closed already.
    if (!this.#state.open) this.#askNow();
    else if (!note) this.close();
  }

  async makeDefault(): Promise<void> {
    await this.#host.makeDefaultBrowser().catch(() => {});
    await this.refresh();
  }
}
