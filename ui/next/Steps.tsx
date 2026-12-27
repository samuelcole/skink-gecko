/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useId, useState } from "react";
import type { ToolCallView } from "../src/agent/task.ts";
import { eachStep, oneLook, sortSteps, summary } from "./steps.ts";

function Step({ call }: { call: ToolCallView }) {
  return (
    <li data-testid="tool-call" data-tool={call.title} data-status={call.status} data-worded={!!call.step} data-permission={call.permission ?? ""}>
      {call.step || (call.title === "pages__webpane_close" && call.status === "pending" ? "Closing the page" : call.title)}
    </li>
  );
}

/** What Skink did, under its answer. More than one step that worked, with any
 * failed tries before them, is one line that opens. The rest is always on show.
 * `doing` is what it's taking up again, before its first step, and `asking`
 * the call a question is open about. */
export function Steps({ calls, doing, asking }: { calls: ToolCallView[]; doing?: string; asking?: string }) {
  const [open, setOpen] = useState(false);
  const list = useId();
  const all = oneLook(calls, asking);
  const { folded, shown } = sortSteps(all);
  const folds = folded.length > 1;
  return (
    <div className="skink-steps">
      {folds && (
        <>
          <button type="button" data-testid="steps-toggle" aria-expanded={open} aria-controls={list} onClick={() => setOpen(!open)}>
            <span>{summary(folded)}</span>
          </button>
          <div id={list} className="skink-steps-fold" data-open={open || undefined} inert={!open}>
            <ol>
              {folded.map(call => (
                <Step key={call.id} call={call} />
              ))}
            </ol>
          </div>
        </>
      )}
      <ul>
        {doing && <li data-testid="doing">{doing}</li>}
        {(folds ? shown : eachStep(all)).map(call => (
          <Step key={call.id} call={call} />
        ))}
      </ul>
    </div>
  );
}
