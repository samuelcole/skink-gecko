/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { HOSTED_OTARI_EU_ADDRESS } from "../src/skink/otari/otariAddress.ts";
import { ANOTHER_AI, USE_ANYWAY } from "./ShareQuestion.tsx";
import type { SignedInAccount } from "../src/wire/client.ts";
import { choiceNote, offeredServer, type ModelChoice, type Place } from "./choice.ts";

const MAC = navigator.platform.startsWith("Mac");

// The website's own words (skink-web, app/page.tsx), except ChatGPT's line:
// that follows what OpenAI publishes, so check it there before changing it.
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
    detail: "Your questions, the pages it reads and what Skink remembers about you go to OpenAI. OpenAI says it stores content and, on personal plans, may use it to train its models.",
  },
];

/** `servers` gives the Otari servers already signed in to. */
export function ChoiceScreen({ choice, servers, accounts, model, activeModel }: {
  choice: ModelChoice;
  servers: () => Promise<string[]>;
  accounts: () => Promise<SignedInAccount[]>;
  model: string;
  activeModel: () => Promise<{ provider: string; model: string } | null>;
}) {
  const state = useSyncExternalStore(choice.subscribe, choice.getSnapshot);
  const ref = useRef<HTMLDialogElement | null>(null);

  // Show the choices immediately. A late reading belongs only to this opening.
  const [signedIn, setSignedIn] = useState<SignedInAccount[] | null>(null);
  useEffect(() => {
    if (!state.asking) {
      setSignedIn(null);
      return;
    }
    let current = true;
    void accounts().then(result => {
      if (current) setSignedIn(result);
    }, () => {});
    return () => { current = false; };
  }, [state.asking, accounts]);

  const [exact, setExact] = useState<{ provider: string; model: string } | null>(null);
  useEffect(() => {
    setExact(null);
    if (!state.asking) return;
    let current = true;
    void activeModel().then(result => { if (current) setExact(result); }, () => {});
    return () => { current = false; };
  }, [state.asking, model, activeModel]);
  const [provider, stop] = model.split(" · ");

  // Otari's server address, once Otari is picked.
  const [server, setServer] = useState<string | null>(null);
  // What it asks about that server first, in place of the address.
  const [unsure, setUnsure] = useState<string | null>(null);
  const { unmarked } = choice;
  const field = useRef<HTMLInputElement | null>(null);

  async function pick(place: Place) {
    if (place !== "otari") return choice.choose(place);
    const known = await servers().catch(() => []);
    setServer(offeredServer(known));
  }

  // A failed sign-in comes back to the address that was typed.
  useEffect(() => {
    if (!state.asking && !state.working) setServer(null);
    if (!state.asking) setUnsure(null);
  }, [state.asking, state.working]);

  useEffect(() => {
    if (!state.asking) return ref.current?.close();
    ref.current?.showModal();
    const { at } = choice;
    if (at?.place === "otari") {
      // No saved startup address (null) offers the hosted service. An
      // unknown chat destination (empty string) must leave the field blank.
      setServer(at.server === null ? offeredServer([]) : at.server && offeredServer([at.server]));
    } else if (at) ref.current?.querySelector<HTMLElement>(`[data-testid=choice-${at.place}]`)?.focus();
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
      {unmarked !== null && !state.working && (
        <div role="group" aria-labelledby="skink-choice-unmarked" data-testid="choice-unmarked" className="skink-choice-server">
          <p id="skink-choice-unmarked" role="alert">{state.error}</p>
          <div>
            <button type="button" autoFocus data-testid="choice-another" className="skink-main" onClick={() => {
              setServer(null);
              choice.another();
              requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>("[data-testid=choice-otari]")?.focus());
            }}>
              {ANOTHER_AI}
            </button>
            <button type="button" data-testid="choice-keeps-anyway" className="skink-plain" onClick={() => void choice.choose("otari", unmarked, true)}>
              {USE_ANYWAY}
            </button>
          </div>
        </div>
      )}
      {server !== null && unsure !== null && (
        <div role="group" aria-labelledby="skink-choice-unsure" data-testid="choice-unsure" className="skink-choice-server">
          <p id="skink-choice-unsure" role="alert">{unsure}</p>
          <div>
            <button type="button" data-testid="choice-anyway" className="skink-main" onClick={() => void choice.choose("otari", server.trim(), true)}>
              Use it
            </button>
            {/* It has the keyboard, so a second Enter on Connect isn't a yes. */}
            <button type="button" autoFocus data-testid="choice-not-anyway" className="skink-plain" onClick={() => {
              setUnsure(null);
              // This button goes, and the keyboard with it.
              requestAnimationFrame(() => field.current?.focus());
            }}>
              Not now
            </button>
          </div>
        </div>
      )}
      {unmarked === null && server !== null && unsure === null && (
        <form
          className="skink-choice-server"
          onSubmit={event => {
            event.preventDefault();
            if (server.trim()) void choice.connect(server.trim()).then(setUnsure);
          }}
        >
          <label>
            Otari server
            <input ref={field} data-testid="choice-server" autoFocus spellCheck={false} value={server} onChange={event => setServer(event.target.value)} />
          </label>
          <small>EU accounts: use {HOSTED_OTARI_EU_ADDRESS}</small>
          <small>Skink opens its sign-in page in this window.</small>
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
      {unmarked === null && server === null && PLACES.map(({ place, name, needs, detail }) => (
        <button
          key={place}
          type="button"
          data-testid={`choice-${place}`}
          className="skink-choice-place"
          data-chosen={state.working === place || undefined}
          disabled={state.working !== null}
          onClick={() => void pick(place)}
        >
          <strong>{name} <small>{choiceNote(place, signedIn, model)}</small></strong>
          {exact && exact.provider === provider && provider === name && stop !== "Unavailable" && (
            <small className="skink-choice-exact" data-testid="choice-exact-model">
              {stop && ["Quick", "Everyday", "Deep"].includes(stop) ? `${stop} · ` : ""}{exact.model}
            </small>
          )}
          <span>{detail}</span>
          <small>{needs}</small>
        </button>
      ))}
      {unmarked === null && server === null && (
        <p className="skink-choice-note" data-testid="choice-search">
          When Skink searches the web, your search words go to a search service.
        </p>
      )}
      {/* A download counts up here, a percent at a time: too much to read out. */}
      <p role="status" aria-live={state.progress ? "off" : "polite"} data-testid="choice-status">
        {state.working ? (state.progress ?? "Waiting for you to sign in…") : ""}
      </p>
      {state.error && unmarked === null && (
        <p role="alert" data-testid="choice-error" className="skink-error">
          {state.error}
        </p>
      )}
      {unmarked === null && unsure === null && <div className="skink-choice-later">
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
      </div>}
    </dialog>
  );
}
