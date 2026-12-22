/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The entry point of the new UI's own bundle, behind skink.ui.next. Working
// skeleton, not the final design: plain, legible, accessible, using only
// Firefox's own design-system tokens, with no bubbles, avatars or invented
// copy — this is a user agent, not a chatbot.
//
// Sequencing lives in ./boot.ts, which has no DOM dependency of its own and
// is tested under Node (boot.test.ts); everything below is thin — React
// state that mirrors boot()'s callbacks, and components that render a
// TaskView (ui/src/agent/task.ts) as it comes.

import { createRoot } from "react-dom/client";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { SkinkWireClient } from "../src/wire/client.ts";
import { createInProcessTransport } from "../src/wire/inProcessTransport.ts";
import { connectChromeHost } from "./chromeHost.ts";
import { boot, sendMessage, type BootSession, type ConnectionPhase } from "./boot.ts";
import type { AcpClient, PermissionRequest } from "../src/agent/connection.ts";
import type { TaskView, TurnView } from "../src/agent/task.ts";
import { initialTaskView } from "../src/agent/task.ts";

function phaseMessage(phase: ConnectionPhase, message: string | undefined): string {
  switch (phase) {
    case "connecting":
      return "Connecting to the agent…";
    case "ready":
      return "Connected.";
    case "closed":
      return "The connection to the agent closed.";
    case "unavailable":
      return message || "The agent is unavailable.";
  }
}

function taskStatusMessage(status: TaskView["status"]): string {
  switch (status) {
    case "idle":
      return "";
    case "running":
      return "Working…";
    case "waiting":
      return "Waiting for your answer…";
    case "cancelled":
      return "Cancelled.";
    case "failed":
      return "Failed.";
  }
}

function useShell(wire: SkinkWireClient, cwd: string) {
  const [phase, setPhaseState] = useState<ConnectionPhase>("connecting");
  const [message, setMessage] = useState<string | undefined>(undefined);
  const [sessionId, setSessionId] = useState<string | undefined>(undefined);
  const [link, setLink] = useState<string | null>(null);
  // Carries the tool's input and page, which TaskView leaves out.
  const [permissionRequest, setPermissionRequest] = useState<PermissionRequest | null>(null);
  const clientRef = useRef<AcpClient | null>(null);
  const storeRef = useRef<BootSession["store"] | null>(null);

  useEffect(() => {
    const handle = boot(wire, cwd, {
      onPhase(nextPhase, nextMessage) {
        setPhaseState(nextPhase);
        setMessage(nextMessage);
      },
      onSession(session) {
        clientRef.current = session.client;
        storeRef.current = session.store;
        setSessionId(session.sessionId);
      },
      onPermissionRequest(request) {
        setPermissionRequest(request);
      },
      onIncomingLink(url) {
        setLink(url);
      },
    });
    const onUnload = () => handle.dispose();
    window.addEventListener("unload", onUnload, { once: true });
    return () => {
      window.removeEventListener("unload", onUnload);
      handle.dispose();
    };
  }, []);

  return { phase, message, sessionId, link, permissionRequest, setPermissionRequest, clientRef, storeRef };
}

// useSyncExternalStore requires getSnapshot to return the same value until
// something actually changes; a fresh initialTaskView() on every call would
// read as a change on every render and loop forever.
const EMPTY_VIEW = initialTaskView();

function useTaskView(store: BootSession["store"] | null): TaskView {
  return useSyncExternalStore(
    listener => (store ? store.subscribe(listener) : () => {}),
    () => (store ? store.getSnapshot() : EMPTY_VIEW),
  );
}

