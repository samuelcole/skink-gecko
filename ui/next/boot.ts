/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The shell's own connection sequence, from an already-connected
// SkinkWireClient through to a ready AcpClient, and the link-request
// arm/re-arm loop. No DOM or chrome dependency, so it's testable under
// Node against a fake InProcessHost (boot.test.ts).

import { SkinkWireError, type SkinkWireClient } from "../src/wire/client.ts";
import { AcpClient, readModelState, readSeveralTasks, type ModelState, type PermissionRequest, type Unsubscribe } from "../src/agent/connection.ts";
import { createChannelTransport, type ChannelTransport } from "../src/agent/channelTransport.ts";
import type { SignIn } from "./choice.ts";

export type ConnectionPhase = "connecting" | "ready" | "unavailable" | "closed";

export interface BootCallbacks {
  /** Called once immediately (with "connecting"), then on every later
   * phase change. "unavailable" carries a readable `message` only when
   * opening the channel was refused with one (SkinkUIHost's own words, for
   * something the person can act on); an initialize failure or any other
   * transport trouble carries none, leaving shell.tsx's own CANT_START.
   * `helps` comes with it when signing in again, only choosing that provider
   * here, or only trying again, is what helps. */
  onPhase(phase: ConnectionPhase, message?: string, helps?: SignIn | "tryAgain"): void;
  /** Called exactly once, the moment the phase first becomes "ready", with
   * the channel's number and the model's own starting state (read from `initialize`'s result; never
   * waited on — "ready" here means the agent, not the model), and whether the
   * agent takes several tasks at once. */
  onReady(client: AcpClient, model: ModelState, channel: number, severalTasks: boolean): void;
  /** Every `_skink/model` push the agent sends once it's ready, in arrival
   * order, starting after the one `onReady` already carried. */
  onModelState(state: ModelState): void;
  /** Every `session/request_permission` the agent sends while connected,
   * forwarded verbatim. */
  onPermissionRequest(request: PermissionRequest): void;
  /** Every link the host pushes once armed. */
  onIncomingLink(url: string): void;
}

export interface BootHandle {
  /** Stops following the agent channel, and the
   * link-arming subscription. Idempotent. */
  dispose(): void;
}

/**
 * Drives the shell's agent connection and link arming. It starts no chat:
 * each item on the list gets its own when it runs (./list.ts).
 *
 * Returns a handle synchronously, usable even before the sequence below
 * settles (an unload right after boot() still has something to dispose).
 */
export function boot(wire: SkinkWireClient, callbacks: BootCallbacks): BootHandle {
  let disposed = false;
  let phase: ConnectionPhase = "connecting";
  let transport: ChannelTransport | undefined;
  let stopPermission: Unsubscribe | undefined;
  let stopModel: Unsubscribe | undefined;

  // Pushed before "open" is refused, so it's here by then.
  let helps: SignIn | "tryAgain" | undefined;
  const stopSignIn = wire.providers.onSignInNeeded((place, server, yes) => {
    helps = yes ? { place, server, yes } : { place, server };
  });
  const stopAlreadyOpen = wire.providers.onAlreadyOpen(() => {
    helps = "tryAgain";
  });

  function setPhase(next: ConnectionPhase, message?: string): void {
    if (disposed) return;
    phase = next;
    if (next === "unavailable" && helps) callbacks.onPhase(next, message, helps);
    else callbacks.onPhase(next, message);
  }

  // A plain function call, rather than reading `phase` directly, so
  // TypeScript doesn't narrow it to whatever literal it was last assigned
  // in this same function's own textual flow — `phase` is also reassigned
  // from the `onClose` callback below, on its own schedule.
  function currentPhase(): ConnectionPhase {
    return phase;
  }

  // Links don't wait for the agent: one opens at once, whether the agent is
  // starting, stuck or unavailable.
  const stopIncoming = wire.links.onIncomingLink(url => {
    if (disposed) return;
    callbacks.onIncomingLink(url);
    wire.links.requestNext().catch(() => {});
  });

  wire.links.requestNext().catch(() => {});

  callbacks.onPhase(phase);

  const channel = wire.openAgentChannel();
  transport = createChannelTransport(channel);
  const client = new AcpClient(transport);
  stopPermission = client.onPermissionRequest(request => {
    if (!disposed) callbacks.onPermissionRequest(request);
  });
  // Subscribed before `initialize`, so a fast-failing load can't be missed;
  // `latestModel` keeps it from also replaying through `onModelState`.
  let latestModel: ModelState | null = null;
  let readyModelCaptured = false;
  stopModel = client.onModelState(state => {
    latestModel = state;
    if (readyModelCaptured && !disposed) callbacks.onModelState(state);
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
      const result = await client.initialize();
      if (disposed) return;
      setPhase("ready");
      if (disposed) return;
      readyModelCaptured = true;
      callbacks.onReady(client, latestModel ?? readModelState(result), channel.id, readSeveralTasks(result));
    } catch (error) {
      // `phase` can already be "closed" if the transport's own close push
      // raced this rejection; that phase change already carried no
      // message, and must not be overwritten.
      if (currentPhase() !== "closed") {
        // Only a SkinkWireError is the host's own answer to "open" itself
        // (channelTransport's `opened` rejects with whatever `channel.open()`
        // rejects with, and that request is the only thing on this path
        // that goes through SkinkWireClient at all): an initialize failure,
        // or the transport's own synthetic close/refuse, is never one, and
        // neither carries a message meant for the person to read.
        const message = error instanceof SkinkWireError && error.message ? error.message : undefined;
        setPhase("unavailable", message);
        // initialize can fail after the channel itself opened;
        // closing it here (idempotent if it's already closed) stops the
        // agent process instead of leaving it running unobserved.
        transport?.close();
      }
    }
  })();

  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      stopIncoming();
      stopSignIn();
      stopAlreadyOpen();
      stopPermission?.();
      stopModel?.();
      transport?.close();
    },
  };
}
