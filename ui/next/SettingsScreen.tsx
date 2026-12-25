/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { accountLine, phoneLine, type Settings, type SettingsState } from "./settings.ts";

function Line({ id, name, children, note, action }: { id: string; name: string; children: ReactNode; note?: string; action?: ReactNode }) {
  return (
    <div className="skink-setting" data-testid={`settings-${id}`}>
      <div>
        <h3>{name}</h3>
        <p>{children}</p>
        {/* Always there, so that a screen reader hears what's put in it. */}
        <p role="alert" className="skink-setting-note">{note}</p>
      </div>
      {action}
    </div>
  );
}

function Phones({ settings, state }: { settings: Settings; state: SettingsState }) {
  const { phones: known, phoneNote } = state;
  // It stops counting by itself, and then it mustn't look as if it did.
  const until = known?.code?.until;
  useEffect(() => {
    if (until === undefined) return;
    const timer = setTimeout(() => settings.phonesChanged(), Math.max(0, until - Date.now()) + 500);
    return () => clearTimeout(timer);
  }, [until, settings]);
  if (!known) return null;
  const { phones, code, ready } = known;
  return (
    <section data-testid="settings-phones" className="skink-phones">
      <h3>Your phone</h3>
      <p>See your tasks and answer Skink from your phone, while Skink is open on this computer.</p>
      {phones.map(phone => (
        <Line
          key={phone.id}
          id="phone"
          name={phone.name}
          action={
            <button type="button" className="skink-plain" aria-label={`Remove ${phone.name}`} onClick={() => void settings.removePhone(phone.id)}>
              Remove
            </button>
          }
        >
          {phoneLine(phone)}
        </Line>
      ))}
      {code ? (
        <div className="skink-phone-code">
          <svg data-testid="phone-code" role="img" aria-label="Code for your phone’s camera" viewBox={`0 0 ${code.size} ${code.size}`} shapeRendering="crispEdges">
            <path d={code.path} />
          </svg>
          <div>
            <p>Point your phone’s camera at this, then press Pair.</p>
            <p>It works once, for 5 minutes.</p>
            <button type="button" className="skink-plain" data-testid="phone-cancel" onClick={() => void settings.cancelPhone()}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className="skink-plain" data-testid="phone-add" disabled={!ready} onClick={() => void settings.addPhone()}>
          {phones.length ? "Add another phone" : "Add a phone"}
        </button>
      )}
      <p role="alert">{phoneNote}</p>
    </section>
  );
}

/** `ai` is where Skink's AI runs, or "" when nobody has chosen. `change` asks
 * for another. `busy` while one is being set up. */
export function SettingsScreen({ settings, ai, busy, change }: { settings: Settings; ai: string; busy: boolean; change: () => void }) {
  const state = useSyncExternalStore(settings.subscribe, settings.getSnapshot);
  const ref = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    if (!state.open) return ref.current?.close();
    ref.current?.showModal();
    const refresh = () => void settings.refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [state.open, settings]);

  const accounts = (["Otari", "ChatGPT"] as const).flatMap(provider => {
    const signedIn = state.accounts?.filter(account => account.provider === provider) ?? [];
    const note = state.notes[provider];
    if (!signedIn.length) {
      return [<Line key={provider} id={provider.toLowerCase()} name={provider} note={note}>{note ? "" : state.unread ? "Skink couldn’t check this sign-in." : state.accounts ? "Not signed in" : ""}</Line>];
    }
    return signedIn.map((account, index) => (
      <Line
        key={index ? account.id : provider}
        id={provider.toLowerCase()}
        name={provider}
        note={index ? undefined : note}
        action={
          <button
            type="button"
            className="skink-plain"
            aria-label={`Sign out of ${provider}${signedIn.length > 1 ? ` at ${account.name}` : ""}`}
            disabled={busy || state.leaving !== null}
            onClick={() => void settings.signOut(account)}
          >
            {state.leaving === account.id ? "Signing out…" : "Sign out"}
          </button>
        }
      >
        {accountLine(account)}
      </Line>
    ));
  });

  return (
    <dialog
      ref={ref}
      data-testid="settings"
      className="skink-choice skink-settings"
      aria-labelledby="skink-settings-title"
      // Escape. Never prevent this one: see ChoiceScreen.
      onCancel={() => settings.close()}
    >
      <header>
        <h2 id="skink-settings-title">Settings</h2>
        <button type="button" data-testid="settings-done" className="skink-plain" onClick={() => settings.close()}>
          Done
        </button>
      </header>
      <Line
        id="ai"
        name="Where Skink’s AI runs"
        action={
          <button type="button" className="skink-plain" aria-label="Change where Skink’s AI runs" disabled={busy || state.leaving !== null} onClick={change}>
            Change
          </button>
        }
      >
        {busy ? "Being set up" : ai || "Not chosen"}
      </Line>
      {accounts}
      <Line
        id="browser"
        name="Default browser"
        action={
          state.isDefault === false && (
            <button type="button" className="skink-plain" aria-label="Use Skink as the default browser" onClick={() => void settings.makeDefault()}>
              Use Skink
            </button>
          )
        }
      >
        {state.isDefault === null ? "" : state.isDefault ? "Links open in Skink." : "Links open in another browser."}
      </Line>
      <Phones settings={settings} state={state} />
    </dialog>
  );
}
