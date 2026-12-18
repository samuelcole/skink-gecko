/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Smart Window as an Agent Client Protocol (ACP) client. With
// browser.smartwindow.acp.enabled, a chat turn goes to an external agent
// instead of Smart Window's own model loop. The agent owns the loop, the
// model and its memory; Smart Window keeps the composer, the conversation
// view and the tab.
//
// Two transports speak the same ACP JSON-RPC to the agent, behind one small
// interface (start/request/notify/respond/register/closed/kill):
//   - Connection: spawns `browser.smartwindow.acp.command` as a subprocess
//     and talks to it over stdin/stdout. Any ACP agent works here.
//   - SharedServiceConnection (browser.smartwindow.acp.sharedService): finds
//     Skink's already-running shared goose instance (distro/agent-service in
//     the goose repo) and connects to it over a pinned WebSocket, instead of
//     starting a second goose. See AcpSharedServiceConnection.sys.mjs.
//
// The agent is bound to the tab beside its chat through
// AcpTabTools.sys.mjs, an MCP server Firefox hosts on loopback and offers in
// session/new's mcpServers (only when the agent's own capabilities say it
// can reach an http MCP server). Without a tab to bind — the browsing
// context has no window, or the window has no selected tab — there's
// nothing to offer, and a tool-call permission request refuses rather than
// showing a tab-modal dialog with nothing to bind it to. Firefox never
// answers a permission request on the user's behalf; it only ever shows the
// agent's own request to the user, or refuses when it has nowhere to show
// it.
//
// Errors thrown from here carry a clientReason
// chat-assistant-error.mjs recognizes, plus agentName for its message, so
// the chat shows which agent is missing or crashed instead of a generic
// error. Reconnecting after a crash, or after a bound tab's token is
// revoked (isBound false below), reuses the chat's own sessionId with
// session/load rather than starting over with session/new, when the agent
// advertised agentCapabilities.loadSession - the same client that would
// otherwise lose the chat's context on either event. conn.register() for
// that sessionId still only runs once session/load resolves, so any
// history the agent replays as session/update notifications while it's
// still unregistered lands with no session to deliver it to, and is
// dropped rather than shown a second time.

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

const lazy = XPCOMUtils.declareLazy({
  Subprocess: "resource://gre/modules/Subprocess.sys.mjs",
  SharedServiceConnection:
    "moz-src:///browser/components/aiwindow/models/acp/AcpSharedServiceConnection.sys.mjs",
  AcpTabTools:
    "moz-src:///browser/components/aiwindow/models/acp/AcpTabTools.sys.mjs",
  ChatStore:
    "moz-src:///browser/components/aiwindow/ui/modules/ChatStore.sys.mjs",
  console: () =>
    console.createInstance({
      prefix: "AcpAgent",
      maxLogLevelPref: "browser.smartwindow.acp.logLevel",
    }),
});

export const ACP_PREF = "browser.smartwindow.acp.enabled";
const COMMAND_PREF = "browser.smartwindow.acp.command";
const ARGS_PREF = "browser.smartwindow.acp.args";
const ENV_PREF = "browser.smartwindow.acp.env";
const NAME_PREF = "browser.smartwindow.acp.agentName";
export const SHARED_SERVICE_PREF = "browser.smartwindow.acp.sharedService";
export const ACP_TOOL = "acp_tool";
const MAX_TOOL_TEXT = 2000;

// error.clientReason values chat-assistant-error.mjs matches to a specific
// message, naming error.agentName, instead of its generic fallback.
const CLIENT_REASON_AGENT_MISSING = "acpAgentMissing";
const CLIENT_REASON_SHARED_SERVICE_MISSING = "acpSharedServiceMissing";
const CLIENT_REASON_AGENT_CRASHED = "acpAgentCrashed";

function agentName() {
  if (Services.prefs.getBoolPref(SHARED_SERVICE_PREF, false)) {
    return "Skink";
  }
  return Services.prefs.getStringPref(NAME_PREF, "the agent");
}

