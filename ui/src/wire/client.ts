/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The wire between the Skink UI document (resource://skink-ui/index.html)
// and Gecko: SkinkRequest (dispatched on `document`, detail JSON
// {id, action, args}) out, SkinkResponse (dispatched on `window`, detail
// JSON) back. SkinkUIChild/SkinkUIParent (src/browser/actors/) answer a
// request with {id, result} or {id, error}, push a named event as
// {pane, args}, or carry an agent-socket message as {channel, type, text}.
// This module is the one place that knows that shape. Every action and
// pushed event here must match src/browser/actors/SkinkUIActions.md
// (checked by scripts/check-ui-actions.mjs against SkinkUIParent itself).
//
// Nothing here talks to the DOM directly except createDomTransport: the
// client takes a WireTransport, so tests can supply a fake one.

export type Unsubscribe = () => void;

declare const reportError: ((error: unknown) => void) | undefined;

/** `reportError` is the DOM's own "report, don't throw, and don't stop
 * whoever's dispatching" primitive (what an uncaught listener exception
 * does inside a real `EventTarget`); it isn't defined running under
 * Node's test runner, so fall back to `console.error` there. */
function reportOrLog(error: unknown): void {
  if (typeof reportError === "function") reportError(error);
  else console.error(error);
}

/** The minimum a transport must do: send a request's JSON detail, and
 * deliver each response's JSON detail to a handler. */
export interface WireTransport {
  dispatchRequest(detail: string): void;
  onResponse(handler: (detail: string) => void): Unsubscribe;
}

interface RequestDispatchTarget {
  dispatchEvent(event: unknown): void;
}
interface ResponseListenTarget {
  addEventListener(type: string, handler: (event: { detail: string }) => void): void;
  removeEventListener(type: string, handler: (event: { detail: string }) => void): void;
}

/** The real transport: `document.dispatchEvent(new CustomEvent("SkinkRequest", ...))`
 * out, `window.addEventListener("SkinkResponse", ...)` back, exactly as
 * SkinkUIChild expects (src/browser/actors/SkinkUIChild.sys.mjs). */
export function createDomTransport(doc: RequestDispatchTarget, win: ResponseListenTarget): WireTransport {
  return {
    dispatchRequest(detail) {
      doc.dispatchEvent(new CustomEvent("SkinkRequest", { bubbles: true, detail }));
    },
    onResponse(handler) {
      const listener = (event: { detail: string }) => handler(event.detail);
      win.addEventListener("SkinkResponse", listener);
      return () => win.removeEventListener("SkinkResponse", listener);
    },
  };
}

// ---------------------------------------------------------------------
// Shapes SkinkUIParent actually accepts and returns. Where its contract is
// open (it delegates to skink-agent, goose or a service built from
// scripts/services/), the field is `unknown` rather than invented.
// ---------------------------------------------------------------------

export interface JsonSchemaObject {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties?: boolean;
  description?: string;
}

export interface LiveTool {
  name: string;
  description: string;
  inputSchema: JsonSchemaObject;
}

export interface SkinkConfig {
  GOOSE_VERSION: string;
  GOOSE_WORKING_DIR: string;
  isNemotron: boolean;
  localMemory: boolean;
  liveTools: LiveTool[];
}

export interface SettingsSchema {
  showPricing: boolean;
  showThinking: boolean;
  useSystemTheme: boolean;
  theme: string;
  language: string;
  responseStyle: string;
  recentModels: unknown[];
  seenAnnouncementIds: unknown[];
}
export type SettingsKey = keyof SettingsSchema;

export interface MachineInfo {
  platform: "darwin" | "linux" | "win32";
  arch: "x64" | "arm64";
  totalMemoryBytes: number;
  freeDiskBytes: number;
}

export interface PermissionsPolicy {
  revision: number;
  access?: unknown;
  acting?: { ceiling?: unknown; [key: string]: unknown };
  tools?: unknown;
  [key: string]: unknown;
}
export type PermissionsField = "access" | "acting" | "tools";

export type AnswerStop = "Quick" | "Everyday" | "Deep";
export interface AnswerChoices {
  provider: string;
  selected?: AnswerStop;
  options: AnswerStop[];
  missing?: boolean;
  detail?: string;
}

export interface ChatModelChoice {
  choice: string;
  label: string;
  selected: boolean;
}
export interface ChatModelsResult {
  current: string;
  providers: ChatModelChoice[];
  models: ChatModelChoice[];
  unavailable?: boolean;
}

/** `chooseProvider`'s success value comes from the chrome window's own
 * `skinkChooseProvider`, outside this actor's contract, so it stays unknown. */
export type ChooseProviderResult = boolean | { error: string } | unknown;

/** Someone signed in, as the new UI's settings show it. `id` is for signing
 * out, `name` for showing. */
export interface SignedInAccount {
  provider: "Otari" | "ChatGPT";
  id: string;
  name: string;
  /** Skink's AI runs with it. */
  inUse: boolean;
  /** Skink's web searches go to it. */
  search: boolean;
}
/** "unrevoked": signed out here, though its key may still work. "gone": it was
 * signed out already, as in another window. "locked" and "failed": still
 * signed in. */
export interface SignOutResult {
  outcome: "revoked" | "unrevoked" | "gone" | "failed" | "locked";
  /** Skink's AI ran with it, so there's none now. */
  lost: boolean;
}

/** One thing Skink remembers, as skink-memory's CONTRACT.md has it. */
export interface Memory {
  id: string;
  content: string;
  provenance?: { source?: string; chat_id?: string; at?: string; site?: string | null } | null;
  /** An AI looked for passwords in it. Browsing has its own recall rule. */
  checked?: true;
  browsing?: true;
  visits?: string[];
}
export interface KnownSite {
  origin: string;
  search: boolean;
}

export interface ForgetResult {
  forgotten: boolean;
  reason_kept?: boolean;
}

export interface MemoryPage {
  /** A choice, never the account or credentials. The host rejects stale revisions. */
  reasonAI?: { provider: "Local" | "Otari" | "ChatGPT"; revision: number };
  memories: Memory[];
  /** All that match, on this page or not. */
  total: number;
  more: boolean;
}

export interface AppProxy {
  url: string;
  secret: string;
}

export interface ToolCallResult {
  text: string;
  isError?: boolean;
}

/** A tool definition as `pages.setTools` sends it. The agent-facing shape
 * (name/description/inputSchema) is goose's; `binding` and `frame` are
 * Skink additions read by SkinkUIParent. */
export interface PageToolDefinition {
  name: string;
  description?: string;
  inputSchema?: unknown;
  binding?: unknown;
  frame?: unknown;
  [key: string]: unknown;
}

export interface PaneRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PageInfo {
  url: string;
  title: string;
  canGoBack: boolean;
  status?: number;
  shown?: boolean;
}

export interface PaneSnapshot {
  url: string;
  title: string;
  outline: string;
  truncated: boolean;
}

export type AlwaysAsks = false | "form" | "sensitive" | "unchecked";
export interface PaneTarget {
  role: string;
  name: string;
  under?: string;
  clickAlwaysAsks: AlwaysAsks;
  enterAlwaysAsks: AlwaysAsks;
}

export type ActStep =
  | { ref: string; do: "click"; approved?: boolean }
  | { ref: string; do: "type"; text: string; approved?: boolean }
  | { ref: string; do: "press"; key: string; approved?: boolean }
  | { ref: string; do: string; approved?: boolean; [key: string]: unknown };

export type ActOutcome =
  | { ok: true }
  | { ok: false; reason: "stale" | "changed" | "disabled" | "not_text" | "covered" | "unfocused" | "unfocusable" | "now_asks" | "failed" };

// The old UI sends {ref} or {text}. The new one sends a passage kept with an
// answer: its words, and the site and address it has.
export type PointTarget = { ref: string } | { text: string; url?: string; site?: string };
export type PointOutcome = { ok: true } | { ok: false; reason: "stale" | "notFound" | "many" | "cantOpen" };

/** A pushed `pane.event` payload. `type` selects which optional fields are
 * present; unknown fields on a new type are still delivered. */
export interface PaneEvent {
  sessionId: string;
  type: string;
  [key: string]: unknown;
}

export interface RelayGate {
  sessionId: string;
  requestId: string;
  [key: string]: unknown;
}

export interface AgentOpenInfo {
  slug: string;
  name: string;
}

// ---------------------------------------------------------------------
// Core request/response/event plumbing.
// ---------------------------------------------------------------------

type RawMessage =
  | { id: number; result?: unknown; error?: string }
  | { pane: string; args: unknown }
  | { channel: number; type: "open" | "message" | "close" | "error"; text?: unknown };

function isRawMessage(value: unknown): value is RawMessage {
  return typeof value === "object" && value !== null;
}

class EventBus {
  #listeners = new Map<string, Set<(args: unknown) => void>>();
  #wildcard = new Set<(name: string, args: unknown) => void>();

  on(name: string, handler: (args: unknown) => void): Unsubscribe {
    let set = this.#listeners.get(name);
    if (!set) {
      set = new Set();
      this.#listeners.set(name, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
    };
  }

  onAny(handler: (name: string, args: unknown) => void): Unsubscribe {
    this.#wildcard.add(handler);
    return () => {
      this.#wildcard.delete(handler);
    };
  }

  emit(name: string, args: unknown) {
    // Like a real EventTarget's dispatch: iterate a copy, so a handler
    // added while this emit is running (including a dynamic
    // `onEvent`/`onAny` call from inside another handler for the same
    // push) doesn't get visited until the next one, but still check the
    // live set before each call, so a handler another one unsubscribes
    // before its own turn is skipped, not run anyway because it was
    // already in the copy. One throwing handler must not stop the push
    // from reaching the rest, the way an exception from one EventTarget
    // listener never stopped another's (the DOM wire this client
    // replaced never limited itself to a single listener either).
    const listeners = this.#listeners.get(name);
    for (const handler of listeners ? [...listeners] : []) {
      if (!listeners!.has(handler)) continue;
      try {
        handler(args);
      } catch (error) {
        reportOrLog(error);
      }
    }
    for (const handler of [...this.#wildcard]) {
      if (!this.#wildcard.has(handler)) continue;
      try {
        handler(name, args);
      } catch (error) {
        reportOrLog(error);
      }
    }
  }
}

export class SkinkWireError extends Error {}

/** A question about sharing a conversation, by its own number. */
export interface ShareAsked {
  id: number;
  session: string;
  provider: string;
  retention?: "fromZero" | "possiblyFromZero" | "unknown";
  priorOtariNoTraining?: true;
  /** Not about sharing: what to say of an AI that may store what it's sent.
   * The question is whether to use it anyway. */
  instead?: string;
  /** The question concerns a custom Otari server, not a model. */
  custom?: boolean;
}

/**
 * The single implementation of the Skink UI wire. Everything else
 * (scripts/renderer/bridge.js and, through it, goose's renderer) is built
 * on this.
 */
export class SkinkWireClient {
  #transport: WireTransport;
  #next = 0;
  #pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: unknown) => void }>();
  #events = new EventBus();
  #channels = new Map<number, (type: "open" | "message" | "close" | "error", text: unknown) => void>();
  #stopListening: Unsubscribe;

  constructor(transport: WireTransport) {
    this.#transport = transport;
    this.#stopListening = transport.onResponse(detail => this.#handleResponse(detail));
  }

  /** Stop listening for responses. Pending requests are left unresolved;
   * callers that own the document's lifetime should already have reacted
   * to its teardown before calling this. */
  dispose() {
    this.#stopListening();
  }

  /** Allocate a wire-unique id. Exposed so an agent channel (which is
   * identified by one of these ids, not by its request's own id) can share
   * the same counter the original bridge used, with the same guarantee
   * against collision with a pending request id. */
  nextId(): number {
    return ++this.#next;
  }

  /** A raw typed request: dispatches `{id, action, args}` and resolves
   * with `result`, or rejects with `error`. Every grouped method below is
   * built on this; use it directly for an action this client has not yet
   * grown a typed wrapper for. */
  request<T = unknown>(action: string, ...args: unknown[]): Promise<T> {
    const id = this.nextId();
    return new Promise<T>((resolve, reject) => {
      this.#pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.#transport.dispatchRequest(JSON.stringify({ id, action, args }));
    });
  }

  /** Subscribe to a pushed `{pane, args}` event by its exact name. Use
   * this directly for an event this client has not yet grown a typed
   * wrapper for; the grouped `on*` methods below are built on it. */
  on(name: string, handler: (args: unknown) => void): Unsubscribe {
    return this.#events.on(name, handler);
  }

  /** Every pushed `{pane, args}` event, whatever its name. Named so a
   * caller that must stay as generic as the original DOM-event wire was
   * (bridge.js's own `window.electron.on`/`emit`, which never limited
   * itself to known pane names) can still be built on this client. */
  onAny(handler: (name: string, args: unknown) => void): Unsubscribe {
    return this.#events.onAny(handler);
  }

  #handleResponse(detail: string) {
    let message: unknown;
    try {
      message = JSON.parse(detail);
    } catch {
      return;
    }
    if (!isRawMessage(message)) return;
    if ("pane" in message && typeof message.pane === "string") {
      this.#events.emit(message.pane, message.args);
      return;
    }
    if ("channel" in message && typeof message.channel === "number") {
      const handler = this.#channels.get(message.channel);
      const type = message.type;
      if (handler && (type === "open" || type === "message" || type === "close" || type === "error")) {
        handler(type, message.text);
      }
      return;
    }
    if ("id" in message && typeof message.id === "number") {
      const pending = this.#pending.get(message.id);
      if (!pending) return;
      this.#pending.delete(message.id);
      if (message.error !== undefined) pending.reject(new SkinkWireError(message.error));
      else pending.resolve(message.result);
    }
  }

  // --- providers / setup -----------------------------------------------

  readonly providers = {
    hasOtari: (): Promise<boolean> => this.request("hasOtari"),
    /** `anyway`: a yes to an Otari server that `unsureServer` asks about, or to an AI
     * that may store what it's sent, after a result with `unmarked`. */
    chooseProvider: (provider: "local" | "chatgpt" | "otari", accountOrServer?: string, number?: number, anyway?: true): Promise<ChooseProviderResult> =>
      this.request("chooseProvider", provider, accountOrServer, number, ...(anyway ? [anyway] : [])),
    /** What to ask about the server at this address, if Skink can't tell what
     * it stores and has yet to ask, or null (new UI only). */
    unsureServer: (address: string): Promise<string | null> => this.request("unsureServer", address),
    /** Reloads the window into setup, so a success may never be answered. */
    resetProvider: (): Promise<unknown> => this.request("resetProvider"),
    chatGPTAccounts: (): Promise<unknown[]> => this.request("chatGPTAccounts"),
    cancelChatGPT: (): Promise<void> => this.request("cancelChatGPT"),
    signOutChatGPT: (id: string): Promise<unknown> => this.request("signOutChatGPT", id),
    modelCached: (): Promise<boolean> => this.request("modelCached"),
    cancelModel: (): Promise<unknown> => this.request("cancelModel"),
    setupError: (): Promise<string | { error: string; signInAgain: string }> => this.request("setupError"),
    chatLocalMemory: (session: string): Promise<boolean> => this.request("chatLocalMemory", session),
    /** Without a session, what new conversations use (new UI only). */
    chatModel: (session?: string): Promise<string> => this.request("chatModel", session),
    activeModel: (): Promise<{ provider: string; model: string } | null> => this.request("chatModel", null, true),
    answerChoices: (provider: string, stop?: AnswerStop): Promise<AnswerChoices> =>
      this.request("answerChoices", provider, ...(stop === undefined ? [] : [stop])),
    chatModels: (session: string, choice?: string): Promise<ChatModelsResult> =>
      this.request("chatModels", session, choice),
    selectChatModel: (session: string, choice: string): Promise<string | null> =>
      this.request("selectChatModel", session, choice),
    /** Pushed when a chat's route reverts after a failed first request on
     * a newly selected model (`pane:"chat.route", args:[session, label]`). */
    onRouteReverted: (handler: (session: string, label: string) => void): Unsubscribe =>
      this.on("chat.route", args => {
        const [session, label] = args as [string, string];
        handler(session, label);
      }),
    /** Pushed while installing the local model (`pane:"modelProgress", args:[text, percent]`, the
     * percent only while it downloads). */
    onModelProgress: (handler: (text: string, percent?: number) => void): Unsubscribe =>
      this.on("modelProgress", args => handler(...(args as [string, number?]))),
    /** Pushed just before `open` is refused because the saved sign-in is
     * missing or no longer works, or, with `yes`, because the provider was
     * never chosen in this UI (new UI only). */
    onSignInNeeded: (handler: (place: "otari" | "chatgpt", server: string | null, yes?: true) => void): Unsubscribe =>
      this.on("signInNeeded", args => handler(...(args as ["otari" | "chatgpt", string | null, true?]))),
    /** Pushed when a message waits for a yes to share its conversation, and
     * with null once that's answered or over (new UI only). */
    /** Every one that's open now, at most one for each conversation. */
    onShareQuestion: (handler: (asked: ShareAsked[]) => void): Unsubscribe =>
      this.on("shareQuestion", args => handler((args as [ShareAsked[]])[0])),
    answerShare: (id: number, yes: boolean): Promise<void> => this.request("answerShare", id, yes),
    /** The AI for new messages was signed out of, while others' tasks go on. `missing`:
     * this computer has none. `at`: where to sign in again, if the person should be asked now. */
    onAiLeft: (handler: (missing: boolean, at: { place: "otari" | "chatgpt"; server: string | null } | null) => void): Unsubscribe =>
      this.on("aiLeft", args => handler(...(args as [boolean, { place: "otari" | "chatgpt"; server: string | null } | null]))),
    /** The current automatic pick or its storage warning changed (new UI only). */
    onModelRenewed: (handler: (warning: string | null, choice?: number) => void): Unsubscribe =>
      this.on("modelRenewed", args => handler(...args as [string | null, number?])),
    /** Pushed just before `open` is refused because another copy of Skink
     * is open (new UI only). */
    onAlreadyOpen: (handler: () => void): Unsubscribe =>
      this.on("alreadyOpen", () => handler()),
  };

  // --- settings / app ----------------------------------------------------

  readonly settings = {
    config: (): Promise<SkinkConfig> => this.request("config"),
    get: <K extends SettingsKey>(key: K): Promise<SettingsSchema[K] | undefined> => this.request("get", key),
    set: <K extends SettingsKey>(key: K, value: SettingsSchema[K]): Promise<SettingsSchema[K] | undefined> =>
      this.request("set", key, value),
    notice: (text: string): Promise<void> => this.request("notice", text),
  };

  readonly app = {
    fullscreen: (): Promise<boolean> => this.request("fullscreen"),
    focused: (): Promise<boolean> => this.request("focused"),
    machine: (): Promise<MachineInfo> => this.request("machine"),
    ollama: (): Promise<string[]> => this.request("ollama"),
    /** The sandbox proxy for a linked site's MCP App frames
     * (scripts/services/appProxy.js). Pass "" for the shared secret. */
    appProxy: (site: string): Promise<AppProxy> => this.request("appProxy", site),
    /** Pushed when the menu bar asks for a page (`pane:"set-view", args:[view]`). */
    onSetView: (handler: (view: string) => void): Unsubscribe =>
      this.on("set-view", args => handler((args as [string])[0])),
  };

  // --- links --------------------------------------------------------------

  readonly links = {
    /** In the page of the item on show, or of the new one `task` names
     * ("item:" and its id). */
    open: (url: string, task?: string): Promise<{ ok: true }> =>
      task === undefined ? this.request("link", url) : this.request("link", url, task),
    requestNext: (): Promise<void> => this.request("nextLink"),
    /** Pushed when a queued open-with URL is ready
     * (`pane:"incomingLink", args:<url>` — a bare string, not an array). */
    onIncomingLink: (handler: (url: string) => void): Unsubscribe =>
      this.on("incomingLink", args => handler(args as string)),
  };

  // --- permissions ----------------------------------------------------------

  /** The new UI's settings page. */
  readonly page = {
    accounts: (): Promise<SignedInAccount[]> => this.request("settings.accounts"),
    signOut: (provider: SignedInAccount["provider"], id: string): Promise<SignOutResult> =>
      this.request("settings.signOut", provider, id),
    /** null while Skink's AI isn't running. */
    sites: (after: string | null): Promise<{ sites: KnownSite[]; more: boolean } | null> => this.request("settings.sites", after),
    removeSite: (origin: string): Promise<void> => this.request("settings.removeSite", origin),
    memories: (query: string, after: string | null): Promise<MemoryPage | null> => this.request("settings.memories", query, after),
    forgetMemory: (id: string, reason?: string, revision?: number): Promise<ForgetResult> =>
      reason ? this.request("settings.forgetMemory", id, reason, revision) : this.request("settings.forgetMemory", id),
    isDefaultBrowser: (): Promise<boolean> => this.request("settings.isDefaultBrowser"),
    /** The system may ask the person first, so this can finish before it's so. */
    makeDefaultBrowser: (): Promise<void> => this.request("settings.makeDefaultBrowser"),
  };

  readonly permissions = {
    load: (): Promise<PermissionsPolicy | null> => this.request("permissions.load"),
    save: (field: PermissionsField, value: unknown): Promise<void> =>
      this.request("permissions.save", field, value),
  };

  // --- panes (the visible webpane a chat is linked to) --------------------

  readonly panes = {
    live: (session: string, id: string): Promise<ToolCallResult> => this.request("pane.live", session, id),
    place: (session: string, rect: PaneRect | null): Promise<void> => this.request("pane.place", session, rect),
    close: (session: string): Promise<void> => this.request("pane.close", session),
    cancelTool: (session: string, id: string): Promise<void> => this.request("pane.cancelTool", session, id),
    // `guestId` fences a pane against a stale open/go from an earlier
    // navigation; Gecko's handler never reads it (`value` is unused in the
    // "pane.open"/"pane.go" case), but the wire slot it occupies is real:
    // goose's caller always sends it, so it must stay in position for the
    // url (and, for "open", the options after it) to land correctly.
    open: (session: string, guestId: number, url: string, name?: { restoring?: boolean }): Promise<PageInfo> =>
      this.request("pane.open", session, guestId, url, name),
    go: (session: string, guestId: number, url: string): Promise<PageInfo> =>
      this.request("pane.go", session, guestId, url),
    navigate: (session: string, direction: "back" | "forward" | "reload"): Promise<void> =>
      this.request("pane.navigate", session, direction),
    // Gecko's "pane.read"/"pane.snapshot" cases ignore this today (neither
    // reads `value`/`extra` at all), but goose always calls
    // `webPane.read(sessionId, MAX_PAGE_READ_CHARS)` and
    // `webPane.snapshot(sessionId, MAX_PAGE_READ_CHARS)`: keep sending it,
    // for parity with the original passthrough and in case that changes.
    read: (session: string, maxChars?: number): Promise<unknown> => this.request("pane.read", session, maxChars),
    snapshot: (session: string, maxChars?: number): Promise<PaneSnapshot> =>
      this.request("pane.snapshot", session, maxChars),
    targets: (session: string, refs: string[], batchId: string): Promise<(PaneTarget | null)[]> =>
      this.request("pane.targets", session, refs, batchId),
    prepare: (session: string, origin: string, ref: string, batchId: string): Promise<boolean> =>
      this.request("pane.prepare", session, origin, ref, batchId),
    act: (session: string, origin: string, step: ActStep, batchId: string): Promise<ActOutcome> =>
      this.request("pane.act", session, origin, step, batchId),
    navigation: (session: string): Promise<{ url: string; text: string }> =>
      this.request("pane.navigation", session),
    point: (session: string, target: PointTarget, origin: string): Promise<PointOutcome> =>
      this.request("pane.point", session, target, origin),
    callTool: (session: string, binding: string, id: string, name: string, input: unknown): Promise<ToolCallResult> =>
      this.request("pane.callTool", session, binding, id, name, input),
    /** Pushed for the open pane's lifecycle (navigation, tool offers,
     * live-tool dispatch, …); `type` names the kind
     * (`pane:"pane.event", args:[{sessionId, type, ...fields}]`). */
    onEvent: (handler: (event: PaneEvent) => void): Unsubscribe =>
      this.on("pane.event", args => handler((args as [PaneEvent])[0])),
  };

  // --- pages (the agent's page tools for the open pane) --------------------

  readonly pages = {
    attach: (session: string): Promise<{ url: string; token: string }> => this.request("pages.attach", session),
    setTools: (session: string, tools: PageToolDefinition[]): Promise<void> =>
      this.request("pages.tools", session, tools),
    result: (session: string, id: string, result: ToolCallResult): Promise<void> =>
      this.request("pages.result", session, id, result),
    /** Pushed for a page-tool call to run
     * (`pane:"pages.call", args:[session, id, name, args, binding]`). */
    onCall: (
      handler: (session: string, id: string, name: string, args: unknown, binding: unknown) => void,
    ): Unsubscribe =>
      this.on("pages.call", raw => {
        const [session, id, name, args, binding] = raw as [string, string, string, unknown, unknown];
        handler(session, id, name, args, binding);
      }),
    /** Pushed when a running page-tool call must stop
     * (`pane:"pages.cancel", args:[session, id]`). */
    onCancel: (handler: (session: string, id: string) => void): Unsubscribe =>
      this.on("pages.cancel", raw => {
        const [session, id] = raw as [string, string];
        handler(session, id);
      }),
  };

  // --- relay (a linked site's own MCP App, through skink-agent) -----------

  readonly relay = {
    // scripts/renderer/gecko.patch always calls
    // `window.electron.siteRelay.open(sessionId, url, tools ?? undefined)`.
    // SkinkUIParent's "relay.open" case requires `!extra`: a real tools
    // list must still reach it and be refused there (fail closed, as the
    // original passthrough left it), not be dropped here so the open
    // always "succeeds" instead.
    open: (session: string, url: string, tools?: unknown): Promise<unknown> =>
      this.request("relay.open", session, url, tools),
    close: (session: string): Promise<void> => this.request("relay.close", session),
    info: (session: string, name: string): Promise<unknown> => this.request("relay.info", session, name),
    answer: (session: string, requestId: string, answer: unknown): Promise<unknown> =>
      this.request("relay.answer", session, requestId, answer),
    /** Not session-scoped: true if any chat is linked to `url` right now. */
    isOpen: (url: string): Promise<boolean> => this.request("relay.active", url),
    /** Pushed when the agent needs the user's answer to use a linked
     * site's tool (`pane:"relay.gate", args:[gate]`). Defined in
     * scripts/services/relay.js, delivered through this same actor. */
    onGate: (handler: (gate: RelayGate) => void): Unsubscribe =>
      this.on("relay.gate", args => handler((args as [RelayGate])[0])),
    /** Pushed when a pending gate is no longer answerable
     * (`pane:"relay.withdraw", args:[requestId]`). */
    onGateWithdraw: (handler: (requestId: string) => void): Unsubscribe =>
      this.on("relay.withdraw", args => handler((args as [string])[0])),
  };

  // --- memory ---------------------------------------------------------------

  readonly memory = {
    onSaveFailed: (handler: () => void): Unsubscribe =>
      this.on("memorySaveFailed", () => handler()),
    getState: (again = false): Promise<unknown> => this.request("memory.getState", again),
    getSettings: (): Promise<unknown> => this.request("memory.getSettings"),
    retryInstall: (): Promise<unknown> => this.request("memory.retryInstall"),
    forget: (query: string): Promise<unknown> => this.request("memory.forget", query),
    adopt: (): Promise<unknown> => this.request("memory.adopt"),
    recallForTurn: (...args: unknown[]): Promise<unknown> => this.request("memory.recallForTurn", ...args),
    retainUserTurn: (...args: unknown[]): Promise<unknown> => this.request("memory.retainUserTurn", ...args),
    retainObserved: (...args: unknown[]): Promise<unknown> => this.request("memory.retainObserved", ...args),
    retainInferred: (...args: unknown[]): Promise<unknown> => this.request("memory.retainInferred", ...args),
    containsRecalled: (...args: unknown[]): Promise<unknown> => this.request("memory.containsRecalled", ...args),
    noteTyped: (...args: unknown[]): Promise<unknown> => this.request("memory.noteTyped", ...args),
    listMaps: (...args: unknown[]): Promise<unknown> => this.request("memory.listMaps", ...args),
    putMap: (...args: unknown[]): Promise<unknown> => this.request("memory.putMap", ...args),
    deleteMap: (...args: unknown[]): Promise<unknown> => this.request("memory.deleteMap", ...args),
    getSiteTool: (...args: unknown[]): Promise<unknown> => this.request("memory.getSiteTool", ...args),
    putSiteTool: (...args: unknown[]): Promise<unknown> => this.request("memory.putSiteTool", ...args),
    deleteSiteTool: (...args: unknown[]): Promise<unknown> => this.request("memory.deleteSiteTool", ...args),
    /** The reply to a pushed model request. See the note on `memory.model`
     * below: there is no typed subscription for it. */
    modelResult: (id: string, text: string | null): Promise<void> => this.request("memory.modelResult", id, text),
    /** Pushed after a turn recalls memory, so a typed claim can be checked
     * against it (`pane:"memory.receipt", args:[messageId, receipts]`). */
    onReceipt: (handler: (messageId: string, receipts: unknown[]) => void): Unsubscribe =>
      this.on("memory.receipt", args => {
        const [messageId, receipts] = args as [string, unknown[]];
        handler(messageId, receipts);
      }),
    // `window.electron.memory.onModelRequest` (scripts/renderer/bridge.js)
    // subscribes to a `memory.model` push, but nothing in
    // src/browser/actors/ or scripts/services/ pushes one today: see
    // SkinkUIActions.md's note on it. There is deliberately no typed
    // wrapper for it here — inventing one would assert a contract this
    // repo's Gecko side doesn't have. bridge.js uses the untyped escape
    // hatch (`client.on("memory.model", handler)`) directly instead.
  };

  // --- otari / search ---------------------------------------------------

  readonly otariSearch = {
    searchServers: (...args: unknown[]): Promise<unknown> => this.request("otari.searchServers", ...args),
    connectSearch: (...args: unknown[]): Promise<unknown> => this.request("otari.connectSearch", ...args),
    connectChat: (...args: unknown[]): Promise<unknown> => this.request("otari.connectChat", ...args),
    chatServers: (...args: unknown[]): Promise<unknown> => this.request("otari.chatServers", ...args),
    useChatForSearch: (...args: unknown[]): Promise<unknown> => this.request("otari.useChatForSearch", ...args),
    check: (...args: unknown[]): Promise<unknown> => this.request("otari.check", ...args),
    connect: (...args: unknown[]): Promise<unknown> => this.request("otari.connect", ...args),
    cancelConnect: (...args: unknown[]): Promise<unknown> => this.request("otari.cancelConnect", ...args),
    listModels: (...args: unknown[]): Promise<unknown> => this.request("otari.listModels", ...args),
    probeTools: (...args: unknown[]): Promise<unknown> => this.request("otari.probeTools", ...args),
    saved: (...args: unknown[]): Promise<unknown> => this.request("otari.saved", ...args),
    keyInfo: (...args: unknown[]): Promise<unknown> => this.request("otari.keyInfo", ...args),
    openManage: (...args: unknown[]): Promise<unknown> => this.request("otari.openManage", ...args),
    disconnect: (...args: unknown[]): Promise<unknown> => this.request("otari.disconnect", ...args),
    webSearch: (query: string): Promise<unknown> => this.request("search.web", query),
  };

  // --- the agent socket (ACP JSON-RPC to skink-agent) -----------------------

  /**
   * Open one agent channel. `id` is allocated from the same counter as
   * every request, as the original bridge did, so a channel number can
   * never collide with a pending request's id. `onMessage` delivers every
   * push for this channel: `open` (text is `AgentOpenInfo | false |
   * undefined`), `message` (text is one raw ACP JSON-RPC line), `close`
   * and `error` (no text).
   */
  openAgentChannel(): {
    id: number;
    open(): Promise<void>;
    send(text: string): Promise<void>;
    close(): Promise<void>;
    onMessage(
      handler: (type: "open" | "message" | "close" | "error", text: unknown) => void,
    ): Unsubscribe;
  } {
    const id = this.nextId();
    let handler: ((type: "open" | "message" | "close" | "error", text: unknown) => void) | null = null;
    this.#channels.set(id, (type, text) => {
      // A channel that has closed or errored, whether the caller asked for
      // that or the agent went away on its own, never delivers again: a
      // duplicate push for it is a no-op, not a second event.
      if (type === "close" || type === "error") this.#channels.delete(id);
      handler?.(type, text);
    });
    // A rejected `open`/`send` means Gecko never delivered (or will never
    // deliver) a matching push for this id, exactly like `close`/`error`;
    // the original bridge turned that rejection into a synthetic "error"
    // itself, after `sockets.delete`ing the channel first, so by the time
    // its caller saw the error the channel was already gone. Tear it down
    // here too, so it can't be revived by a late, unrelated push for the
    // same (by-then-reused) id.
    const localFailureTearsDown = <T>(promise: Promise<T>): Promise<T> => {
      promise.catch(() => this.#channels.delete(id));
      return promise;
    };
    return {
      id,
      open: () => localFailureTearsDown(this.request("open", id)),
      send: (text: string) => localFailureTearsDown(this.request("send", id, text)),
      close: () => {
        this.#channels.delete(id);
        return this.request("close", id);
      },
      onMessage: next => {
        handler = next;
        return () => {
          if (handler === next) handler = null;
        };
      },
    };
  }
}
