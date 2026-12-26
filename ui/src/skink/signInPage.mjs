/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The exchange hasn't happened yet. Even a denial lands here.
const style = `:root { color-scheme: light dark; background: #e8eae4; color: #1d332b; --quiet: #53615a; }
@media (prefers-color-scheme: dark) { :root { background: #1f2724; color: #e2e7df; --quiet: #a3afa7; } }
body { box-sizing: border-box; margin: 0; padding: min(1rem, 2svh) 1rem; min-height: 100vh; min-height: 100svh; display: grid; place-items: center; }
h1 { margin: 0; text-align: center; text-wrap: balance; overflow-wrap: anywhere; }
h1 { font: 400 2.25rem/1.222 Georgia, serif; letter-spacing: -.03em; }
span { display: block; margin-top: .5rem; color: var(--quiet); font: 400 1rem/1.625 system-ui, sans-serif; letter-spacing: normal; }`;

export const pagePolicy = "default-src 'none'; style-src 'sha256-VH+bITNwzSndfheYTA2dvwkDGFH1nVD1CNfgYK4tTk0='";

export function signInPage(nonce) {
  const scrub = nonce ? `<script nonce="${nonce}">history.replaceState(null, "", "/")</script>` : '';
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Skink</title>${scrub}<style>${style}</style><main><h1>Return to Skink <span>to finish signing in.</span></h1></main></html>`;
}
