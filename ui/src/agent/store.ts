/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A per-session view of one task, held in memory only — nothing here
// survives a reload, and nothing should: the agent is the record (see
// ./task.ts), and this store exists only so React's `useSyncExternalStore`
// has a stable snapshot to read between the connection's pushes. A UI on
// another device reconnects (`AcpClient.loadSession`) and gets the same
// picture back from the agent's replay, not from anything cached here.

import type { AcpClient, LoadSessionParams, SessionUpdate, TaskNotification, Unsubscribe } from "./connection.ts";
import { initialTaskView, reduceTask, type TaskView } from "./task.ts";

declare const reportError: ((error: unknown) => void) | undefined;

/** See ./connection.ts's own copy of this: `reportError` isn't defined
 * under Node's test runner. */
function reportOrLog(error: unknown): void {
  if (typeof reportError === "function") reportError(error);
  else console.error(error);
}

export interface TaskStore {
  /** Register a listener called after every change; matches the shape
   * `useSyncExternalStore` wants for its `subscribe` argument. This only
   * controls whether a listener gets called — the store itself follows
   * the connection for its whole life, subscribed or not (see `dispose`),
   * so a `load()` or a push that lands before React's own subscribe
   * effect runs is never missed. */
  subscribe(listener: () => void): Unsubscribe;
  /** The current view. Returns the same reference until the next change,
   * so a caller that reads it more than once between notifications (as
   * `useSyncExternalStore` does) never sees a spurious difference. */
  getSnapshot(): TaskView;
  /** Discard the current view. Call this right before `client.loadSession`
   * on a reconnect, so the replay that follows rebuilds the view from
   * nothing instead of folding onto state left over from before the
   * disconnect — or just call `load()` below, which does both. */
  reset(): void;
  /** A newly opened page cannot resume work left on a closed one. */
  forgetHandBack(): void;
  /** `reset()` followed by `client.loadSession`, as one call: the reset
   * can't be forgotten, because there's no separate step to forget. */
  load(params: Omit<LoadSessionParams, "sessionId">): Promise<unknown>;
  /** Stop following the connection's pushes for this session, for good. */
  dispose(): void;
}

export function createTaskStore(sessionId: string, client: AcpClient): TaskStore {
  let view = initialTaskView();
  let disposed = false;
  const listeners = new Set<() => void>();

  function notify(): void {
    // Isolate each listener the way a real EventTarget dispatch does: one
    // throwing listener (a component's render blowing up on a bad prop,
    // say) must not stop the rest from hearing about this change.
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (error) {
        reportOrLog(error);
      }
    }
  }

  function onUpdate(sid: string, update: SessionUpdate): void {
    // A disposed store must ignore a push even if it's already mid-flight
    // through the client's dispatch when dispose() runs — unsubscribing
    // doesn't retroactively cancel a call already in progress.
    if (disposed || sid !== sessionId) return;
    view = reduceTask(view, { kind: "update", update });
    notify();
  }

  function onTask(sid: string, task: TaskNotification): void {
    if (disposed || sid !== sessionId) return;
    view = reduceTask(view, { kind: "task", task });
    notify();
  }

  // Attached for this store's whole life, not just while something is
  // subscribed: a reconnect's `load()` can run, and its replay arrive,
  // before React's own subscribe effect does, and a store that only
  // follows the connection while watched would lose that replay, or go
  // stale across an unmount and remount in between.
  const offUpdate = client.onSessionUpdate(onUpdate);
  const offTask = client.onTask(onTask);

  function doReset(): void {
    view = initialTaskView();
    notify();
  }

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
    forgetHandBack() {
      const last = view.turns.at(-1);
      if (!last?.handBack) return;
      view = { ...view, turns: [...view.turns.slice(0, -1), { ...last, handBack: undefined }] };
      notify();
    },
    reset() {
      doReset();
    },
    load(params) {
      doReset();
      return client.loadSession({ sessionId, ...params });
    },
    dispose() {
      disposed = true;
      offUpdate();
      offTask();
      listeners.clear();
    },
  };
}
