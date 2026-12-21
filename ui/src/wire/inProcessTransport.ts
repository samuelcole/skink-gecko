/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The transport for the new UI's shell (behind skink.ui.next): it reaches
// SkinkUIHost (src/browser/actors/SkinkUIHost.sys.mjs) directly, in-process
// — no JSWindowActor, no message manager, no process boundary — but still
// turns every request into exactly the {id, action, args} / {id, result} /
// {id, error} shape createDomTransport's SkinkRequest/SkinkResponse events
// carry, and a pushed host message into the same {pane, args} /
// {channel, type, text} shape, round-tripped through JSON exactly as the
// DOM transport's real events do. SkinkWireClient (./client.ts) only ever
// talks to a WireTransport, so the shell runs the identical typed client
// the old skink.xhtml's content document does, over this transport instead.

import type { Unsubscribe, WireTransport } from "./client.ts";

/** What createInProcessTransport needs from the host side: SkinkUIHost's
 * `connect(window)` return value (src/browser/actors/SkinkUIHost.sys.mjs),
 * or a fake one in a test. `request` answers one call; `subscribe` delivers
 * every message the host pushes on its own (a pane event, an agent-socket
 * message, …) until its returned Unsubscribe is called. */
export interface InProcessHost {
  request(action: string, args: unknown[]): Promise<unknown>;
  subscribe(deliver: (message: unknown) => void): Unsubscribe;
}

interface RawRequest {
  id: number;
  action: string;
  args: unknown[];
}

function isRawRequest(value: unknown): value is RawRequest {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as RawRequest).id === "number" &&
    typeof (value as RawRequest).action === "string" &&
    Array.isArray((value as RawRequest).args)
  );
}

export function createInProcessTransport(host: InProcessHost): WireTransport {
  const responseHandlers = new Set<(detail: string) => void>();

  function deliver(message: unknown): void {
    const detail = JSON.stringify(message);
    // Iterate a copy: a handler added or removed while this delivery is
    // running (the same guarantee createDomTransport gets for free from a
    // real EventTarget's own dispatch) must not see a stale listener set.
    for (const handler of [...responseHandlers]) handler(detail);
  }

  host.subscribe(deliver);

  return {
    dispatchRequest(detail) {
      let request: unknown;
      try {
        request = JSON.parse(detail);
      } catch {
        return;
      }
      if (!isRawRequest(request)) return;
      const { id, action, args } = request;
      host.request(action, args).then(
        result => deliver({ id, result }),
        error => deliver({ id, error: error instanceof Error ? error.message : String(error) }),
      );
    },
    onResponse(handler) {
      responseHandlers.add(handler);
      return () => {
        responseHandlers.delete(handler);
      };
    },
  };
}
