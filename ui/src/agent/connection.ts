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

declare const reportError: ((error: unknown) => void) | undefined;

/** `reportError` is the DOM's own "report, don't throw, and don't stop
 * whoever's dispatching" primitive; it isn't defined running under Node's
 * test runner, so fall back to `console.error` there. One throwing handler
 * must not stop a push from reaching the rest, or stop this class's own
 * dispatch loop. */
function reportOrLog(error: unknown): void {
  if (typeof reportError === "function") reportError(error);
  else console.error(error);
}

/** The minimum a transport must do: send one line out, deliver each line
 * that arrives to every current subscriber, and say when the underlying
 * connection has gone away — whether this side asked it to (closing a
 * socket, ending a child process's stdin) or the other side did. */
export interface LineTransport {
  send(line: string): void;
  onLine(handler: (line: string) => void): Unsubscribe;
  onClose(handler: () => void): Unsubscribe;
  close(): void;
}

// ---------------------------------------------------------------------
// Wire shapes, exactly as the agent brief fixes them.
// ---------------------------------------------------------------------

export interface TextContent {
  type: "text";
  text: string;
}

/** A `session/update` message chunk's own `content`. Loosened from
 * `TextContent`: the agent may carry a content kind this client doesn't
 * act on (see ./task.ts's reducer, which folds only `type === "text"` and
 * ignores the rest), and a push with some *other* well-formed content kind
 * is not malformed just because it isn't text. */
export interface ChunkContent {
  type: string;
  text?: string;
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
  /** Try again, never inferred from matching text. */
  retry?: boolean;
  sessionId: string;
  prompt: TextContent[];
  /** True only if the person typed all of it here. Memory is looked up and
   * saved only for these; anything else may carry a page's words. */
  typed?: boolean;
  /** This window heard them say it just now, as a command. Never kept. */
  spoken?: true;
  /** The person handed the page back, by pressing a button: the prompt isn't
   * words of theirs, and the conversation shows none for it. */
  handBack?: boolean;
  /** Written instead of answering the task's question, so it goes ahead of
   * tasks that wait for the AI. */
  reply?: boolean;
  /** The same button, with a page open and nothing to go on with. The host puts
   * the page's text in place of the prompt. */
  look?: boolean;
  /** The number of the model that was chosen when this was sent. */
  choice?: number;
}
export interface PromptResult {
  stopReason: string;
  /** `notSent`: stopped before the browser passed it to the agent. */
  _meta?: { skink?: { notSent?: boolean } };
}

export interface HandBack {
  page?: string;
  /** What Skink is doing once the page is handed back, before any step of it. */
  doing?: string;
}

/** The outcome a `tool_call_update`'s `_meta.skink.permission` can carry. */
export type PermissionOutcome = "allowed" | "denied" | "replied" | "expired" | "cancelled";

/** One thing done within a call that does several, in the agent's words.
 * `status` is "completed", "failed" or "skipped". */
export interface StepPart {
  text: string;
  status: string;
}

/** The words `webpane_point` marked, read from the live page, never from the
 * model. `url` is absent for an address the agent doesn't keep, and `site` for
 * one it can't name. */
export interface Passage {
  text: string;
  site?: string;
  url?: string;
}

/** One `session/update` push's `update` field. Fields this client doesn't
 * use (a `tool_call_update`'s `content`, anything else the agent adds) are
 * still accepted here — unused, never invented — so an unrecognized extra
 * field can't make parsing fail. `tool_call_update`'s `status` is optional:
 * a partial update may carry only `content` or `_meta`, leaving a tool
 * call's existing status alone (see ./task.ts). */
export type SessionUpdate =
  | {
      sessionUpdate: "user_message_chunk";
      content: ChunkContent;
      /** `typed`: the person typed these words, as this window said when it sent them. */
      _meta?: { skink?: { typed?: boolean; retry?: boolean } };
    }
  | {
      sessionUpdate: "agent_message_chunk";
      content: ChunkContent;
      /** On the end of an answer that left a step because the person had the
       * page: there's something to go on with once it's handed back. `page` is
       * the site it was on, as a tool's name has it, for a step that needs it.
       * `goOn`: the answer was cut short, with part of it above. */
      _meta?: { skink?: { handBack?: HandBack; goOn?: boolean } };
    }
  | {
      sessionUpdate: "tool_call";
      toolCallId: string;
      title: string;
      kind: string;
      status: string;
      rawInput?: unknown;
      _meta?: { skink?: { step?: string; left?: boolean } };
    }
  | {
      sessionUpdate: "tool_call_update";
      toolCallId: string;
      status?: string;
      content?: unknown;
      _meta?: { skink?: { permission?: PermissionOutcome; step?: string; left?: boolean; steps?: StepPart[]; passage?: Passage } };
    };

