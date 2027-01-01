/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { KnownSites, type SitesHost } from "./knownSites.ts";
import { SiteList } from "./SiteList.tsx";
import { MemoryList } from "./MemoryList.tsx";
import type { Memories } from "./memories.ts";
import { accountLine, type Settings } from "./settings.ts";
import { UsageRow, type UsageControl } from "./UsageCount.tsx";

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

/** `ai` is where Skink's AI runs, or "" when nobody has chosen. `change` asks
 * for another. `busy` while one is being set up. */
export function SettingsScreen({ settings, memories, sitesHost, ai, busy, change, usage }: { settings: Settings; memories: Memories; sitesHost: SitesHost; ai: string; busy: boolean; change: () => void; usage: UsageControl | null }) {
  const [, refreshUsage] = useState(0);
  const state = useSyncExternalStore(settings.subscribe, settings.getSnapshot);
  const list = useSyncExternalStore(memories.subscribe, memories.getSnapshot);
  const [sites] = useState(() => new KnownSites(sitesHost));
  const known = useSyncExternalStore(sites.subscribe, sites.getSnapshot);
  const showSites = useRef<HTMLButtonElement | null>(null);
  const ref = useRef<HTMLDialogElement | null>(null);
  const show = useRef<HTMLButtonElement | null>(null);
  const done = useRef<HTMLButtonElement | null>(null);
  const back = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!state.open) return ref.current?.close();
    ref.current?.showModal();
    void sites.read();
    void memories.recount();
    const refresh = () => {
      void settings.refresh();
      if (!sites.getSnapshot().open) void sites.read();
      void memories.recount();
    };
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      memories.close();
      sites.close();
    };
  }, [state.open, settings, memories, sites]);

  useEffect(() => {
    if (!state.open || known.open || known.available !== null) return;
    const timer = setInterval(() => void sites.read(), 3000);
    return () => clearInterval(timer);
  }, [state.open, known.open, known.available, sites]);

  // Skink's AI, or its memory, may only be starting.
  const unknown = state.open && !list.open && list.count === null;
  useEffect(() => {
    if (!unknown) return;
    const timer = setInterval(() => void memories.recount(), 3000);
    return () => clearInterval(timer);
  }, [unknown, memories]);

  // The keyboard goes with what's shown, to the list and back to its line.
  const listed = useRef("");
  const title = known.open ? "Sites Skink knows" : list.open ? "What Skink remembers" : "";
  useEffect(() => {
    const previous = listed.current;
    if (previous === title) return;
    listed.current = title;
    if (!state.open) return;
    ref.current?.scrollTo(0, 0);
    const source = previous === "Sites Skink knows" ? showSites : show;
    (title ? back.current : source.current ?? done.current)?.focus();
  }, [title, state.open]);
  const online = ai === "Otari" || ai === "ChatGPT" ? ai : "";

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
      {title && (
        <button ref={back} type="button" data-testid="settings-back" className="skink-plain skink-settings-back" onClick={() => known.open ? sites.back() : memories.close()}>
          ‹ Settings
        </button>
      )}
      <header>
        <h2 id="skink-settings-title">{title || "Settings"}</h2>
        <button ref={done} type="button" data-testid="settings-done" className="skink-plain" onClick={() => settings.close()}>
          Done
        </button>
      </header>
      {known.open ? <SiteList sites={sites} /> : list.open ? <MemoryList memories={memories} state={list} online={online} /> : <>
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
      {usage && <UsageRow enabled={usage.enabled} openPrivacy={async () => {
        if (await usage.openPrivacy()) settings.close();
      }} change={value => {
        if (usage.set(value)) refreshUsage(n => n + 1);
      }} />}
      <Line
        id="memories"
        name="What Skink remembers"
        action={
          list.count !== null && (
            <button ref={show} type="button" className="skink-plain" aria-label="Show what Skink remembers" onClick={() => memories.open()}>
              Show
            </button>
          )
        }
      >
        {list.failed ? "Skink couldn’t read this." : list.count === null ? "You can see this once Skink’s AI and memory are ready." : !list.count ? "Nothing yet" : `${list.count.toLocaleString()} ${list.count === 1 ? "thing" : "things"}`}
      </Line>
      {known.available && (
        <Line id="sites" name="Sites Skink knows" note={known.error} action={
          <button ref={showSites} type="button" className="skink-plain" aria-label="Show sites Skink knows" onClick={() => void sites.open()}>
            Show
          </button>
        }>
          {known.error ? "" : "See which sites Skink has saved notes about."}
        </Line>
      )}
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
      </>}
    </dialog>
  );
}
