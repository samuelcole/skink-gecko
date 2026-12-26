/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { HOSTED_OTARI_ADDRESS, HOSTED_OTARI_EU_ADDRESS } from "../src/skink/otari/otariAddress.ts";
import { customAddress, otariStep, type ModelChoice, type Place } from "./choice.ts";

const DEVICE = navigator.platform.startsWith("Mac") ? "Mac" : "computer";
const OTARI = {
  name: "Otari · Online",
  intro: "Otari is a service from Mozilla AI that connects Skink to AI models.",
  needs: "Sign in with an Otari account. You may need credit.",
};

// The website's own words (skink-web, app/page.tsx).
const PLACES: { place: Place; name: string; intro?: string; needs: string; detail: string }[] = [
  {
    place: "otari",
    ...OTARI,
    detail: "Otari and its AI provider get your questions, page content and relevant memories.",
  },
  {
    place: "local",
    name: `On this ${DEVICE}`,
    needs: "No account needed. About 5.4 GB to download in all. We recommend 16 GB of RAM.",
    detail: `The AI reads your questions, pages and memories on your ${DEVICE}.`,
  },
  {
    place: "chatgpt",
    name: "ChatGPT · Online",
    needs: "Sign in with a ChatGPT plan that allows access from Skink.",
    detail: "OpenAI gets your questions, page content and relevant memories.",
  },
];

/** `servers` gives the Otari servers already signed in to. */
export function ChoiceScreen({ choice, servers }: { choice: ModelChoice; servers: () => Promise<string[]> }) {
  const state = useSyncExternalStore(choice.subscribe, choice.getSnapshot);
  const ref = useRef<HTMLDialogElement | null>(null);
  const [step, setStep] = useState<ReturnType<typeof otariStep> | null>(null);

  function hosted(address: string) {
    setStep(otariStep(address));
    void choice.choose("otari", address);
  }

  function navigate(next: typeof step) {
    choice.clearError();
    setStep(next);
  }

  async function custom() {
    choice.clearError();
    const known = await servers().catch(() => []);
    // Back or Cancel may have ended this visit while the list was loading.
    setStep(current => current === step ? { kind: "custom", address: customAddress(known) } : current);
  }

  // Keep the destination through a failed sign-in, but not after leaving.
  useEffect(() => {
    if (!state.asking && !state.working) setStep(null);
  }, [state.asking, state.working]);

  useEffect(() => {
    if (!state.asking) return ref.current?.close();
    ref.current?.showModal();
    const { at } = choice;
    if (at?.place === "otari") setStep(otariStep(at.server));
    else if (at) ref.current?.querySelector<HTMLElement>(`[data-testid=choice-${at.place}]`)?.focus();
  }, [state.asking, choice]);

  const focus = step?.kind === "custom" ? "server" : step?.address === HOSTED_OTARI_EU_ADDRESS ? "eu" : "hosted";
  useEffect(() => {
    if (state.asking && step) ref.current?.querySelector<HTMLElement>(`[data-testid=choice-${focus}]`)?.focus();
  }, [state.asking, step?.kind, focus]);

  return (
    <dialog
      ref={ref}
      data-testid="choice"
      className="skink-choice"
      aria-labelledby="skink-choice-title"
      // Escape. Never prevent this one: Firefox then crashes, as it looks for a
      // process that only web pages have (WindowContext::ConsumeHistoryActivation).
      onCancel={() => choice.cancel()}
    >
      <h2 id="skink-choice-title">Where should Skink’s AI run?</h2>
      {step?.kind === "hosted" && (
        <div className="skink-choice-server">
          <strong>{OTARI.name}</strong>
          <span>{OTARI.intro}</span>
          <small>{OTARI.needs}</small>
          <div>
            <button type="button" data-testid="choice-hosted" className="skink-main" onClick={() => hosted(HOSTED_OTARI_ADDRESS)}>
              Sign in to Otari
            </button>
            <button type="button" data-testid="choice-back" className="skink-plain" onClick={() => {
              navigate(null);
              requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>("[data-testid=choice-otari]")?.focus());
            }}>
              Back
            </button>
          </div>
          <button type="button" data-testid="choice-eu" className="skink-plain" onClick={() => hosted(HOSTED_OTARI_EU_ADDRESS)}>
            Use Otari in the EU
          </button>
          <button type="button" data-testid="choice-custom" className="skink-plain" onClick={custom}>
            Use another server
          </button>
        </div>
      )}
      {step?.kind === "custom" && (
        <form
          className="skink-choice-server"
          onSubmit={event => {
            event.preventDefault();
            if (step.address.trim()) void choice.choose("otari", step.address.trim());
          }}
        >
          <label>
            Otari server
            <input data-testid="choice-server" spellCheck={false} value={step.address} onChange={event => setStep({ ...step, address: event.target.value })} />
          </label>
          <small>Your questions, page content and relevant memories go to this server and its AI provider.</small>
          <div>
            <button type="submit" data-testid="choice-connect" className="skink-main" disabled={!step.address.trim()}>
              Connect
            </button>
            <button type="button" data-testid="choice-back" className="skink-plain" onClick={() => navigate(otariStep())}>
              Back
            </button>
          </div>
        </form>
      )}
      {!step && PLACES.map(({ place, name, needs, intro, detail }) => (
        <button
          key={place}
          type="button"
          data-testid={`choice-${place}`}
          className="skink-choice-place"
          data-chosen={state.working === place || undefined}
          disabled={state.working !== null}
          onClick={() => place === "otari" ? navigate(otariStep()) : void choice.choose(place)}
        >
          <strong>{name}</strong>
          {intro && <span>{intro}</span>}
          <span>{detail}</span>
          <small>{needs}</small>
        </button>
      ))}
      {!step && (
        <p className="skink-choice-note">
          <span data-testid="choice-search">Skink can read any page you open. Search words go to a search service.</span><br />
          All three download about 360 MB for memory. Only “On this {DEVICE}” downloads the AI model.
        </p>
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
        <button type="button" data-testid="choice-cancel" className="skink-plain" onClick={() => choice.cancel()}>
          Not now
        </button>
      </div>
    </dialog>
  );
}
