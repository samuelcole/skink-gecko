/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/** How far Skink may go on a site, read from and written to the `acting` part
 * of the agent's permissions. The agent keeps the limits; this only words them.
 *
 * Every function that changes something returns a new `acting` to save whole,
 * with everything it doesn't know left as it was. */

export type Step = 0 | 1 | 2;
export type Acting = Record<string, unknown>;

export const STEPS: readonly { name: string; says: string }[] = [
  { name: "You drive", says: "You click and type. Skink points things out, and never touches the page." },
  { name: "Ask me first", says: "Skink shows you what it wants to do on the page, and waits for your OK." },
  {
    name: "Do it for me",
    says: "Skink clicks and types without asking. It still asks before paying, posting, sending or deleting, when it can tell. It can miss one.",
  },
];

const record = (value: unknown): Acting => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Acting) : {});

// As the agent reads them: 2 was a level for pointing, which guiding took in,
// and anything that isn't a level asks.
const limit = (ceiling: unknown): 1 | 3 | 4 => (ceiling === 1 || ceiling === 2 ? 1 : ceiling === 4 ? 4 : 3);

/** The step for every site that has none of its own. Never "Do it for me": a
 * limit of 4 there still asks. */
export function usualStep(acting: Acting): Step {
  return limit(acting.ceiling) === 1 ? 0 : 1;
}

export function siteStep(acting: Acting, origin: string): Step {
  const site = record(record(acting.origins)[origin]);
  if (!("ceiling" in site)) return usualStep(acting);
  const most = limit(site.ceiling);
  return most === 1 ? 0 : most === 4 && site.useAsDefault === true ? 2 : 1;
}

/** The sites that differ from the usual, by name. */
export function sitesSet(acting: Acting): { origin: string; step: Step }[] {
  const usual = usualStep(acting);
  return Object.keys(record(acting.origins))
    .map(origin => ({ origin, step: siteStep(acting, origin) }))
    .filter(site => site.step !== usual)
    .sort((a, b) => siteName(a.origin).localeCompare(siteName(b.origin)));
}

/** A site keeps a step it was given, even when it now matches the usual, so
 * that trying out the slider loosens no site. */
export function withUsual(acting: Acting, step: 0 | 1): Acting {
  return { ...acting, ceiling: step === 0 ? 1 : 3 };
}

/** The usual step isn't written down: the site then follows the usual. */
export function withSite(acting: Acting, origin: string, step: Step): Acting {
  const origins = { ...record(acting.origins) };
  const { ceiling: _ceiling, useAsDefault: _useAsDefault, ...rest } = record(origins[origin]);
  if (step !== usualStep(acting)) {
    origins[origin] = { ...rest, ceiling: [1, 3, 4][step], useAsDefault: step === 2 };
  } else if (Object.keys(rest).length) {
    origins[origin] = rest;
  } else {
    delete origins[origin];
  }
  return { ...acting, origins };
}

/** "shop.example" for https, and the whole origin for anything else. */
export function siteName(origin: string): string {
  return origin.replace(/^https:\/\//, "");
}
