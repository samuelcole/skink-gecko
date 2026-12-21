/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A typed ACP (Agent Client Protocol) client over JSON-RPC 2.0, one message
// per line. Holds no persistent state of its own: pending request ids are
// forgotten once answered, and a permission request is forgotten once this
// client answers it or the connection closes. The task's own state (what a
// reconnect must rebuild) lives in ./task.ts and ./store.ts, built from the
// messages this class delivers; this file only knows the wire shape.
//
// No DOM or Node dependency: this class talks only to the LineTransport
// interface below, so the real transport (eventually the existing agent
// socket in ui/src/wire/client.ts, which already carries raw ACP JSON-RPC
// lines) and a test's stdio transport are interchangeable.

export type Unsubscribe = () => void;

/** The minimum a transport must do: send one line out, and deliver each
 * line that arrives to every current subscriber. */
export interface LineTransport {
  send(line: string): void;
  onLine(handler: (line: string) => void): Unsubscribe;
  close(): void;
}

// ---------------------------------------------------------------------
// Wire shapes, exactly as the agent brief fixes them.
// ---------------------------------------------------------------------

export interface TextContent {
  type: "text";
  text: string;
}

export interface NewSessionParams {
  cwd: string;
  mcpServers: unknown[];
}
export interface NewSessionResult {
  sessionId: string;
}

export interface LoadSessionParams {
  sessionId: string;
  cwd: string;
  mcpServers: unknown[];
}

export interface PromptParams {
  sessionId: string;
  prompt: TextContent[];
}
export interface PromptResult {
  stopReason: string;
}

/** The outcome a `tool_call_update`'s `_meta.skink.permission` can carry. */
export type PermissionOutcome = "allowed" | "denied" | "expired" | "cancelled";

/** One `session/update` push's `update` field. Fields this client doesn't
 * use (a `tool_call_update`'s `content`, anything else the agent adds) are
 * still accepted here — unused, never invented — so an unrecognized extra
 * field can't make parsing fail. */
export type SessionUpdate =
  | { sessionUpdate: "user_message_chunk"; content: TextContent }
  | { sessionUpdate: "agent_message_chunk"; content: TextContent }
  | {
      sessionUpdate: "tool_call";
      toolCallId: string;
      title: string;
      kind: string;
      status: string;
      rawInput?: unknown;
    }
  | {
      sessionUpdate: "tool_call_update";
      toolCallId: string;
      status: string;
      content?: unknown;
      _meta?: { skink?: { permission?: PermissionOutcome } };
    };

export type TaskStatus = "idle" | "running" | "waiting" | "cancelled" | "failed";

export interface TaskWaiting {
  requestId: string;
  toolCallId: string;
  title: string;
}

/** A `_skink/task` push's `task` field. */
export interface TaskNotification {
  identifier: string;
  status: TaskStatus;
  stopReason?: string;
  waiting?: TaskWaiting;
}

export interface PermissionOption {
  optionId: string;
  [key: string]: unknown;
}

/** A `session/request_permission` request from the agent, normalized:
 * `requestId` is this request's own JSON-RPC id, turned into a string so it
 * can key a map and travel through a view without caring whether the wire
 * used a number or a string for it. The same `requestId` comes back on a
 * `_skink/task` push's `waiting.requestId` while this request is open,
 * including when the agent re-sends it after a `session/load` replay. */
export interface PermissionRequest {
  requestId: string;
  sessionId: string;
  toolCall: unknown;
  options: PermissionOption[];
}

/** `skink/preferences` read with `{}`. Most fields are the agent's own
 * concern and stay `unknown` rather than invented. */
export interface PreferencesSnapshot {
  version: unknown;
  revision: number;
  identifier: unknown;
  rev: unknown;
  updated_at: unknown;
  values: unknown;
}

export class AcpError extends Error {}

type JsonRpcId = number | string;

interface PendingOutgoing {
  resolve(value: unknown): void;
  reject(error: unknown): void;
}

