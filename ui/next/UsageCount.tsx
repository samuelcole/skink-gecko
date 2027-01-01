/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useEffect, useRef, useState } from "react";

export interface UsageControl {
  pending: boolean;
  enabled: boolean;
  set(enabled: boolean, acknowledge?: boolean): boolean;
  openPrivacy(): Promise<boolean>;
}

export function UsageRow({ enabled, change, openPrivacy }: {
  enabled: boolean;
  change: (enabled: boolean) => void;
  openPrivacy?: () => void;
}) {
  return <div className="skink-usage-row">
    <h3 id="skink-usage-label">Share usage counts</h3>
    <button className="skink-plain skink-usage-switch" type="button" role="switch"
      aria-checked={enabled} aria-labelledby="skink-usage-label" aria-describedby="skink-usage-description"
      onClick={() => change(!enabled)}>
      <span aria-hidden="true">{enabled ? "On" : "Off"}</span><span className="skink-usage-track" aria-hidden="true" />
    </button>
    <p id="skink-usage-description">When this is on, Skink sends a usage report at most once a day when you use it. It sends no ID, sites, chats, AI choice or memories.</p>
    <details className="skink-usage-more">
      <summary>What’s sent</summary>
      <p>Skink sends its version, Mac or Windows, and whether this is its first counted use today, this week or this month. Vercel hosts meetskink.com and may log the connection’s IP address. Skink doesn’t keep the address or the report.</p>
      {openPrivacy ? <a className="skink-usage-link" href="https://meetskink.com/privacy" onClick={event => {
        event.preventDefault();
        openPrivacy();
      }}>Privacy on meetskink.com</a> : <p>Privacy page: <span className="skink-usage-address">meetskink.com/privacy</span></p>}
    </details>
  </div>;
}

export function UsageNotice({ usage, close }: { usage: UsageControl; close: () => void }) {
  const [enabled, setEnabled] = useState(usage.enabled);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
    heading.current?.focus();
  }, []);
  return <div className="skink-pane-root">
    <dialog ref={dialog} className="skink-choice skink-usage-notice" aria-labelledby="skink-usage-title"
      onCancel={close}>
      <h2 id="skink-usage-title" tabIndex={-1} ref={heading}>Help us count</h2>
      <UsageRow enabled={enabled} change={value => {
        if (usage.set(value)) setEnabled(value);
      }} />
      <button className="skink-main" type="button" onClick={() => {
        if (usage.set(enabled, true)) close();
      }}>Continue</button>
    </dialog>
  </div>;
}
