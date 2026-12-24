/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { HOSTED_OTARI_EU_ADDRESS } from "../src/skink/otari/otariAddress.ts";
import { offeredServer, type ModelChoice, type Place } from "./choice.ts";

const MAC = navigator.platform.startsWith("Mac");

// The website's own words (skink-web, app/page.tsx).
// The dialog starts with the focus on the first.
const PLACES: { place: Place; name: string; needs: string; detail: string }[] = [
  {
    place: "otari",
    name: "Otari",
    needs: "Choose a server and sign in · No model download",
    detail: "Your questions, pages and what Skink remembers go to the server you choose.",
  },
  {
    place: "local",
    name: MAC ? "On this Mac" : "On this computer",
    needs: "5.4 GB download · Needs 16 GB of memory or more",
    detail: `Skink’s AI runs on your ${MAC ? "Mac" : "computer"}, not on a server.`,
  },
  {
    place: "chatgpt",
    name: "ChatGPT",
    needs: "Sign in through your browser · Uses your ChatGPT plan",
    detail: "Your questions, pages and what Skink remembers go to OpenAI.",
  },
];

/** `servers` gives the Otari servers already signed in to. */
export function ChoiceScreen({ choice, servers }: { choice: ModelChoice; servers: () => Promise<string[]> }) {
  const state = useSyncExternalStore(choice.subscribe, choice.getSnapshot);
  const ref = useRef<HTMLDialogElement | null>(null);

  // Otari's server address, once Otari is picked.
  const [server, setServer] = useState<string | null>(null);

  async function pick(place: Place) {
    if (place !== "otari") return choice.choose(place);
    const known = await servers().catch(() => []);
    setServer(offeredServer(known));
  }

  // A failed sign-in comes back to the address that was typed.
  useEffect(() => {
    if (!state.asking && !state.working) setServer(null);
  }, [state.asking, state.working]);

  useEffect(() => {
    if (!state.asking) return ref.current?.close();
    ref.current?.showModal();
    const { at } = choice;
    if (at?.place === "otari") setServer(offeredServer(at.server ? [at.server] : []));
    else if (at) ref.current?.querySelector<HTMLElement>(`[data-testid=choice-${at.place}]`)?.focus();
  }, [state.asking, choice]);

  return (
    <dialog
      ref={ref}
      data-testid="choice"
      className="skink-choice"
      aria-labelledby="skink-choice-title"
      // Escape. Never prevent this one: Firefox then crashes, as it looks for a
      // process that only web pages have (WindowContext::ConsumeHistoryActivation).
      onCancel={() => {
        setServer(null);
        choice.cancel();
      }}
    >
      <h2 id="skink-choice-title">Where should Skink’s AI run?</h2>
      {server !== null && (
        <form
          className="skink-choice-server"
          onSubmit={event => {
            event.preventDefault();
            if (server.trim()) void choice.choose("otari", server.trim());
          }}
        >
          <label>
            Otari server
            <input data-testid="choice-server" autoFocus spellCheck={false} value={server} onChange={event => setServer(event.target.value)} />
          </label>
          <small>EU accounts: use {HOSTED_OTARI_EU_ADDRESS}</small>
          <small>Skink opens its sign-in page beside this list.</small>
          <div>
            <button type="submit" data-testid="choice-connect" className="skink-main">
              Connect
            </button>
            <button type="button" data-testid="choice-back" className="skink-plain" onClick={() => {
              setServer(null);
              // This button goes, and the keyboard with it.
              requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>("[data-testid=choice-otari]")?.focus());
            }}>
              Back
            </button>
          </div>
        </form>
      )}
      {server === null && PLACES.map(({ place, name, needs, detail }) => (
        <button
          key={place}
          type="button"
          data-testid={`choice-${place}`}
          className="skink-choice-place"
          data-chosen={state.working === place || undefined}
          disabled={state.working !== null}
          onClick={() => void pick(place)}
        >
          <strong>{name}</strong>
          <span>{detail}</span>
          <small>{needs}</small>
        </button>
      ))}
      {server === null && (
        <>
          <p className="skink-choice-note" data-testid="choice-search">
            When Skink searches the web, your search words go to a search service.
          </p>
          <p className="skink-choice-note" data-testid="choice-site-notes">
            Skink keeps notes on how sites work as you use them, like how to search them. Those notes never include what you type.
          </p>
        </>
      )}
      {/* A download counts up here, a percent at a time: too much to read out. */}
      <p role="status" aria-live={state.progress ? "off" : "polite"} data-testid="choice-status">
        {state.working ? (state.progress ?? "Waiting for you to sign in…") : ""}
      </p>
      {state.error && (
        <p role="alert" data-testid="choice-error" className="skink-error">
          {state.error}
        </p>
      )}
      <div className="skink-choice-later">
        <button
          type="button"
          data-testid="choice-cancel"
          className="skink-plain"
          onClick={() => {
            setServer(null);
            choice.cancel();
          }}
        >
          Not now
        </button>
      </div>
    </dialog>
  );
}
