/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { TaskView } from "../src/agent/task.ts";
import type { ListState } from "./list.ts";

// Only the list knows about queued turns and offers that outlive a turn.
// The chrome window checks the document itself and how long it's been away.
export function discardable(state: ListState, task: string, conversation: (id: string) => TaskView | undefined): boolean {
  const item = state.items?.find(i => (i.sessionId ?? `item:${i.identifier}`) === task);
  if (!item || item.state !== "open") return false;
  const id = item.identifier;
  if (state.open === id || state.running === id || state.asking?.id === id || state.queued.includes(id) ||
      state.modelWaiting.includes(id) || state.next[id] || state.removing.includes(id)) return false;
  if (!item.sessionId) return !item.status || item.status === "idle";
  const view = conversation(id);
  return item.status === "idle" && view?.status === "idle" && !view.waiting && !view.dropped &&
    !view.turns.at(-1)?.handBack && !view.turns.some(turn => turn.toolCalls.some(call => call.passage));
}
