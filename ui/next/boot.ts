/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The shell's own connection sequence, from an already-connected
// SkinkWireClient through to a ready TaskStore, and the link-request
// arm/re-arm loop. No DOM or chrome dependency, so it's testable under
// Node against a fake InProcessHost (boot.test.ts).

import type { SkinkWireClient } from "../src/wire/client.ts";
import { AcpClient, type PermissionRequest, type PromptResult, type Unsubscribe } from "../src/agent/connection.ts";
import { createChannelTransport, type ChannelTransport } from "../src/agent/channelTransport.ts";
import { createTaskStore, type TaskStore } from "../src/agent/store.ts";

export type ConnectionPhase = "connecting" | "ready" | "unavailable" | "closed";

export interface BootSession {
  client: AcpClient;
  store: TaskStore;
  sessionId: string;
}

export interface BootCallbacks {
  /** Called once immediately (with "connecting"), then on every later
   * phase change. A failure anywhere in the sequence below carries a
   * readable `message` with "unavailable"; nothing else ever does. */
  onPhase(phase: ConnectionPhase, message?: string): void;
  /** Called exactly once, the moment the phase first becomes "ready". */
  onSession(session: BootSession): void;
  /** Every `session/request_permission` the agent sends while connected,
   * forwarded verbatim. */
  onPermissionRequest(request: PermissionRequest): void;
  /** Every link the host pushes once armed. */
  onIncomingLink(url: string): void;
}

export interface BootHandle {
  /** Stops following the agent channel and the task store, and the
   * link-arming subscription. Idempotent. */
  dispose(): void;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === "string" ? message : String(error);
}

/**
 * Drives the shell's agent connection and link arming. `cwd` is
 * `config.GOOSE_WORKING_DIR`, already read by the caller.
 *
 * Returns a handle synchronously, usable even before the sequence below
 * settles (an unload right after boot() still has something to dispose).
 */
export function boot(wire: SkinkWireClient, cwd: string, callbacks: BootCallbacks): BootHandle {
  let disposed = false;
  let phase: ConnectionPhase = "connecting";
  let store: TaskStore | undefined;
  let transport: ChannelTransport | undefined;
  let stopPermission: Unsubscribe | undefined;

  function setPhase(next: ConnectionPhase, message?: string): void {
    if (disposed) return;
    phase = next;
    callbacks.onPhase(next, message);
  }

  // A plain function call, rather than reading `phase` directly, so
  // TypeScript doesn't narrow it to whatever literal it was last assigned
  // in this same function's own textual flow — `phase` is also reassigned
  // from the `onClose` callback below, on its own schedule.
  function currentPhase(): ConnectionPhase {
    return phase;
  }

  // Links are independent of the agent channel: a link the user opened
  // must still surface even while the agent is unavailable.
  const stopIncoming = wire.links.onIncomingLink(url => {
    if (disposed) return;
    callbacks.onIncomingLink(url);
    wire.links.requestNext().catch(() => {});
  });

  // Called exactly once, from the async sequence's own `finally` below:
  // whichever of "ready" or "unavailable" it settles on, the first link
  // request is armed right after, never before (so it can't race the
  // channel's own setup) and never more than once.
  function armLinks(): void {
    if (disposed) return;
    wire.links.requestNext().catch(() => {});
  }

  callbacks.onPhase(phase);

  const channel = wire.openAgentChannel();
  transport = createChannelTransport(channel);
  const client = new AcpClient(transport);
  stopPermission = client.onPermissionRequest(request => {
    if (!disposed) callbacks.onPermissionRequest(request);
  });

  transport.onClose(() => {
    // A close before "ready" is already covered by `opened` rejecting
    // below, which the catch turns into "unavailable" — only a close
    // *after* reaching "ready" is its own phase.
    if (currentPhase() === "ready") setPhase("closed");
  });

  (async () => {
    try {
      await transport!.opened;
      await client.initialize();
      const { sessionId } = await client.newSession({ cwd, mcpServers: [] });
      if (disposed) return;
      store = createTaskStore(sessionId, client);
      setPhase("ready");
      if (!disposed) callbacks.onSession({ client, store, sessionId });
    } catch (error) {
      // `phase` can already be "closed" if the transport's own close push
      // raced this rejection; that phase change already carried no
      // message, and must not be overwritten.
      if (currentPhase() !== "closed") {
        setPhase("unavailable", errorMessage(error));
        // initialize/newSession can fail after the channel itself opened;
        // closing it here (idempotent if it's already closed) stops the
        // agent process instead of leaving it running unobserved.
        transport?.close();
      }
    } finally {
      armLinks();
    }
  })();

  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      stopIncoming();
      stopPermission?.();
      transport?.close();
      store?.dispose();
    },
  };
}

/** A composer send, as one step: wraps `client.prompt` with the exact
 * `TextContent[]` shape the wire needs, and turns a rejection into a
 * readable message instead of a thrown error — so the caller (the
 * Composer component) only has to decide what to do with the outcome
 * (clear the draft, or keep it and show the message), with no
 * DOM-dependent logic of its own to test. */
export type SendOutcome = { ok: true; result: PromptResult } | { ok: false; message: string };

export async function sendMessage(client: AcpClient, sessionId: string, text: string): Promise<SendOutcome> {
  try {
    const result = await client.prompt({ sessionId, prompt: [{ type: "text", text }] });
    return { ok: true, result };
  } catch (error) {
    return { ok: false, message: errorMessage(error) };
  }
}
