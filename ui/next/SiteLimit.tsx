/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useId, type CSSProperties } from "react";
import { STEPS, type Step } from "./siteLimits.ts";

/** The slider for how far Skink may go. Whoever shows it says whether it's
 * open, and gives it `steps` 2 where "Do it for me" can't be chosen. */
export function SiteLimit({
  label,
  step,
  steps = 3,
  open,
  onChange,
}: {
  label: string;
  step: Step;
  steps?: 2 | 3;
  open: boolean;
  onChange: (step: Step) => void;
}) {
  const says = useId();
  const shown = STEPS.slice(0, steps);
  return (
    <div className="skink-limit" data-testid="site-limit" data-open={open || undefined} inert={!open}>
      <div>
        <div className="skink-limit-track" style={{ "--at": step / (steps - 1) } as CSSProperties}>
          {shown.map(({ name }, index) => (
            <i key={name} data-passed={index <= step || undefined} style={{ insetInlineStart: `${(index * 100) / (steps - 1)}%` }} />
          ))}
          <input
            type="range"
            data-testid="site-limit-slider"
            min={0}
            max={steps - 1}
            step={1}
            value={step}
            aria-label={label}
            aria-valuetext={STEPS[step].name}
            aria-describedby={says}
            onChange={event => onChange(Number(event.target.value) as Step)}
          />
        </div>
        {/* The slider says these to a screen reader. */}
        <div className="skink-limit-names" aria-hidden="true">
          {shown.map(({ name }, index) => (
            <span key={name} data-chosen={index === step || undefined} onClick={() => onChange(index as Step)}>
              {name}
            </span>
          ))}
        </div>
        <p id={says}>{STEPS[step].says}</p>
      </div>
    </div>
  );
}
