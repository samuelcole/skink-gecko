/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A per-session view of one task, held in memory only — nothing here
// survives a reload, and nothing should: the agent is the record (see
// ./task.ts), and this store exists only so React's `useSyncExternalStore`
// has a stable snapshot to read between the connection's pushes. A UI on
// another device reconnects (`AcpClient.loadSession`) and gets the same
// picture back from the agent's replay, not from anything cached here.

import type { AcpClient, SessionUpdate, TaskNotification, Unsubscribe } from "./connection.ts";
import { initialTaskView, reduceTask, type TaskView } from "./task.ts";

export interface TaskStore {
  /** Register a listener called after every change; matches the shape
   * `useSyncExternalStore` wants for its `subscribe` argument. */
  subscribe(listener: () => void): Unsubscribe;
  /** The current view. Returns the same reference until the next change,
   * so a caller that reads it more than once between notifications (as
   * `useSyncExternalStore` does) never sees a spurious difference. */
  getSnapshot(): TaskView;
  /** Discard the current view. Call this right before `client.loadSession`
   * on a reconnect, so the replay that follows rebuilds the view from
   * nothing instead of folding onto state left over from before the
   * disconnect. */
  reset(): void;
  /** Stop following the connection's pushes for this session. */
  dispose(): void;
}

export function createTaskStore(sessionId: string, client: AcpClient): TaskStore {
  let view = initialTaskView();
  const listeners = new Set<() => void>();

  function notify(): void {
    for (const listener of [...listeners]) listener();
  }

  function onUpdate(sid: string, update: SessionUpdate): void {
    if (sid !== sessionId) return;
    view = reduceTask(view, { kind: "update", update });
    notify();
  }

  function onTask(sid: string, task: TaskNotification): void {
    if (sid !== sessionId) return;
    view = reduceTask(view, { kind: "task", task });
    notify();
  }

  const offUpdate = client.onSessionUpdate(onUpdate);
  const offTask = client.onTask(onTask);

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot() {
      return view;
    },
    reset() {
      view = initialTaskView();
      notify();
    },
    dispose() {
      offUpdate();
      offTask();
      listeners.clear();
    },
  };
}
