/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A LineTransport over one agent channel (SkinkWireClient.openAgentChannel),
// so AcpClient can run over the agent socket Gecko holds for the shell.
// No DOM or Node dependency, and no storage.

import type { SkinkWireClient } from "../wire/client.ts";
import type { LineTransport } from "./connection.ts";

export type AgentChannel = ReturnType<SkinkWireClient["openAgentChannel"]>;

export interface ChannelTransport extends LineTransport {
  /** Resolves on the channel's "open" push. Rejects if open() fails, if the
   * channel closes or errors first, or if the "open" push refuses (false). */
  opened: Promise<void>;
}

declare const reportError: ((error: unknown) => void) | undefined;

function reportOrLog(error: unknown): void {
  if (typeof reportError === "function") reportError(error);
  else console.error(error);
}

function asError(reason: unknown): Error {
  if (reason instanceof Error) return reason;
  const message = (reason as { message?: unknown } | null)?.message;
  return new Error(typeof message === "string" ? message : String(reason));
}

export function createChannelTransport(channel: AgentChannel): ChannelTransport {
  const lineHandlers = new Set<(line: string) => void>();
  const closeHandlers = new Set<() => void>();
  let closed = false;

  let resolveOpened!: () => void;
  let rejectOpened!: (error: Error) => void;
  const opened = new Promise<void>((resolve, reject) => {
    resolveOpened = resolve;
    rejectOpened = reject;
  });
  opened.catch(() => {});

  function runCloseHandler(handler: () => void): void {
    try {
      handler();
    } catch (error) {
      reportOrLog(error);
    }
  }

  function notifyClose(reason = new Error("the agent channel closed before it opened")): void {
    if (closed) return;
    closed = true;
    // A no-op once opened has resolved.
    rejectOpened(reason);
    for (const handler of [...closeHandlers]) runCloseHandler(handler);
  }

  channel.onMessage((type, text) => {
    if (type === "open") {
      if (text === false) notifyClose(new Error("the agent refused the channel"));
      else resolveOpened();
    } else if (type === "message") {
      if (typeof text !== "string") return;
      for (const handler of [...lineHandlers]) {
        try {
          handler(text);
        } catch (error) {
          reportOrLog(error);
        }
      }
    } else {
      notifyClose();
    }
  });

  channel.open().catch(reason => notifyClose(asError(reason)));

  return {
    opened,
    send(line) {
      if (closed) return;
      channel.send(line).catch(() => {
        // The agent may still be running; don't leave it with no one listening.
        channel.close().catch(() => {});
        notifyClose();
      });
    },
    onLine(handler) {
      lineHandlers.add(handler);
      return () => {
        lineHandlers.delete(handler);
      };
    },
    onClose(handler) {
      closeHandlers.add(handler);
      // Already closed: the handler is still owed its one call, just not synchronously.
      if (closed) {
        queueMicrotask(() => {
          if (closeHandlers.delete(handler)) runCloseHandler(handler);
        });
      }
      return () => {
        closeHandlers.delete(handler);
      };
    },
    close() {
      if (closed) return;
      channel.close().catch(() => {});
      notifyClose();
    },
  };
}
