/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useRef, useSyncExternalStore } from "react";
import { siteDescription, type KnownSites } from "./knownSites.ts";

export function SiteList({ sites }: { sites: KnownSites }) {
  const { rows, more, reading, removing, error } = useSyncExternalStore(sites.subscribe, sites.getSnapshot);
  const ref = useRef<HTMLDivElement>(null);
  const busy = reading || !!removing;

  async function remove(origin: string, index: number, button: HTMLButtonElement) {
    if (busy) return;
    await sites.remove(origin);
    // Don't steal focus if the person has already moved on.
    if (!ref.current || document.activeElement && document.activeElement !== button) return;
    const buttons = ref.current.querySelectorAll<HTMLButtonElement>("li button");
    (buttons[index] ?? buttons[index - 1] ?? ref.current.closest("dialog")?.querySelector<HTMLButtonElement>(".skink-settings-back"))?.focus();
  }

  return (
    <div ref={ref} className="skink-known-sites">
      <ul>
        {rows.map((site, index) => {
          const { origin } = site;
          const host = new URL(origin).host;
          const description = siteDescription(site);
          return (
            <li key={origin} data-testid="known-site">
              <h3>
                {/* Firefox's Places lookup uses the local database or its default icon. */}
                <img width="16" height="16" alt="" src={`page-icon:${origin}/`} />
                {host}
              </h3>
              {description && <p>{description}</p>}
              <button type="button" className="skink-plain" aria-label={`Remove ${host}`} aria-disabled={busy}
                onClick={event => void remove(origin, index, event.currentTarget)}>
                {removing === origin ? "Removing…" : "Remove"}
              </button>
            </li>
          );
        })}
      </ul>
      <p role="alert">{error}</p>
      {!rows.length && !reading && !error && <p role="status">No sites left.</p>}
      {(more || (error && !rows.length)) && (
        <button type="button" className="skink-plain" aria-disabled={busy} onClick={() => void sites.read(more)}>
          {more ? "Show more" : "Try again"}
        </button>
      )}
    </div>
  );
}
