/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useEffect, useRef, useSyncExternalStore } from "react";
import type { ModelChoice, Place } from "./choice.ts";

const MAC = navigator.platform.startsWith("Mac");

// The website's own words (skink-web, app/page.tsx).
const PLACES: { place: Place; name: string; needs: string; detail: string }[] = [
  {
    place: "local",
    name: MAC ? "On this Mac" : "On this computer",
    needs: "5.1 GB download · Needs 16 GB of memory or more",
    detail: `Your questions and the pages Skink reads stay on your ${MAC ? "Mac" : "computer"}.`,
  },
  {
    place: "otari",
    name: "Otari",
    needs: "Choose a server and sign in · No model download",
    detail: "Your questions and page content go to the server you choose.",
  },
  {
    place: "chatgpt",
    name: "ChatGPT",
    needs: "Sign in through your browser · Uses your ChatGPT plan",
    detail: "Your questions and page content go to OpenAI.",
  },
];

export function ChoiceScreen({ choice }: { choice: ModelChoice }) {
  const state = useSyncExternalStore(choice.subscribe, choice.getSnapshot);
  const ref = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    if (state.asking) ref.current?.showModal();
    else ref.current?.close();
  }, [state.asking]);

  return (
    <dialog
      ref={ref}
      data-testid="choice"
      className="skink-choice"
      aria-labelledby="skink-choice-title"
      onCancel={event => {
        event.preventDefault();
        choice.cancel();
      }}
    >
      <h2 id="skink-choice-title">Where should Skink’s AI run?</h2>
      {PLACES.map(({ place, name, needs, detail }) => (
        <button
          key={place}
          type="button"
          data-testid={`choice-${place}`}
          className="skink-choice-place"
          disabled={state.working !== null}
          onClick={() => void choice.choose(place)}
        >
          <strong>{name}</strong>
          <span>{detail}</span>
          <small>{needs}</small>
        </button>
      ))}
      <p role="status" data-testid="choice-status">
        {state.working ? (state.progress ?? "Waiting for you to sign in…") : ""}
      </p>
      {state.error && (
        <p role="alert" data-testid="choice-error" className="skink-error">
          {state.error}
        </p>
      )}
      <button type="button" data-testid="choice-cancel" onClick={() => choice.cancel()}>
        Not now
      </button>
    </dialog>
  );
}
