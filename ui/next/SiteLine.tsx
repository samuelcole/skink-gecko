/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useId, type ReactNode } from "react";

/** The quiet line right above the reply: how far Skink may go on the site that
 * is open. Pressing it opens the slider, `children`, above it, so the line and
 * the reply never move. While Skink asks something the slider stays open, and
 * the line is only words. */
export function SiteLine({
  site,
  step,
  open,
  asking,
  onToggle,
  children,
}: {
  site: string;
  /** The chosen step's name. */
  step: string;
  open: boolean;
  asking: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const slider = useId();
  return (
    <div data-testid="site-line" className="skink-site">
      <div id={slider}>{children}</div>
      <button
        type="button"
        data-testid="site-line-toggle"
        className="skink-site-line"
        aria-expanded={open || asking}
        aria-controls={slider}
        aria-disabled={asking || undefined}
        onClick={() => {
          if (!asking) onToggle();
        }}
      >
        On&nbsp;
        {/* A long name loses its start: its end says whose site it is. */}
        <span title={site}>
          <bdi>{site}</bdi>
        </span>
        <strong>&nbsp;· {step}</strong>
      </button>
    </div>
  );
}