/** "queued": it has a turn, which waits for the AI while others use it. */
export type TaskStatus = "idle" | "queued" | "running" | "waiting" | "cancelled" | "failed";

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
  /** Set by the browser from this turn's route, independently of the default. */
  provider?: "Local" | "ChatGPT" | "Otari";
}

export interface PermissionOption {
  optionId: string;
  [key: string]: unknown;
}

/** Why the local model failed to load. */
export type ModelFailureReason = "memory" | "model_missing" | "load_failed";

/** The agent's own background-load state, read once from `initialize`'s
 * `_meta.skink.model` (see `readModelState`) and again from every later
 * `_skink/model` push, applied in arrival order (./boot.ts). Only `state`
 * drives anything here (./list.ts): a failed load still reaches the agent,
 * which retries and fails in-band on its own `session/prompt`. */
export interface ModelState {
  state: "loading" | "ready" | "failed";
  reason?: ModelFailureReason;
  required?: number;
  available?: number;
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

/** `skink/preferences` read with `{}`, and what a replace returns: the
 * agent's own `{revision, identifier, updated_at, values}` — `identifier`
 * is minted once and kept for every later revision, `values` stays
 * `unknown` since its own shape is this client's caller's concern, not
 * this one's. */
export interface PreferencesSnapshot {
  revision: number;
  identifier: string;
  updated_at: string;
  values: unknown;
}

/** One thing on the person's to-do list (`skink/items`), as the agent keeps
 * it. `sessionId` names the chat that ran it, if one did; `status` and
 * `result` are read from that chat each time, never stored in the list. */
export interface Item {
  identifier: string;
  created_at: string;
  updated_at: string;
  state: "open" | "done" | "archived";
  text?: string;
  /** The person typed the text. Absent if that isn't known. */
  typed?: boolean;
  url?: string;
  parent?: string;
  finished_at?: string;
  sessionId?: string;
  taskIdentifier?: string;
  status?: TaskStatus;
  stopReason?: { provider: "ChatGPT" | "Otari"; reason: "signed_out" | "key_refused" | "sign_in_changed" };
  result?: string;
  /** From `findItems`: who said the words it was found by, and a few of
   * them. Missing when its own name has them. */
  match?: { role: "user" | "assistant"; text: string };
}

export type ItemChange = Partial<Pick<Item, "text" | "url" | "state" | "sessionId">>;

/** What the person has typed and not sent: the box for a new item, and each
 * item's reply by its id. */
export interface UnsentWords {
  new: string;
  items: Record<string, string>;
}

/** Something Skink offers that isn't on the list (`skink/suggestions`).
 * Only the agent makes one; a client can accept or dismiss it. */
export interface Suggestion {
  identifier: string;
  source: string;
  created_at: string;
  text?: string;
  url?: string;
  reason?: string;
}

export class AcpError extends Error {
  /** The agent's own machine-readable `error.data.reason`, if it gave one. */
  reason: string | undefined;
  readonly provider?: "ChatGPT" | "Otari";
  readonly otariOrigin?: string;
  constructor(message: string, reason?: string, provider?: unknown, otariOrigin?: unknown) {
    super(message);
    this.reason = reason;
    if (provider === "ChatGPT" || provider === "Otari") this.provider = provider;
    if (provider === "Otari" && reason === "key_refused" && typeof otariOrigin === "string") this.otariOrigin = otariOrigin;
  }
}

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

function errorReason(error: unknown): string | undefined {
  const reason = (error as { data?: { reason?: unknown } } | null)?.data?.reason;
  return typeof reason === "string" ? reason : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isContentLike(value: unknown): value is ChunkContent {
  return isRecord(value) && typeof value.type === "string";
}

function isPermissionOption(value: unknown): value is PermissionOption {
  return isRecord(value) && typeof value.optionId === "string";
}

const TASK_STATUSES: ReadonlySet<string> = new Set<TaskStatus>(["idle", "queued", "running", "waiting", "cancelled", "failed"]);
const PERMISSION_OUTCOMES: ReadonlySet<string> = new Set<PermissionOutcome>([
  "allowed",
  "denied",
  "replied",
  "expired",
  "cancelled",
]);
const MODEL_LOAD_STATES: ReadonlySet<string> = new Set<ModelState["state"]>(["loading", "ready", "failed"]);
const MODEL_FAILURE_REASONS: ReadonlySet<string> = new Set<ModelFailureReason>(["memory", "model_missing", "load_failed"]);

function isTaskStatus(value: unknown): value is TaskStatus {
  return typeof value === "string" && TASK_STATUSES.has(value);
}

function isPermissionOutcome(value: unknown): value is PermissionOutcome {
  return typeof value === "string" && PERMISSION_OUTCOMES.has(value);
}

/** Only the shape: the host checks an address before it opens it. */
function isPassage(value: unknown): value is Passage {
  return isRecord(value) && typeof value.text === "string" &&
    (value.site === undefined || typeof value.site === "string") &&
    (value.url === undefined || typeof value.url === "string");
}

/** A tool call's own `_meta.skink`: `permission`, if present, must be one of
 * the outcomes the wire defines, `step` (what the call does, in plain words)
 * must be text, `steps` a list of what it has done so far, and `passage` the
 * words it marked. An answer's own may have `handBack` or `goOn`. Any may be
 * absent. */
function hasValidSkinkMeta(meta: unknown): boolean {
  if (meta === undefined) return true;
  if (!isRecord(meta)) return false;
  const skink = meta.skink;
  if (skink === undefined) return true;
  if (!isRecord(skink)) return false;
  return (
    (skink.permission === undefined || isPermissionOutcome(skink.permission)) &&
    (skink.step === undefined || typeof skink.step === "string") &&
    (skink.typed === undefined || typeof skink.typed === "boolean") &&
    (skink.retry === undefined || typeof skink.retry === "boolean") &&
    (skink.steps === undefined ||
      (Array.isArray(skink.steps) && skink.steps.every(part => isRecord(part) && typeof part.text === "string" && typeof part.status === "string"))) &&
    (skink.passage === undefined || isPassage(skink.passage)) &&
    (skink.goOn === undefined || typeof skink.goOn === "boolean") &&
    (skink.handBack === undefined ||
      (isRecord(skink.handBack) &&
        (skink.handBack.page === undefined || typeof skink.handBack.page === "string") &&
        (skink.handBack.doing === undefined || typeof skink.handBack.doing === "string")))
  );
}

/** The shape check a `session/update` push's own `update` field must pass
 * before this class dispatches it: every field this client reads for the
 * push's own `sessionUpdate` tag must be the type it's read as. A push
 * whose tag this client doesn't know, or whose known fields don't match —
 * such as an `agent_message_chunk` with no `content` at all — is
 * malformed: dropped, and counted, not dispatched. */
function isSessionUpdate(value: unknown): value is SessionUpdate {
  if (!isRecord(value)) return false;
  switch (value.sessionUpdate) {
    case "user_message_chunk":
    case "agent_message_chunk":
      return isContentLike(value.content) && hasValidSkinkMeta(value._meta);
    case "tool_call":
      return (
        typeof value.toolCallId === "string" &&
        typeof value.title === "string" &&
        typeof value.kind === "string" &&
        typeof value.status === "string" &&
        hasValidSkinkMeta(value._meta)
      );
    case "tool_call_update":
      return (
        typeof value.toolCallId === "string" &&
        (value.status === undefined || typeof value.status === "string") &&
        hasValidSkinkMeta(value._meta)
      );
    default:
      return false;
  }
}

/** The shape check a `_meta.skink.model` object or a `_skink/model` push's
 * own `params` must pass before this client reads it. */
function isModelState(value: unknown): value is ModelState {
  if (!isRecord(value)) return false;
  if (typeof value.state !== "string" || !MODEL_LOAD_STATES.has(value.state)) return false;
  if (value.reason !== undefined && (typeof value.reason !== "string" || !MODEL_FAILURE_REASONS.has(value.reason))) {
    return false;
  }
  if (value.required !== undefined && !Number.isSafeInteger(value.required)) return false;
  if (value.available !== undefined && !Number.isSafeInteger(value.available)) return false;
  return true;
}

/** `initialize`'s own result carries the agent's starting model state at
 * `_meta.skink.model`, read once, right after `initialize` resolves (see
 * ./boot.ts). Anything else — no `_meta` at all, a malformed `model` —
 * reads as `{state: "ready"}`, same as an agent that never mentions one. */
export function readModelState(initializeResult: unknown): ModelState {
  const meta = isRecord(initializeResult) ? (initializeResult as { _meta?: unknown })._meta : undefined;
  const skink = isRecord(meta) ? (meta as { skink?: unknown }).skink : undefined;
  const model = isRecord(skink) ? (skink as { model?: unknown }).model : undefined;
  return isModelState(model) ? model : { state: "ready" };
}

/** Whether the agent takes several tasks at once, from the same result. */
export function readSeveralTasks(initializeResult: unknown): boolean {
  return (initializeResult as { _meta?: { skink?: { severalTasks?: unknown } } } | null)?._meta?.skink?.severalTasks === true;
}

/** The shape check a `_skink/task` push's own `task` field must pass. */
function isTaskNotification(value: unknown): value is TaskNotification {
  if (!isRecord(value)) return false;
  if (typeof value.identifier !== "string" || !isTaskStatus(value.status)) return false;
  if (value.stopReason !== undefined && typeof value.stopReason !== "string") return false;
  if (value.waiting !== undefined) {
    if (!isRecord(value.waiting)) return false;
    const { requestId, toolCallId, title } = value.waiting;
    if (typeof requestId !== "string" || typeof toolCallId !== "string" || typeof title !== "string") return false;
  }
  return true;
}

/** `#pendingIncoming`'s own map key: the id's type folded in with its
 * value, not just `String(id)`, so a JSON-RPC request keyed by the number
 * `100` and one keyed by the string `"100"` — open at once — don't
 * overwrite each other. The public, caller-facing `requestId` stays
 * `String(id)` (see `PermissionRequest`): it has to match whatever a
 * `_skink/task` push's own `waiting.requestId` carries, which is already
 * just the agent's plain string, with no type tag of its own to match. */
function pendingKey(id: JsonRpcId): string {
  return `${typeof id}:${JSON.stringify(id)}`;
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
  #closed = false;
  #droppedCount = 0;
  #pendingOutgoing = new Map<number, PendingOutgoing>();
  // Keyed by pendingKey(id) — see that function's own comment.
  #pendingIncoming = new Map<string, JsonRpcId>();
  #stopListening: Unsubscribe;
  #stopClosing: Unsubscribe;
  #updateHandlers = new Set<(sessionId: string, update: SessionUpdate) => void>();
  #taskHandlers = new Set<(sessionId: string, task: TaskNotification) => void>();
  #permissionHandlers = new Set<(request: PermissionRequest) => void>();
  #modelHandlers = new Set<(state: ModelState) => void>();

  constructor(transport: LineTransport) {
    this.#transport = transport;
    this.#stopListening = transport.onLine(line => this.#handleLine(line));
    this.#stopClosing = transport.onClose(() => this.#teardown());
  }

  /** A `session/update` or `_skink/task` push whose own shape didn't match
   * what this client reads from it — dropped rather than dispatched. */
  get droppedMessageCount(): number {
    return this.#droppedCount;
  }

  /** Stop listening for lines and for the transport's own close, and tear
   * down exactly as a transport close does (see `#teardown`). A caller
   * that owns the transport's lifetime still closes it itself; this only
   * stops this client reacting to it. Safe to call more than once. */
  dispose(): void {
    this.#teardown();
    this.#stopListening();
    this.#stopClosing();
  }

  /** Shared by a transport's own close notification and `dispose()`:
   * reject every request still waiting on a reply, forget every permission
   * request still open (there is no connection left to answer one on),
   * and make every later request reject immediately instead of sending
   * anything. Idempotent, so it doesn't matter which of the two happens
   * first, or if both do. */
  #teardown(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const pending of this.#pendingOutgoing.values()) {
      pending.reject(new AcpError("the connection closed"));
    }
    this.#pendingOutgoing.clear();
    this.#pendingIncoming.clear();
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

  /** Every `_skink/model` push: the agent's background model load finishing,
   * loaded or not. Subscribe before calling `initialize()` — a fast-failing
   * load can have the agent answer both in the same synchronous read. */
  onModelState(handler: (state: ModelState) => void): Unsubscribe {
    this.#modelHandlers.add(handler);
    return () => {
      this.#modelHandlers.delete(handler);
    };
  }

  /** Nothing sent from now on reaches the agent. */
  get closed(): boolean {
    return this.#closed;
  }

  #request<T>(method: string, params?: unknown): Promise<T> {
    if (this.#closed) return Promise.reject(new AcpError("the connection is closed"));
    const id = ++this.#nextId;
    return new Promise<T>((resolve, reject) => {
      // An in-process host can refuse the request before send returns.
      this.#pendingOutgoing.set(id, { resolve: resolve as (value: unknown) => void, reject });
      try {
        this.#transport.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      } catch (error) {
        this.#pendingOutgoing.delete(id);
        reject(error);
      }
    });
  }

  #notify(method: string, params?: unknown): void {
    if (this.#closed) return;
    this.#transport.send(JSON.stringify({ jsonrpc: "2.0", method, params }));
  }

  #sendError(id: JsonRpcId, code: number, message: string): void {
    if (this.#closed) return;
    this.#transport.send(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }));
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
   * `requestId`. Returns whether there was one to answer: a stale or
   * already-answered id (the UI acted on a view that's since moved on), or
   * one left over from before the connection closed, is a silent no-op,
   * not an error — but the caller can still tell the two apart from the
   * return value if it needs to.
   *
   * "replied" is for a message written instead of an answer: nothing is
   * done, and it isn't a no that lasts. It goes as a Deny with a mark, so an
   * agent that doesn't know the mark does nothing either. */
  answerPermission(requestId: string, answer: boolean | "replied"): boolean {
    for (const [key, id] of this.#pendingIncoming) {
      if (String(id) !== requestId) continue;
      this.#pendingIncoming.delete(key);
      this.#transport.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          result: {
            outcome: { outcome: "selected", optionId: answer === true ? "allow" : "deny" },
            ...(answer === "replied" ? { _meta: { skink: { replied: true } } } : {}),
          },
        }),
      );
      return true;
    }
    return false;
  }

  readPreferences(): Promise<PreferencesSnapshot> {
    return this.#request("skink/preferences", {});
  }

  replacePreferences(revision: number, values: unknown): Promise<PreferencesSnapshot> {
    return this.#request("skink/preferences", { revision, values });
  }

  /** What was typed and not sent, by a window that has since closed. */
  async readUnsent(): Promise<UnsentWords> {
    const words = await this.#request<Partial<UnsentWords>>("skink/drafts", {});
    return { new: words.new ?? "", items: words.items ?? {} };
  }

  /** The box for a new item, or an item's reply. Empty text clears it. */
  async saveUnsent(text: string, id?: string): Promise<void> {
    await this.#request("skink/drafts", { action: "set", ...(id === undefined ? {} : { id }), text });
  }

  /** What Skink offers that isn't on the list yet, newest first. */
  async listSuggestions(): Promise<Suggestion[]> {
    return (await this.#request<{ suggestions: Suggestion[] }>("skink/suggestions", {})).suggestions;
  }

  /** Puts a suggestion on the list, as an ordinary item. */
  async acceptSuggestion(id: string): Promise<Item> {
    return (await this.#request<{ item: Item }>("skink/suggestions", { action: "accept", id })).item;
  }

  /** Removes a suggestion; the agent never offers it again. */
  async dismissSuggestion(id: string): Promise<void> {
    await this.#request("skink/suggestions", { action: "dismiss", id });
  }

  /** Everything on the list, ticked-off items included; archived ones are
   * off it. */
  async listItems(): Promise<Item[]> {
    return (await this.#request<{ items: Item[] }>("skink/items", {})).items;
  }

  /** What's off the list and holds every word that matters in `query`, in its
   * name or its chat, the last completed first. It reads every chat each
   * time, so ask when typing pauses. */
  async findItems(query: string): Promise<Item[]> {
    return (await this.#request<{ items: Item[] }>("skink/items", { archived: true, query })).items;
  }

  async addItem(item: { text?: string; typed?: true; url?: string; parent?: string }): Promise<Item> {
    return (await this.#request<{ item: Item }>("skink/items", { action: "add", ...item })).item;
  }

  async updateItem(id: string, change: ItemChange): Promise<Item> {
    return (await this.#request<{ item: Item }>("skink/items", { action: "update", id, ...change })).item;
  }

  /** Deletes the item, everything under it, and their chats. */
  async removeItem(id: string): Promise<void> {
    await this.#request("skink/items", { action: "remove", id });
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
      if ("error" in message) {
        const data = isRecord(message.error) ? message.error.data : null;
        const details = isRecord(data) ? data : {};
        pending.reject(new AcpError(errorMessage(message.error), errorReason(message.error), details.provider, details.otariOrigin));
      }
      else pending.resolve(message.result);
    }
  }

  /** Every agent-to-client request gets a reply, even one this client
   * doesn't understand or can't use: an unknown method gets JSON-RPC's own
   * "method not found" (-32601); a `session/request_permission` whose
   * params don't match the shape it needs gets "invalid params" (-32602).
   * There is no third option where this silently drops the request and
   * the agent waits forever for a reply that's never coming. */
  #handleIncomingRequest(id: JsonRpcId, method: string, params: unknown): void {
    // The only agent-to-client request the brief defines.
    if (method !== "session/request_permission") {
      this.#sendError(id, -32601, `unsupported method: ${method}`);
      return;
    }
    if (!isRecord(params)) {
      this.#sendError(id, -32602, "session/request_permission needs an object params");
      return;
    }
    const { sessionId, toolCall, options } = params;
    if (typeof sessionId !== "string" || !Array.isArray(options) || !options.every(isPermissionOption)) {
      this.#sendError(id, -32602, "session/request_permission needs a sessionId and an options array");
      return;
    }
    const requestId = String(id);
    this.#pendingIncoming.set(pendingKey(id), id);
    const request: PermissionRequest = { requestId, sessionId, toolCall, options: options as PermissionOption[] };
    this.#dispatchPermission(request);
  }

  #handleNotification(method: string, params: unknown): void {
    if (!isRecord(params)) return;
    if (method === "session/update") {
      const { sessionId, update } = params;
      if (typeof sessionId !== "string" || !isSessionUpdate(update)) {
        this.#droppedCount++;
        return;
      }
      this.#dispatchUpdate(sessionId, update);
      return;
    }
    if (method === "_skink/task") {
      const { sessionId, task } = params;
      if (typeof sessionId !== "string" || !isTaskNotification(task)) {
        this.#droppedCount++;
        return;
      }
      this.#dispatchTask(sessionId, task);
      return;
    }
    if (method === "_skink/model") {
      // `params` *is* the model state object, with no sessionId or wrapper
      // key: one model per agent process, not one per session.
      if (!isModelState(params)) {
        this.#droppedCount++;
        return;
      }
      this.#dispatchModel(params);
    }
  }

  // Each dispatch loop below isolates every handler in its own try/catch —
  // like a real EventTarget's dispatch — so one throwing handler can't
  // stop the push from reaching the rest, or unwind back through this
  // class's own line handling.

  #dispatchUpdate(sessionId: string, update: SessionUpdate): void {
    for (const handler of [...this.#updateHandlers]) {
      try {
        handler(sessionId, update);
      } catch (error) {
        reportOrLog(error);
      }
    }
  }

  #dispatchTask(sessionId: string, task: TaskNotification): void {
    for (const handler of [...this.#taskHandlers]) {
      try {
        handler(sessionId, task);
      } catch (error) {
        reportOrLog(error);
      }
    }
  }

  #dispatchPermission(request: PermissionRequest): void {
    for (const handler of [...this.#permissionHandlers]) {
      try {
        handler(request);
      } catch (error) {
        reportOrLog(error);
      }
    }
  }

  #dispatchModel(state: ModelState): void {
    for (const handler of [...this.#modelHandlers]) {
      try {
        handler(state);
      } catch (error) {
        reportOrLog(error);
      }
    }
  }
}