function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === "string" ? message : JSON.stringify(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * One ACP connection. Every typed method either sends a JSON-RPC request
 * and resolves with its `result` (rejecting with an `AcpError` on `error`),
 * or — for `cancel` and `answerPermission` — sends a one-way message with
 * nothing to await, matching the brief's wire shapes exactly.
 */
export class AcpClient {
  #transport: LineTransport;
  #nextId = 0;
  #pendingOutgoing = new Map<number, PendingOutgoing>();
  // The JSON-RPC id the agent used for a still-open `session/request_permission`
  // request, keyed by its string form (`PermissionRequest.requestId`), so
  // `answerPermission` can echo the exact id type (number or string) back.
  #pendingIncoming = new Map<string, JsonRpcId>();
  #stopListening: Unsubscribe;
  #updateHandlers = new Set<(sessionId: string, update: SessionUpdate) => void>();
  #taskHandlers = new Set<(sessionId: string, task: TaskNotification) => void>();
  #permissionHandlers = new Set<(request: PermissionRequest) => void>();

  constructor(transport: LineTransport) {
    this.#transport = transport;
    this.#stopListening = transport.onLine(line => this.#handleLine(line));
  }

  /** Stop listening for lines. Pending requests are left unresolved;
   * a caller that owns the transport's lifetime should already have
   * reacted to its close before calling this. */
  dispose(): void {
    this.#stopListening();
  }

  /** Every `session/update` push, for every session. */
  onSessionUpdate(handler: (sessionId: string, update: SessionUpdate) => void): Unsubscribe {
    this.#updateHandlers.add(handler);
    return () => {
      this.#updateHandlers.delete(handler);
    };
  }

  /** Every `_skink/task` push, for every session. */
  onTask(handler: (sessionId: string, task: TaskNotification) => void): Unsubscribe {
    this.#taskHandlers.add(handler);
    return () => {
      this.#taskHandlers.delete(handler);
    };
  }

  /** Every `session/request_permission` request from the agent, including a
   * re-sent one with a `requestId` already seen (a mid-turn `session/load`
   * replay re-sends it with the same underlying JSON-RPC id). */
  onPermissionRequest(handler: (request: PermissionRequest) => void): Unsubscribe {
    this.#permissionHandlers.add(handler);
    return () => {
      this.#permissionHandlers.delete(handler);
    };
  }

  #send(method: string, params?: unknown): number {
    const id = ++this.#nextId;
    this.#transport.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    return id;
  }

  #request<T>(method: string, params?: unknown): Promise<T> {
    const id = this.#send(method, params);
    return new Promise<T>((resolve, reject) => {
      this.#pendingOutgoing.set(id, { resolve: resolve as (value: unknown) => void, reject });
    });
  }

  #notify(method: string, params?: unknown): void {
    this.#transport.send(JSON.stringify({ jsonrpc: "2.0", method, params }));
  }

  initialize(params?: unknown): Promise<unknown> {
    return this.#request("initialize", params ?? {});
  }

  newSession(params: NewSessionParams): Promise<NewSessionResult> {
    return this.#request("session/new", params);
  }

  /** Resolves once the agent has finished replaying this session's log as
   * `session/update` pushes (and, for a mid-turn session, re-sent the
   * pending permission request) — see the brief's wire format. */
  loadSession(params: LoadSessionParams): Promise<unknown> {
    return this.#request("session/load", params);
  }

  prompt(params: PromptParams): Promise<PromptResult> {
    return this.#request("session/prompt", params);
  }

  /** `session/cancel` is a notification: the agent answers by ending the
   * turn through the ordinary `session/update`/`_skink/task` pushes and the
   * outstanding `prompt()` call's own result, not by a reply to this. */
  cancel(sessionId: string): void {
    this.#notify("session/cancel", { sessionId });
  }

  listSessions(): Promise<unknown> {
    return this.#request("session/list");
  }

  deleteSession(sessionId: string): Promise<unknown> {
    return this.#request("session/delete", { sessionId });
  }

  /** Answer an open `session/request_permission` request by its normalized
   * `requestId`. A stale or already-answered id (the UI acted on a view
   * that's since moved on) is a silent no-op, not an error: there is no
   * live JSON-RPC request left to answer. */
  answerPermission(requestId: string, allow: boolean): void {
    const id = this.#pendingIncoming.get(requestId);
    if (id === undefined) return;
    this.#pendingIncoming.delete(requestId);
    this.#transport.send(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        result: { outcome: { outcome: "selected", optionId: allow ? "allow" : "deny" } },
      }),
    );
  }

  readPreferences(): Promise<PreferencesSnapshot> {
    return this.#request("skink/preferences", {});
  }

  replacePreferences(revision: number, values: unknown): Promise<{ revision: number }> {
    return this.#request("skink/preferences", { revision, values });
  }

  #handleLine(line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(message)) return;

    if (typeof message.method === "string" && "id" in message) {
      this.#handleIncomingRequest(message.id as JsonRpcId, message.method, message.params);
      return;
    }
    if (typeof message.method === "string") {
      this.#handleNotification(message.method, message.params);
      return;
    }
    if ("id" in message) {
      const id = message.id;
      if (typeof id !== "number") return;
      const pending = this.#pendingOutgoing.get(id);
      if (!pending) return;
      this.#pendingOutgoing.delete(id);
      if ("error" in message) pending.reject(new AcpError(errorMessage(message.error)));
      else pending.resolve(message.result);
    }
  }

  #handleIncomingRequest(id: JsonRpcId, method: string, params: unknown): void {
    // The only agent-to-client request the brief defines.
    if (method !== "session/request_permission") return;
    if (!isRecord(params)) return;
    const { sessionId, toolCall, options } = params;
    if (typeof sessionId !== "string" || !Array.isArray(options)) return;
    const requestId = String(id);
    this.#pendingIncoming.set(requestId, id);
    const request: PermissionRequest = { requestId, sessionId, toolCall, options: options as PermissionOption[] };
    for (const handler of [...this.#permissionHandlers]) handler(request);
  }

  #handleNotification(method: string, params: unknown): void {
    if (!isRecord(params)) return;
    if (method === "session/update") {
      const { sessionId, update } = params;
      if (typeof sessionId !== "string" || !isRecord(update)) return;
      for (const handler of [...this.#updateHandlers]) handler(sessionId, update as unknown as SessionUpdate);
      return;
    }
    if (method === "_skink/task") {
      const { sessionId, task } = params;
      if (typeof sessionId !== "string" || !isRecord(task)) return;
      for (const handler of [...this.#taskHandlers]) handler(sessionId, task as unknown as TaskNotification);
    }
  }
}