/**
 * Strips what shouldn't reach the console from a line before it's logged:
 * a bearer token (outgoing, in an Authorization header this module writes;
 * incoming, whatever the agent's own output happens to contain, such as an
 * MCP greeting echoing the header it was given), and a `token=` query value
 * (the shared agent service's acpUrl carries its token there). Applied to
 * every line this module logs, in either direction.
 *
 * @param {string} line
 * @returns {string}
 */
function redact(line) {
  return line
    .replace(/Bearer [\w-]+/g, "Bearer <redacted>")
    .replace(/([?&]token=)[^&\s"]+/gi, "$1<redacted>");
}

// A test-only re-export, for a direct check of what gets stripped before any
// line reaches the console - the same pattern _askPermissionForTesting uses
// further down in this file.
export const _redactForTesting = redact;

/** One agent process, speaking JSON-RPC over its stdin and stdout. */
class Connection {
  #proc = null;
  #nextId = 0;
  #waiting = new Map();
  #sessions = new Map();
  closed = false;

  static async start() {
    const command = Services.prefs.getStringPref(COMMAND_PREF, "");
    if (!command) {
      throw new Error(`${COMMAND_PREF} is not set`);
    }
    const conn = new Connection();
    conn.#proc = await lazy.Subprocess.call({
      command,
      arguments: JSON.parse(Services.prefs.getStringPref(ARGS_PREF, "[]")),
      environment: JSON.parse(Services.prefs.getStringPref(ENV_PREF, "{}")),
      stderr: "pipe",
    });
    conn.#readLoop();
    conn.#drain(conn.#proc.stderr, line => lazy.console.debug("stderr", redact(line)));
    conn.#proc.wait().then(() => conn.#onExit());
    const init = await conn.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
      clientInfo: { name: "firefox-smart-window", version: "0" },
    });
    conn.agentCapabilities = init.agentCapabilities ?? {};
    return conn;
  }

  async #drain(pipe, onLine) {
    let buffer = "";
    for (;;) {
      const chunk = await pipe.readString();
      if (!chunk) {
        return;
      }
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) {
          onLine(line);
        }
      }
    }
  }

  #readLoop() {
    this.#drain(this.#proc.stdout, line => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        lazy.console.warn("not JSON from agent", line.slice(0, 200));
        return;
      }
      lazy.console.debug("<", redact(line).slice(0, 600));
      if (msg.method) {
        this.#onAgentMessage(msg);
      } else if (this.#waiting.has(msg.id)) {
        const { resolve, reject } = this.#waiting.get(msg.id);
        this.#waiting.delete(msg.id);
        if (msg.error) {
          reject(Object.assign(new Error(msg.error.message), { acp: msg.error }));
        } else {
          resolve(msg.result);
        }
      }
    });
  }

  #onExit() {
    this.closed = true;
    for (const { reject } of this.#waiting.values()) {
      reject(new Error(`${agentName()} stopped`));
    }
    this.#waiting.clear();
    for (const session of this.#sessions.values()) {
      lazy.AcpTabTools.revoke(session.tools?.token);
      session.onUpdate({ sessionUpdate: "_agent_exited" });
    }
  }

  #write(obj) {
    const line = JSON.stringify({ jsonrpc: "2.0", ...obj });
    lazy.console.debug(">", redact(line).slice(0, 600));
    this.#proc.stdin.write(line + "\n");
  }

  request(method, params) {
    if (this.closed) {
      return Promise.reject(new Error(`${agentName()} is not running`));
    }
    const id = ++this.#nextId;
    this.#write({ id, method, params });
    return new Promise((resolve, reject) =>
      this.#waiting.set(id, { resolve, reject })
    );
  }

  notify(method, params) {
    if (!this.closed) {
      this.#write({ method, params });
    }
  }

  respond(id, result) {
    this.#write({ id, result });
  }

  register(sessionId, session) {
    this.#sessions.set(sessionId, session);
  }

  /** Drops a session this connection no longer owns - see sessionFor and
   * onConversationDeleted, the only callers: a chat that's gone, or a
   * sessionId a fresh session/new replaced, must stop receiving
   * session/update and session/request_permission for its old id. */
  unregister(sessionId) {
    this.#sessions.delete(sessionId);
  }

  /** A test-only seam: how many sessions this connection still routes
   * messages to. */
  sessionCountForTesting() {
    return this.#sessions.size;
  }

  async #onAgentMessage(msg) {
    const session = this.#sessions.get(msg.params?.sessionId);
    if (msg.method === "session/update") {
      session?.onUpdate(msg.params.update);
      return;
    }
    if (msg.method === "session/request_permission" && session) {
      let outcome;
      try {
        outcome = await session.onPermission(msg.params);
      } catch (err) {
        // Whatever broke, the agent's request still needs an answer: never
        // leave it hanging, and never let a bug here answer as an allow.
        lazy.console.error("onPermission failed; refusing the request", err);
        outcome = { outcome: "cancelled" };
      }
      this.respond(msg.id, { outcome });
      return;
    }
    if (msg.id != null) {
      // The client advertised no fs or terminal capability, so nothing else
      // the agent asks of Firefox is offered.
      this.#write({
        id: msg.id,
        error: { code: -32601, message: `Not offered: ${msg.method}` },
      });
    }
  }

  kill() {
    this.#proc?.kill();
  }
}

