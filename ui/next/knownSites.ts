/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { KnownSite, SkinkWireClient } from "../src/wire/client.ts";

export function siteDescription(site: KnownSite) {
  return site.search ? "Skink can search this site." : "";
}

export type SitesHost = Pick<SkinkWireClient["page"], "sites" | "removeSite">;

interface State {
  open: boolean;
  available: boolean | null;
  rows: KnownSite[];
  more: boolean;
  reading: boolean;
  removing: string | null;
  error: string;
}

const closed: State = {
  open: false, available: null, rows: [], more: false, reading: false, removing: null, error: "",
};

export class KnownSites {
  #host: SitesHost;
  #state = closed;
  #listeners = new Set<() => void>();

  constructor(host: SitesHost) {
    this.#host = host;
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };

  getSnapshot = () => this.#state;

  #set(change: Partial<State>) {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }

  close() {
    this.#set(closed);
  }

  back() {
    this.#set({ ...closed, available: this.#state.available });
    return this.read();
  }

  open() {
    this.#set({ ...closed, open: true });
    return this.read();
  }

  async read(append = false) {
    if (this.#state.reading || this.#state.removing || (append && !this.#state.more)) return;
    this.#set({ reading: true, error: "" });
    const request = this.#state;
    try {
      const page = await this.#host.sites(append ? request.rows.at(-1)?.origin ?? null : null);
      if (this.#state !== request) return;
      if (!page) {
        this.#set({ reading: false, available: null, error: request.open ? "Skink isn’t ready yet." : "" });
        return;
      }
      // Don't keep the sites on the Settings overview, or after leaving it.
      const rows = !request.open ? [] : append ? request.rows.concat(page.sites) : page.sites;
      this.#set({ rows, available: !!page.sites.length || !!rows.length, more: request.open && page.more, reading: false });
    } catch {
      if (this.#state === request) this.#set({ reading: false, available: true, error: "Skink couldn’t read the sites." });
    }
  }

  async remove(origin: string) {
    if (this.#state.reading || this.#state.removing || !this.#state.rows.some(row => row.origin === origin)) return;
    this.#set({ removing: origin, error: "" });
    const request = this.#state;
    try {
      await this.#host.removeSite(origin);
      if (this.#state !== request) return;
      const rows = request.rows.filter(row => row.origin !== origin);
      this.#set({ rows, removing: null, available: !!rows.length || request.more });
      if (!rows.length && request.more) await this.read();
    } catch {
      if (this.#state === request) this.#set({ removing: null, error: "Skink couldn’t remove this site." });
    }
  }
}