function Turn({ turn }: { turn: TurnView }) {
  return (
    <li data-testid="turn">
      {turn.question && <p data-testid="turn-question">{turn.question}</p>}
      {turn.text && <p data-testid="turn-text">{turn.text}</p>}
      {turn.toolCalls.length > 0 && (
        <ul className="skink-tool-calls">
          {turn.toolCalls.map(call => (
            <li key={call.id} data-testid="tool-call" data-status={call.status} data-permission={call.permission ?? ""}>
              {call.title}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function Transcript({ view }: { view: TaskView }) {
  const ref = useRef<HTMLOListElement | null>(null);
  const atBottomRef = useRef(true);

  useLayoutEffect(() => {
    const el = ref.current;
    if (el && atBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [view]);

  function onScroll() {
    const el = ref.current;
    if (el) atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 4;
  }

  return (
    <ol ref={ref} onScroll={onScroll} data-testid="transcript" className="skink-transcript">
      {view.turns.map((turn, index) => (
        // Turns have no id of their own on the wire; position is stable
        // for a view that only ever appends or edits its own last turn.
        <Turn key={index} turn={turn} />
      ))}
    </ol>
  );
}

interface PermissionToolCall {
  rawInput?: unknown;
  // Added by the host: which page the tool belongs to.
  _meta?: { skink?: { page?: { site: string; tool: string } | null } };
}

function PermissionPrompt({
  view,
  request,
  client,
}: {
  view: TaskView;
  request: PermissionRequest | null;
  client: AcpClient;
}) {
  const waiting = view.waiting;
  if (!waiting) return null;
  // Don't offer an answer before the request itself says what it is for.
  if (request?.requestId !== waiting.requestId) return null;
  const { rawInput, _meta } = (request.toolCall ?? {}) as PermissionToolCall;
  const page = _meta?.skink?.page;

  function answer(allow: boolean) {
    // The prompt disappears only once TaskView's own `waiting` clears, so a
    // stale or already-answered click is a silent no-op, answerable again.
    client.answerPermission(waiting!.requestId, allow);
  }

  return (
    <div data-testid="permission-prompt" role="group" aria-label="Permission request" className="skink-permission">
      <div className="skink-permission-scroll">
        <p role="alert">
          {page ? (
            <>
              The agent wants to use <strong>{page.tool}</strong> on <strong>{page.site}</strong>.
            </>
          ) : (
            <>
              The agent wants to run <strong>{waiting.title}</strong>.
            </>
          )}
        </p>
        {rawInput !== undefined && <pre className="skink-permission-input">{JSON.stringify(rawInput, null, 2)}</pre>}
      </div>
      <div className="skink-permission-actions">
        <button type="button" data-testid="permission-allow" onClick={() => answer(true)}>
          Allow once
        </button>
        <button type="button" data-testid="permission-deny" onClick={() => answer(false)}>
          Deny
        </button>
      </div>
    </div>
  );
}

function Composer({
  disabled,
  busy,
  onSend,
}: {
  disabled: boolean;
  busy: boolean;
  onSend: (text: string) => Promise<{ ok: boolean; message?: string }>;
}) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const composingRef = useRef(false);

  async function submit() {
    const text = draft.trim();
    if (!text || disabled || busy || sending) return;
    setSending(true);
    setError(null);
    setDraft("");
    const outcome = await onSend(text);
    setSending(false);
    if (!outcome.ok) {
      setError(outcome.message || "Sending failed.");
      // Only restore the sent text if the user hasn't typed something new.
      setDraft(current => (current === "" ? text : current));
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey) return;
    if (event.nativeEvent.isComposing || composingRef.current) return;
    event.preventDefault();
    void submit();
  }

  return (
    <form
      data-testid="composer"
      className="skink-composer"
      onSubmit={event => {
        event.preventDefault();
        void submit();
      }}
    >
      <label htmlFor="skink-composer-input" className="skink-visually-hidden">
        Message
      </label>
      <textarea
        id="skink-composer-input"
        data-testid="composer-input"
        className="skink-composer-input"
        rows={2}
        value={draft}
        disabled={disabled}
        onChange={event => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onCompositionEnd={() => {
          composingRef.current = false;
        }}
      />
      {error && (
        <p className="skink-composer-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" data-testid="composer-send" disabled={disabled || busy || sending || draft.trim() === ""}>
        Send
      </button>
    </form>
  );
}

function Shell({ version, wire, cwd }: { version: string; wire: SkinkWireClient; cwd: string }) {
  const { phase, message, sessionId, link, permissionRequest, setPermissionRequest, clientRef, storeRef } = useShell(wire, cwd);
  const view = useTaskView(storeRef.current);
  const busyTurn = view.status === "running" || view.status === "waiting";
  const ready = phase === "ready";

  useEffect(() => {
    if (permissionRequest && view.waiting?.requestId !== permissionRequest.requestId) {
      setPermissionRequest(null);
    }
  }, [permissionRequest, view.waiting, setPermissionRequest]);

  return (
    <div id="skink-next-shell" data-goose-version={version}>
      <p className="skink-visually-hidden">Skink {version}</p>
      <p data-testid="agent-status" role="status" data-state={phase} className="skink-status">
        {phaseMessage(phase, message)}
      </p>
      {link && (
        <p data-testid="incoming-link" className="skink-incoming-link">
          {link}
        </p>
      )}
      <Transcript view={view} />
      <p data-testid="task-status" data-status={view.status} className="skink-task-status" aria-live="polite">
        {ready ? taskStatusMessage(view.status) : ""}
      </p>
      {ready && clientRef.current && (
        <PermissionPrompt view={view} request={permissionRequest} client={clientRef.current} />
      )}
      <Composer
        disabled={!ready || !clientRef.current || !sessionId}
        busy={busyTurn}
        onSend={async text => {
          const client = clientRef.current;
          if (!client || !sessionId) return { ok: false, message: "The agent isn't connected." };
          return sendMessage(client, sessionId, text);
        }}
      />
    </div>
  );
}

async function main() {
  const host = connectChromeHost(window);
  const wire = new SkinkWireClient(createInProcessTransport(host));
  const config = await wire.settings.config();
  const container = document.getElementById("root");
  if (!container) throw new Error("shell.xhtml is missing #root");
  createRoot(container).render(<Shell version={config.GOOSE_VERSION} wire={wire} cwd={config.GOOSE_WORKING_DIR} />);
  document.documentElement.dataset.gooseVersion = config.GOOSE_VERSION;
  document.documentElement.dataset.localMemory = String(config.localMemory);
  document.documentElement.dataset.ready = "true";
}

main().catch(error => {
  document.documentElement.dataset.readyError = typeof error?.message === "string" ? error.message : String(error);
});