/**
 * Turns an event callback into an async iterator the turn can await, so
 * agent updates are handled in order on one path.
 */
class Queue {
  #items = [];
  #wake = null;
  push(item) {
    this.#items.push(item);
    this.#wake?.();
  }
  async next() {
    while (!this.#items.length) {
      await new Promise(r => (this.#wake = r));
      this.#wake = null;
    }
    return this.#items.shift();
  }
}

function toolText(content) {
  const text = (content ?? [])
    .map(c => c?.content?.text ?? c?.text ?? (c?.type === "diff" ? "(diff)" : ""))
    .join("\n");
  return text.length > MAX_TOOL_TEXT
    ? text.slice(0, MAX_TOOL_TEXT) + "…"
    : text;
}

let connection = null;
/** conversation id -> { sessionId, binding, queue } */
const sessions = new Map();

/**
 * Revokes a deleted chat's tab token, cancels its turn if one is running,
 * and drops its session - the chat-end counterpart to watchTabClose's
 * tab-close revoke and Connection's own agent-exit revoke. Registered only
 * while this module is doing real work (see ensureConnection), since the
 * ACP pref gates every other entry point here too.
 */
function onConversationDeleted(_subject, _topic, conversationId) {
  const session = sessions.get(conversationId);
  if (!session) {
    return;
  }
  lazy.AcpTabTools.revoke(session.tools?.token);
  if (session.queue) {
    session.cancelled = true;
    session.connection.notify("session/cancel", { sessionId: session.sessionId });
  }
  cancelPermissionCards(conversationId, { persist: false });
  // The chat is gone: nothing should still route session/update or
  // session/request_permission to its sessionId.
  session.connection.unregister(session.sessionId);
  sessions.delete(conversationId);
}

let observingConversationDeletes = false;

async function ensureConnection() {
  if (!observingConversationDeletes) {
    Services.obs.addObserver(onConversationDeleted, "smartwindow-conversation-deleted");
    observingConversationDeletes = true;
  }
  if (!connection || connection.closed) {
    connection = Services.prefs.getBoolPref(SHARED_SERVICE_PREF, false)
      ? await lazy.SharedServiceConnection.start()
      : await Connection.start();
  }
  return connection;
}

/**
 * The tab the agent may act on: the tab beside the chat when the session
 * starts. It stays the same tab for the whole chat, whichever tab the user
 * selects later.
 */
function tabBeside(browsingContext) {
  const win = browsingContext?.topChromeWindow;
  return win?.gBrowser?.selectedBrowser ?? null;
}

async function sessionFor(conversation, browsingContext) {
  const existing = sessions.get(conversation.id);
  if (
    existing &&
    !existing.connection.closed &&
    (!existing.tools || lazy.AcpTabTools.isBound(existing.tools.token))
  ) {
    return existing;
  }
  let conn;
  try {
    conn = await ensureConnection();
  } catch (err) {
    err.clientReason = Services.prefs.getBoolPref(SHARED_SERVICE_PREF, false)
      ? CLIENT_REASON_SHARED_SERVICE_MISSING
      : CLIENT_REASON_AGENT_MISSING;
    err.agentName = agentName();
    throw err;
  }
  // A session's mcpServers - and so its token - are only ever given to the
  // agent in session/new or session/load; neither ACP call lets Firefox hand
  // an already-running session a new mcpServers list in place. So a token
  // revoked out from under a live session (its tab closed, say) can't be
  // refreshed without one of those calls - this falls through to reconnect
  // with a fresh tab binding, rather than reuse the old token, which the
  // agent would just get 401 from.
  // AcpTabTools binds a fresh token to the tab beside the chat (null when
  // there is no such tab) and hosts the MCP server Firefox offers the agent
  // for it. The agent only gets it when its own capabilities say it can
  // reach an http MCP server; otherwise it keeps whatever tools its own
  // backend already offers (its built-in extensions, or an MCP server
  // configured directly on the agent side), with no way to reach this tab.
  const browser = tabBeside(browsingContext);
  const tools = lazy.AcpTabTools.bind(browser, conversation);
  const mcpServers = [];
  if (tools && conn.agentCapabilities.mcpCapabilities?.http) {
    mcpServers.push({
      type: "http",
      name: "firefox",
      url: tools.url,
      headers: [{ name: "Authorization", value: `Bearer ${tools.token}` }],
    });
  }
  const cwd = PathUtils.join(PathUtils.profileDir, "acp");
  await IOUtils.makeDirectory(cwd, { ignoreExisting: true });
  let sessionId = null;
  let modes;
  if (existing?.sessionId && conn.agentCapabilities.loadSession) {
    try {
      ({ modes } = await conn.request("session/load", {
        sessionId: existing.sessionId,
        cwd,
        mcpServers,
      }));
      sessionId = existing.sessionId;
    } catch (err) {
      lazy.console.warn(
        `session/load failed for ${existing.sessionId}, starting a new session instead`,
        err
      );
    }
  }
  if (!sessionId) {
    ({ sessionId, modes } = await conn.request("session/new", {
      cwd,
      mcpServers,
    }));
  }
  const session = {
    sessionId,
    conversationId: conversation.id,
    conversation,
    connection: conn,
    tools,
    modes: modes ?? null,
    queue: null,
    onUpdate: update => {
      if (update.sessionUpdate === "current_mode_update" && session.modes) {
        session.modes = { ...session.modes, currentModeId: update.currentModeId };
        announceStatus(session);
        return;
      }
      session.queue?.push(update);
    },
    onPermission: params => askPermission(session, params),
  };
  if (existing && existing.connection === conn && existing.sessionId !== sessionId) {
    // The old session is being replaced on the very connection that still
    // owns it (a failed session/load, say) - drop its sessionId there too,
    // not just from the module-level map below, or it's never forgotten.
    conn.unregister(existing.sessionId);
  }
  conn.register(sessionId, session);
  sessions.set(conversation.id, session);
  if (session.modes) {
    lastModes = session.modes;
  }
  announceStatus(session);
  return session;
}

/**
 * The approval mode is the agent's choice, not Firefox's, but Firefox shows
 * it: the user should know whether this agent asks before it acts. The mode
 * list and names come from the agent (ACP `modes`), unchanged.
 */
let lastModes = null;

function statusFor(modes) {
  const name = agentName();
  const current = modes?.availableModes?.find(m => m.id === modes.currentModeId);
  return {
    agent: name,
    label: current ? `${name} · ${current.name}` : name,
    title: current
      ? `${name} decides when it asks before acting. Its current mode: ${current.name}${current.description ? ` (${current.description})` : ""}.`
      : `${name} hasn't said how it asks before acting.`,
    modes: (modes?.availableModes ?? []).map(m => ({
      id: m.id,
      name: m.name,
      description: m.description ?? "",
      current: m.id === modes.currentModeId,
    })),
  };
}

function announceStatus(session) {
  Services.obs.notifyObservers(
    null,
    "smartwindow-acp-status",
    session?.conversationId ?? ""
  );
}

// card id -> { conversation, resolve }, for each chat card askInChat has
// shown (whether askPermission's own ask or PageActions.sys.mjs's) that's
// still awaiting the user's click. Card ids are always this module's own
// UUIDs, never an agent's toolCallId: agents number their tool calls per
// session, so two chats could otherwise share an id and one chat's click
// answer the other's card.
const pendingPermissionCards = new Map();

const AGENT_PERMISSION_UI_TYPE = "agent-permission-confirmation";
const AGENT_PERMISSION_UPDATE_TYPE = "agent-permission-answer";
// How long after the agent's own card grants permission a following
// non-read-only call is still treated as the same action (see
// AcpAgent.consumeRecentGrant).
const RECENT_GRANT_MS = 10_000;

/**
 * Shows one chat card asking `question` (already a complete sentence), the
 * same way every other confirmation card in this window is shown: attached
 * as toolUIData on the turn's current assistant message. Resolves once the
 * card is answered (handleAgentPermissionUpdate below).
 */
function askInChat(conversation, { question, detail }) {
  const id = `agent-permission-${Services.uuid.generateUUID().toString().slice(1, -1)}`;
  conversation.addUIToolToCurrentMessage(
    id,
    { uiType: AGENT_PERMISSION_UI_TYPE, properties: { question, detail, answered: false } },
    { emitComplete: false }
  );
  lazy.ChatStore.updateConversation(conversation).catch(() => {});
  return new Promise(resolve => pendingPermissionCards.set(id, { conversation, resolve }));
}

/**
 * Settles one pending card: resolves its promise with `answer` (true or
 * false for a click, null when it's cancelled without one) and disables
 * its buttons. `persist` is false only for a chat that's being deleted, so
 * saving the card's state doesn't bring the chat back.
 */
function settlePermissionCard(id, answer, { persist = true } = {}) {
  const pending = pendingPermissionCards.get(id);
  if (!pending) {
    return;
  }
  pendingPermissionCards.delete(id);
  pending.resolve(answer);
  const { conversation } = pending;
  const message = conversation.messages.findLast(m => m.toolUIData?.toolCallId === id);
  if (message) {
    conversation.updateToolUI(message, { properties: { answered: true } }, AGENT_PERMISSION_UI_TYPE);
    if (persist) {
      lazy.ChatStore.updateConversation(conversation).catch(() => {});
    }
  }
}

/**
 * Cancels every card still waiting in this chat - the agent's own and
 * PageActions.sys.mjs's alike - for Stop, a superseded turn, or a deleted
 * chat. Each resolves null, which askPermission reports as cancelled and
 * PageActions.confirm() treats as not allowed.
 */
function cancelPermissionCards(conversationId, options) {
  for (const [id, { conversation }] of [...pendingPermissionCards]) {
    if (conversation.id === conversationId) {
      settlePermissionCard(id, null, options);
    }
  }
}

/**
 * The agent's own approval request (from its permission mode): a chat card
 * in this chat's conversation, keyed by the agent's own toolCallId. Without
 * a bound tab — the browsing context had no window, or the window had no
 * selected tab, when the session started — there's no tab for the agent's
 * tool to reach either, and Firefox never answers on the user's behalf, so
 * a request refuses: the reject option if the agent offered one, otherwise
 * a plain cancellation. The same refusal answers a "Deny" click when the
 * agent offered no reject option to select instead - this never throws, so
 * the agent's request always gets an answer.
 */
async function askPermission(session, { toolCall, options }) {
  const allow =
    options.find(o => o.kind === "allow_once") ??
    options.find(o => o.kind.startsWith("allow"));
  const reject =
    options.find(o => o.kind === "reject_once") ??
    options.find(o => o.kind.startsWith("reject"));
  if (session.cancelled || !allow) {
    return { outcome: "cancelled" };
  }
  if (!session.tools?.browser) {
    return reject
      ? { outcome: "selected", optionId: reject.optionId }
      : { outcome: "cancelled" };
  }
  const title = toolCall?.title ?? "a tool";
  // Stop, a superseded turn or a deleted chat resolves this null
  // (cancelPermissionCards).
  const ok = await askInChat(session.conversation, {
    question: `Allow ${agentName()} to use \u201c${title}\u201d?`,
    detail: `${agentName()} asked first. Input: ${JSON.stringify(toolCall?.rawInput ?? {}).slice(0, 400)}`,
  });
  if (ok === null || session.cancelled) {
    return { outcome: "cancelled" };
  }
  if (!ok && !reject) {
    // The agent offered no way to decline, so a "No" click can't select
    // one - cancel outright, rather than reading .optionId off undefined.
    return { outcome: "cancelled" };
  }
  if (ok) {
    // PageActions.sys.mjs's confirm(), for a non-read-only tool the agent
    // calls right after this grant, treats it as already answered instead
    // of showing a second card for the same action - consumeRecentGrant
    // reads and clears this.
    session.lastGrantedAt = Date.now();
  }
  return { outcome: "selected", optionId: (ok ? allow : reject).optionId };
}

// A test-only re-export, named for it like this module's other test seams
// (see _setLoadPromptForTesting in ChatConversation.sys.mjs): askPermission
// isn't reached from anywhere outside a live ACP connection, so this is the
// only way to exercise its no-bound-tab refusal directly.
export const _askPermissionForTesting = askPermission;

function lastUserText(conversation) {
  const message = conversation.messages.findLast(m => m.role === 0);
  return String(message?.content?.body ?? "");
}

/**
 * Ends a turn still running on `session` the way Stop does - session/cancel,
 * any pending permission dialog resolved - plus a termination event pushed
 * straight into its own queue, rather than waiting for the agent to answer
 * the cancel. Without this, a second runTurn on the same session (the stock
 * UI's Stop clears isGenerating, and so re-enables sending, before the first
 * turn's own queue has actually drained) would take over session.queue
 * while the first turn's agent-side loop is still emitting - its trailing
 * chunks would land in the new turn's reply instead of nowhere.
 */
function endSupersededTurn(session) {
  session.cancelled = true;
  session.connection.notify("session/cancel", { sessionId: session.sessionId });
  cancelPermissionCards(session.conversationId);
  session.queue.push({ sessionUpdate: "_done", stopReason: "cancelled" });
}

export const AcpAgent = {
  /**
   * What the composer shows in place of the model picker: the agent, and the
   * approval mode of this chat's session (or the agent's last-seen default
   * before the first message).
   */
  statusFor(conversationId) {
    const session = conversationId ? sessions.get(conversationId) : null;
    return statusFor(session?.modes ?? lastModes);
  },

  isEnabled() {
    return Services.prefs.getBoolPref(ACP_PREF, false);
  },

  /**
   * Whether an ACP agent is actually driving this conversation (a session
   * exists for it), as opposed to isEnabled's pref check alone.
   */
  hasSession(conversationId) {
    return sessions.has(conversationId);
  },

  /**
   * Shows the same chat card askPermission uses, for PageActions.sys.mjs's
   * own ask about an ACP-driven call that consumeRecentGrant didn't already
   * cover.
   */
  askInChat(conversation, data) {
    return askInChat(conversation, data);
  },

  /**
   * Consumes this conversation's most recent agent-granted permission, if
   * it's still fresh, so PageActions.sys.mjs's confirm() can skip asking a
   * second time right after the agent's own card already allowed the call
   * it's now making. There's no protocol-level id shared between the
   * agent's session/request_permission and its following tools/call to
   * match on, so recency is the only signal available - this assumes a
   * grant is for whatever non-read-only call follows it within the window.
   */
  consumeRecentGrant(conversationId) {
    const session = sessions.get(conversationId);
    if (!session?.lastGrantedAt) {
      return false;
    }
    const fresh = Date.now() - session.lastGrantedAt < RECENT_GRANT_MS;
    session.lastGrantedAt = null;
    return fresh;
  },

  isAgentPermissionUpdate(data) {
    return data?.updateType === AGENT_PERMISSION_UPDATE_TYPE;
  },

  /**
   * Answers the pending card for data.toolCallId (if there still is one)
   * and marks its message answered so the card disables its buttons -
   * mirrors AgentUI.sys.mjs's own isAgentUpdate/handleUpdate pair, which
   * ai-window.mjs's handleToolUIUpdate checks first.
   */
  handleAgentPermissionUpdate(data, conversation) {
    const pending = pendingPermissionCards.get(data.toolCallId);
    if (pending) {
      // Only the chat that shows a card can answer it.
      if (pending.conversation.id !== conversation?.id) {
        return false;
      }
      settlePermissionCard(data.toolCallId, !!data.updateData?.allow);
      return true;
    }
    // A card nothing waits on any more - one saved while it was still
    // asking, then reopened after a restart. Its click answers nothing, so
    // it only disables the card.
    const message = conversation?.messages.findLast(
      m =>
        m.toolUIData?.toolCallId === data.toolCallId &&
        m.toolUIData.uiType === AGENT_PERMISSION_UI_TYPE &&
        !m.toolUIData.properties?.answered
    );
    if (!message) {
      return false;
    }
    conversation.updateToolUI(message, { properties: { answered: true } }, AGENT_PERMISSION_UI_TYPE);
    lazy.ChatStore.updateConversation(conversation).catch(() => {});
    return true;
  },

  /**
   * Runs one chat turn through the agent, writing its reply and its tool
   * calls into the conversation the way Chat.fetchWithHistory does, so Smart
   * Window renders, stores and stops it with its own code.
   *
   * @returns {Promise<object|null>} Turn counts, or null when stopped.
   */
  async runTurn({ conversation, browsingContext, signal }) {
    const session = await sessionFor(conversation, browsingContext);
    if (session.queue) {
      endSupersededTurn(session);
    }
    const queue = new Queue();
    session.queue = queue;
    session.cancelled = false;
    const turnResult = {
      outputTokens: null,
      toolCallCount: 0,
      accumulatedTimeToFirstChunk: null,
      modelRequestCount: 1,
    };
    const onAbort = () => {
      session.cancelled = true;
      session.connection.notify("session/cancel", {
        sessionId: session.sessionId,
      });
      cancelPermissionCards(session.conversationId);
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const prompt = [{ type: "text", text: lastUserText(conversation) }];
    const tab = session.tools?.browser;
    if (tab?.currentURI && !session.toldTab) {
      session.toldTab = true;
      prompt.unshift({
        type: "text",
        text: `(From Firefox: this chat sits beside one tab, ${tab.currentURI.spec}. The "firefox" tools act on that tab only.)`,
      });
    }
    session.connection
      .request("session/prompt", { sessionId: session.sessionId, prompt })
      .then(
        r => queue.push({ sessionUpdate: "_done", stopReason: r?.stopReason }),
        e => queue.push({ sessionUpdate: "_failed", error: e })
      );

    const toolMessages = new Map();
    let failure = null;
    let done = false;

    // Each text segment streams through receiveResponse. A tool call ends the
    // segment the way a model's tool call does in Smart Window's own loop.
    const segment = async function* () {
      for (;;) {
        const u = await queue.next();
        switch (u.sessionUpdate) {
          case "agent_message_chunk":
            if (u.content?.type === "text" && u.content.text) {
              yield { text: u.content.text };
            }
            break;
          case "tool_call":
            yield {
              toolCalls: [
                {
                  id: u.toolCallId,
                  type: "function",
                  function: {
                    name: ACP_TOOL,
                    arguments: JSON.stringify({ title: u.title ?? "" }),
                  },
                  acp: u,
                },
              ],
            };
            return;
          case "tool_call_update":
            updateTool(u);
            break;
          case "_done":
            done = true;
            yield { finishReason: u.stopReason ?? "stop" };
            return;
          case "_failed":
          case "_agent_exited":
            done = true;
            failure = u.error ?? new Error(`${agentName()} stopped`);
            return;
        }
      }
    };

    const updateTool = u => {
      const entry = toolMessages.get(u.toolCallId);
      if (!entry) {
        return;
      }
      if (u.title) {
        entry.title = u.title;
      }
      const finished = u.status === "completed" || u.status === "failed";
      conversation.updateToolCallMessage(entry.message, {
        tool_call_id: u.toolCallId,
        name: ACP_TOOL,
        args: { title: entry.title, agent: agentName() },
        body: finished
          ? { status: u.status, result: toolText(u.content) }
          : { pending: true },
      });
      lazy.ChatStore.updateConversation(conversation).catch(() => {});
    };

    try {
      while (!done) {
        // This release's receiveResponse takes only the stream: cancellation
        // runs through session/cancel above and the queue ending, not
        // through a signal passed in here.
        const response = await conversation.receiveResponse(segment());
        if (failure) {
          break;
        }
        const calls = response.pendingToolCalls;
        if (!calls?.length) {
          break;
        }
        for (const call of calls) {
          const u = call.acp;
          delete call.acp;
          conversation.addAssistantMessage("function", { tool_calls: [call] });
          const message = conversation.addToolCallMessage({
            tool_call_id: call.id,
            name: ACP_TOOL,
            args: { title: u.title ?? "", agent: agentName() },
            body: { pending: true },
          });
          toolMessages.set(call.id, { message, title: u.title ?? "" });
          turnResult.toolCallCount++;
          if (u.status === "completed" || u.status === "failed") {
            updateTool(u);
          }
        }
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
      // A superseded turn reaches here only after its synthetic "_done" has
      // drained, by which point a newer turn has already installed its own
      // queue on session.queue. Clearing unconditionally would wipe that
      // newer queue out from under it - onUpdate's session.queue?.push would
      // then drop every update meant for the new turn, which would never
      // see its own reply. Clear only the queue that's still this turn's.
      if (session.queue === queue) {
        session.queue = null;
      }
    }
    if (signal?.aborted) {
      return null;
    }
    if (failure) {
      const err = new Error(String(failure.message ?? failure));
      err.clientReason = CLIENT_REASON_AGENT_CRASHED;
      err.agentName = agentName();
      throw err;
    }
    return turnResult;
  },

  /**
   * For tests, the harness, and the agent picker: stop the
   * agent process. Clears the last-seen mode too and tells every open chat
   * to re-check the composer chip now, not whenever it next happens to
   * re-render - the picker calls this after writing a new agent's prefs,
   * and the chat open beside it should stop showing the old agent (or its
   * stale mode) right away.
   */
  shutdown() {
    connection?.kill();
    connection = null;
    for (const session of sessions.values()) {
      lazy.AcpTabTools.revoke(session.tools?.token);
    }
    sessions.clear();
    lastModes = null;
    if (observingConversationDeletes) {
      Services.obs.removeObserver(onConversationDeleted, "smartwindow-conversation-deleted");
      observingConversationDeletes = false;
    }
    announceStatus(null);
  },

  /** A test-only seam: how many sessions the live connection still routes
   * messages to - lets a check see conn.unregister()'s effect without a
   * way to reach the connection object itself. */
  _connectionSessionCountForTesting() {
    return connection?.sessionCountForTesting?.() ?? 0;
  },
};
