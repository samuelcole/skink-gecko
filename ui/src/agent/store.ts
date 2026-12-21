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
   * `useSyncExternalStore` wants for its `subscribe` argument. Attaches
   * this store to the client's pushes on the first subscriber and detaches
   * on the last unsubscribe, so a store nobody is watching costs nothing
   * and isn't silently folding pushes into a view no one reads. */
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
  /** `reset()` followed by `client.loadSession`, as one call: the reset
   * can't be forgotten, because there's no separate step to forget. */
  load(params: Omit<LoadSessionParams, "sessionId">): Promise<unknown>;
  /** Stop following the connection's pushes for this session, for good:
   * unlike letting every subscriber unsubscribe (which just detaches
   * until the next one), a disposed store ignores a later `subscribe()`
   * too, rather than quietly re-attaching. */
  dispose(): void;
}

export function createTaskStore(sessionId: string, client: AcpClient): TaskStore {
  let view = initialTaskView();
  let disposed = false;
  const listeners = new Set<() => void>();
  let offUpdate: Unsubscribe | undefined;
  let offTask: Unsubscribe | undefined;

  function attach(): void {
    if (offUpdate) return;
    offUpdate = client.onSessionUpdate(onUpdate);
    offTask = client.onTask(onTask);
  }

  function detach(): void {
    offUpdate?.();
    offTask?.();
    offUpdate = undefined;
    offTask = undefined;
  }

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
    if (sid !== sessionId) return;
    view = reduceTask(view, { kind: "update", update });
    notify();
  }

  function onTask(sid: string, task: TaskNotification): void {
    if (sid !== sessionId) return;
    view = reduceTask(view, { kind: "task", task });
    notify();
  }

  function doReset(): void {
    view = initialTaskView();
    notify();
  }

  return {
    subscribe(listener) {
      // A disposed store is done for good: subscribing to it again must
      // not re-attach to the connection (dispose() is a one-way "stop
      // following this session", not just "nobody's listening right
      // now" — lazy attach/detach is about the latter).
      if (disposed) return () => {};
      listeners.add(listener);
      attach();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) detach();
      };
    },
    getSnapshot() {
      return view;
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
      detach();
      listeners.clear();
    },
  };
}
