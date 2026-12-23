/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The entry point of the new UI's own bundle, behind skink.ui.next. Working
// skeleton, not the final design. It opens to the person's to-do list, not
// an empty chat: this is a user agent, not a chatbot.
//
// Connecting lives in ./boot.ts and what the list does in ./list.ts. Both
// have no DOM dependency and are tested under Node; everything below is
// thin: components that render the list and one item's TaskView
// (ui/src/agent/task.ts) as they come.

import { createPortal, flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type Dispatch, type KeyboardEvent, type SetStateAction } from "react";
import { SkinkWireClient } from "../src/wire/client.ts";
import { createInProcessTransport } from "../src/wire/inProcessTransport.ts";
import { connectChromeHost } from "./chromeHost.ts";
import { onCloseKey } from "./closeKey.ts";
import { boot, type ConnectionPhase } from "./boot.ts";
import { needsYou, TaskList, type ListState, type Sent } from "./list.ts";
import { Markdown } from "./markdown.ts";
import type { AcpClient, Item, PermissionRequest } from "../src/agent/connection.ts";
import type { TaskStore } from "../src/agent/store.ts";
import type { TaskView, TurnView } from "../src/agent/task.ts";
import { initialTaskView } from "../src/agent/task.ts";

// Plain, short, for someone who isn't a developer, and never "agent".
// "unavailable" shows CANT_START only when boot.ts passed no message of its
// own (a host-given refusal the person can act on, e.g. a sign-in problem);
// boot.ts's own doc comment on onPhase says which is which.
const CANT_START = "Skink couldn’t start. Quit Skink and open it again. If that keeps happening, install Skink again.";
const CLOSED = "Skink’s connection closed. Quit Skink and open it again.";

function phaseMessage(phase: ConnectionPhase, message: string | undefined): string {
  switch (phase) {
    // Nothing in words: the list and the box are already on screen, and a
    // blank status line for the brief moment this takes would only flash.
    case "connecting":
    case "ready":
      return "";
    case "closed":
      return CLOSED;
    case "unavailable":
      return message || CANT_START;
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

interface Agent {
  wire: SkinkWireClient;
  client: AcpClient;
  list: TaskList;
}

function useShell(wire: SkinkWireClient, cwd: string) {
  const [phase, setPhaseState] = useState<ConnectionPhase>("connecting");
  const [phaseMessageText, setPhaseMessageText] = useState<string | undefined>(undefined);
  const [agent, setAgent] = useState<Agent | null>(null);
  const [link, setLink] = useState<string | null>(null);
  // Carries the tool's input and page, which TaskView leaves out.
  const [permissionRequest, setPermissionRequest] = useState<PermissionRequest | null>(null);

  useEffect(() => {
    let list: TaskList | undefined;
    const handle = boot(wire, {
      onPhase(nextPhase, message) {
        setPhaseState(nextPhase);
        setPhaseMessageText(message);
        if (nextPhase === "closed") list?.releaseWaiting();
      },
      onReady(client, model) {
        list = new TaskList(client, cwd, model.state);
        setAgent({ wire, client, list });
        void list.start();
      },
      onModelState(model) {
        list?.setModelState(model.state);
      },
      onPermissionRequest(request) {
        setPermissionRequest(request);
        // A question waits only so long, so show it unless the person is
        // in the middle of something else.
        const state = list?.getSnapshot();
        const field = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
        const typing = !!field?.matches("textarea, input:not([type=checkbox])") && field.value !== "";
        if (state?.running && state.open === null && !typing) void list!.show(state.running);
      },
      onIncomingLink(url) {
        setLink(url);
        void list?.show(null); // the link's page shows beside the list
      },
    });
    const dispose = () => {
      handle.dispose();
      list?.dispose();
    };
    window.addEventListener("unload", dispose, { once: true });
    return () => {
      window.removeEventListener("unload", dispose);
      dispose();
    };
  }, []);

  return { phase, phaseMessageText, agent, link, permissionRequest, setPermissionRequest };
}

// useSyncExternalStore requires getSnapshot to return the same value until
// something actually changes; a fresh initialTaskView() on every call would
// read as a change on every render and loop forever.
const EMPTY_VIEW = initialTaskView();

function useTaskView(store: TaskStore | null): TaskView {
  return useSyncExternalStore(
    listener => (store ? store.subscribe(listener) : () => {}),
    () => (store ? store.getSnapshot() : EMPTY_VIEW),
  );
}

function Turn({ turn, onLink }: { turn: TurnView; onLink: (url: string) => void }) {
  return (
    <li data-testid="turn">
      {turn.question && <p data-testid="turn-question">{turn.question}</p>}
      {turn.text && (
        <div data-testid="turn-text" className="skink-answer">
          <Markdown text={turn.text} onLink={onLink} />
        </div>
      )}
      {turn.toolCalls.length > 0 && (
        <ul className="skink-tool-calls">
          {turn.toolCalls.map(call => (
            <li key={call.id} data-testid="tool-call" data-tool={call.title} data-status={call.status} data-permission={call.permission ?? ""}>
              {call.step || call.title}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function Transcript({ view, onLink }: { view: TaskView; onLink: (url: string) => void }) {
  const ref = useRef<HTMLOListElement | null>(null);
  // Whether to keep following new turns as they arrive.
  const stickToBottomRef = useRef(true);
  // Where this component itself last put scrollTop, so onScroll (below)
  // can tell its own echo from a real scroll.
  const lastSetRef = useRef(0);

  // When this component itself last snapped to the bottom, so onScroll
  // (below) can tell a late settle — small, and only ever right after one
  // of its own snaps — from a real scroll, which a person can make at any
  // time, including right after one, and of any size. A scrollbar's own
  // width settling in over more than one frame, the first time a
  // conversation grows past needing one, moves scrollTop by a few pixels
  // on its own shortly after this component's own snap already ran, with
  // nobody having touched anything.
  const lastSnapAtRef = useRef(0);

  const snapToBottom = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    lastSetRef.current = el.scrollTop;
    lastSnapAtRef.current = performance.now();
  }, []);

  // Pins to the bottom, but a real scroll can still be in flight (its own
  // 'scroll' event dispatches asynchronously, so onScroll below can still
  // be waiting to run) when a view update or a resize asks for this. If
  // scrollTop already reads well below where this component itself last
  // put it, and the valid range (scrollHeight - clientHeight) didn't
  // shrink enough on its own to explain that — a shrink is the browser's
  // own clamp, not a person, and only lowers scrollTop as far as the new
  // range allows — someone moved it, by more than any late settle this
  // component has seen in practice. Respect that now rather than
  // overriding it and having onScroll notice too late, once it already
  // snapped back under them.
  const maybeSnap = useCallback(() => {
    const el = ref.current;
    if (!el || !stickToBottomRef.current) return;
    const max = el.scrollHeight - el.clientHeight;
    if (el.scrollTop < lastSetRef.current - 20 && max >= lastSetRef.current - 20) {
      stickToBottomRef.current = false;
      return;
    }
    snapToBottom();
  }, [snapToBottom]);

  useLayoutEffect(() => {
    maybeSnap();
  }, [view, maybeSnap]);

  // The transcript's own box can also change height for reasons that have
  // nothing to do with a new turn arriving at all: the status line beside
  // it wrapping or going away, the heading or reply box changing size.
  // Nothing above re-fires for any of those, so a follow that was correct
  // when it last ran can still end up short of the bottom. A
  // ResizeObserver on this element's own box re-snaps whenever that box's
  // size changes, for any reason, but (maybeSnap's own check) only while
  // still following and only if nothing suggests a scroll already moved
  // it instead — a person who scrolled away, even by a little, must not
  // be pulled back by a resize they didn't cause. This also covers
  // reopening a conversation: the parent's own layout effect (which makes
  // #conversation-root visible at all) runs after this component's
  // children, so the layout effect above can land on a still-
  // display:none, zero-height element and do nothing; the element then
  // resizing from zero to its real size, once the parent is done, is
  // itself a resize this observer sees.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(() => maybeSnap());
    observer.observe(el);
    return () => observer.disconnect();
  }, [maybeSnap]);

  function onScroll() {
    const el = ref.current;
    if (!el) return;
    // An echo of this component's own last assignment, not something a
    // person did — leave stickToBottomRef as it was. Without this, a late
    // 'scroll' event (fired after a newer turn has already grown
    // scrollHeight again) reads as "far from the bottom" even though
    // nobody left it, and the transcript stops following for good.
    if (Math.abs(el.scrollTop - lastSetRef.current) < 1) return;
    const max = el.scrollHeight - el.clientHeight;
    // The same clamp, read here instead: scrollTop below lastSetRef with
    // the valid range having shrunk to explain it (not a person) still
    // means following holds — resync to the browser's own clamped value
    // instead of reading it as having left the bottom.
    if (el.scrollTop < lastSetRef.current - 1 && max < lastSetRef.current - 1) {
      lastSetRef.current = el.scrollTop;
      return;
    }
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 4) {
      stickToBottomRef.current = true;
      return;
    }
    // Away from the bottom, but within a small margin and soon after this
    // component's own last snap: more likely that same kind of late
    // settle than a person, who can scroll at any time, not only in the
    // instant right after a snap, and typically moves it by far more than
    // this. Redo the snap against the current (by now possibly taller
    // still) content instead of accepting a stale, short reading as
    // "left the bottom" — if a real scroll is genuinely what moved it,
    // the very next snap attempt (the next turn, or this same check
    // running again) still finds it still away and stops following then.
    if (el.scrollTop >= lastSetRef.current - 20 && performance.now() - lastSnapAtRef.current < 150) {
      snapToBottom();
      return;
    }
    stickToBottomRef.current = false;
  }

  return (
    <ol ref={ref} onScroll={onScroll} data-testid="transcript" className="skink-transcript">
      {view.turns.map((turn, index) => (
        // Turns have no id of their own on the wire; position is stable
        // for a view that only ever appends or edits its own last turn.
        <Turn key={index} turn={turn} onLink={onLink} />
      ))}
    </ol>
  );
}

interface PermissionToolCall {
  rawInput?: unknown;
  // Added by the host: which page the tool belongs to.
  _meta?: { skink?: { page?: { site: string; tool: string } | null } };
}

/** How long Allow takes to work, like Firefox's own permission dialogs: the
 * question can appear under a click that was already on its way. */
const ALLOW_DELAY_MS = 1000;

function AllowButton({ onAllow }: { onAllow: () => void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setArmed(true), ALLOW_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <button type="button" data-testid="permission-allow" disabled={!armed} onClick={onAllow}>
      Allow once
    </button>
  );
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
        <AllowButton key={waiting.requestId} onAllow={() => answer(true)} />
        <button type="button" data-testid="permission-deny" onClick={() => answer(false)}>
          Deny
        </button>
      </div>
    </div>
  );
}

/** Text that was never sent, ahead of anything typed since. */
function putBack(text: string, current: string): string {
  return current === "" ? text : `${text}\n\n${current}`;
}

function Composer({
  testId = "composer",
  label,
  action,
  disabled,
  busy = false,
  draft,
  setDraft,
  onSend,
  onStay,
  onDone,
  doneDisabled = false,
}: {
  /** The list's "add an item" box and a conversation's reply box can both
   * be on screen at once, so each needs its own test-id; "composer" stays
   * the default for the reply box. */
  testId?: string;
  label: string;
  action: string;
  disabled: boolean;
  busy?: boolean;
  draft: string;
  setDraft: Dispatch<SetStateAction<string>>;
  /** Anything but true puts the text back, for another try. */
  onSend: (text: string) => Promise<Sent>;
  /** What Shift-Enter does instead of starting a new line. */
  onStay?: (text: string) => Promise<Sent>;
  /** Adds a button that finishes the task, or empties the box if there's
   * anything in it. */
  onDone?: () => void;
  doneDisabled?: boolean;
}) {
  const [sending, setSending] = useState(false);
  const composingRef = useRef(false);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  // Ready to type as soon as it can take anything. autoFocus alone misses
  // the usual case: it mounts disabled, while the list is still loading.
  useEffect(() => {
    if (!disabled) inputRef.current?.focus();
  }, [disabled]);

  async function submit(send = onSend) {
    const text = draft.trim();
    if (!text || disabled || busy || sending) return;
    setSending(true);
    setDraft("");
    const sent = await send(text);
    setSending(false);
    if (sent === null) setDraft(current => putBack(text, current));
    // The conversation shows it already, so it gives way to anything newer.
    else if (!sent) setDraft(current => (current === "" ? text : current));
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || (event.shiftKey && !onStay)) return;
    if (event.nativeEvent.isComposing || composingRef.current) return;
    event.preventDefault();
    void submit(event.shiftKey ? onStay : onSend);
  }

  return (
    <form
      data-testid={testId}
      className="skink-composer"
      onSubmit={event => {
        event.preventDefault();
        void submit();
      }}
    >
      <label htmlFor={`skink-${testId}-input`} className="skink-visually-hidden">
        {label}
      </label>
      <textarea
        id={`skink-${testId}-input`}
        data-testid={`${testId}-input`}
        className="skink-composer-input"
        rows={2}
        value={draft}
        disabled={disabled}
        ref={inputRef}
        onChange={event => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onCompositionEnd={() => {
          composingRef.current = false;
        }}
      />
      <button type="submit" data-testid={`${testId}-send`} disabled={disabled || busy || sending || draft.trim() === ""}>
        {action}
      </button>
      {onDone && (
        <button
          type="button"
          data-testid="composer-done"
          disabled={doneDisabled}
          onClick={event => {
            if (draft !== "") {
              setDraft("");
              inputRef.current?.focus();
            } else if (event.detail < 2) {
              // The second click of a double click on Clear isn't for Done.
              onDone();
            }
          }}
        >
          {draft === "" ? "Done" : "Clear"}
        </button>
      )}
    </form>
  );
}

/** How long a ticked-off item stays, faded, so a slip can be undone. */
const FADE_MS = 5000;

/** What a row says about its run. Nothing for an item nobody has run. */
function rowStatus(item: Item, state: ListState): string {
  const id = item.identifier;
  if (state.removing.includes(id)) return state.running ? "Will be removed when Skink finishes its current task." : "Removing…";
  if (state.modelWaiting.includes(id)) return "Starts when the model has loaded.";
  if (state.queued.includes(id)) return "Waiting for its turn…";
  if (item.status === "waiting") return "Needs your answer";
  if (state.running === id) return "Working…";
  if (state.runErrors[id]) return state.runErrors[id];
  if (item.status === "failed") return "This didn't work.";
  if (item.status === "cancelled") return "Stopped.";
  if (state.unseen.includes(id)) return "Ready";
  return "";
}

function itemName(item: Item): string {
  return item.text ?? item.url ?? "";
}

/** Stop while Skink is on it. Items start by themselves, so the rest is for
 * ones that didn't finish, or were still waiting when Skink closed. */
function RunButton({ item, state, list }: { item: Item; state: ListState; list: TaskList }) {
  const id = item.identifier;
  const name = itemName(item);
  if (state.running === id || state.queued.includes(id) || state.modelWaiting.includes(id)) {
    return (
      <button type="button" data-testid="item-stop" aria-label={`Stop: ${name}`} onClick={() => list.stop(id)}>
        Stop
      </button>
    );
  }
  if (item.state !== "open" || (item.result && item.status === "idle")) return null;
  const label = item.sessionId ? "Try again" : "Start";
  return (
    <button type="button" data-testid="item-run" aria-label={`${label}: ${name}`} onClick={() => void list.run(id)}>
      {label}
    </button>
  );
}

function Row({
  item,
  state,
  list,
  disabled,
  draft,
  setDraft,
}: {
  item: Item;
  state: ListState;
  list: TaskList;
  disabled: boolean;
  /** The edit in progress, or null when there isn't one. */
  draft: string | null;
  setDraft: (draft: string | null) => void;
}) {
  const id = item.identifier;
  const name = itemName(item);
  const done = item.state === "done";
  // It can't leave the list until its work has stopped.
  const busy = state.running === id || state.queued.includes(id) || state.modelWaiting.includes(id);
  const status = rowStatus(item, state);
  // A run's own failure says more than fits in the usual two lines —
  // the only status here that can.
  const fullStatus = !!state.runErrors[id];
  const marked = needsYou(item, state);
  const open = state.open === id;
  const nameRef = useRef<HTMLButtonElement | null>(null);
  const savingRef = useRef(false);
  const rowRef = useRef<HTMLLIElement | null>(null);

  useEffect(() => {
    if (!done || busy || disabled) return;
    const timer = setTimeout(() => void list.archive(id), FADE_MS);
    return () => clearTimeout(timer);
  }, [done, busy, disabled, id, list]);

  async function remove() {
    const row = rowRef.current;
    const wasHere = !!row?.contains(document.activeElement);
    if (!(await list.remove(id)) || !wasHere) return;
    // The button is gone; don't leave the keyboard nowhere. Focus that has
    // since moved to something else stays there.
    const now = document.activeElement;
    if (!now || now === document.body || now === document.documentElement || row?.contains(now)) {
      // The list's own box, not a conversation's reply box: the list is
      // always on screen, so it's always there to receive the keyboard.
      document.querySelector<HTMLElement>("[data-testid=add-input]")?.focus();
    }
  }

  // Closing the field from the keyboard leaves focus on the item's name.
  function close(refocus: boolean) {
    const saving = savingRef.current;
    savingRef.current = true; // the field going away must not save it
    flushSync(() => setDraft(null));
    savingRef.current = saving;
    if (refocus) nameRef.current?.focus();
  }

  async function save(refocus: boolean) {
    if (draft === null || savingRef.current) return;
    savingRef.current = true;
    const saved = await list.edit(id, draft);
    savingRef.current = false;
    if (saved) close(refocus); // otherwise what they typed stays, to fix
  }

  return (
    <li ref={rowRef} data-testid="item" data-state={item.state} data-status={item.status ?? ""} data-open={open || undefined} className="skink-item">
      <fieldset disabled={disabled || state.removing.includes(id)}>
        <legend className="skink-visually-hidden">{name}</legend>
        <input
          type="checkbox"
          data-testid="item-check"
          aria-label={`Done: ${name}`}
          checked={done}
          // Ticking the open row does what its own Done button does:
          // finish() closes the conversation at once if this is the one
          // open, through the same list method, rather than leaving the
          // reply box behind for some later pass (list.archive()) to pull
          // out from under whoever's still typing. Unticking is still a
          // plain tick(false): there's nothing open to close.
          onChange={event => void (event.target.checked && open ? list.finish(id) : list.tick(id, event.target.checked))}
        />
        <span className="skink-item-mark">{marked && <span id={`needs-you-${id}`} role="img" aria-label="Needs you" title="Needs you" />}</span>
        <div className="skink-item-body">
          {draft === null ? (
            <button type="button" ref={nameRef} data-testid="item-open" className="skink-item-name" aria-describedby={marked ? `needs-you-${id}` : undefined} aria-current={open ? "true" : undefined} onClick={() => void list.show(id)}>
              {name}
            </button>
          ) : (
            <input
              data-testid="item-edit-input"
              aria-label={`Edit: ${name}`}
              className="skink-item-edit"
              autoFocus
              value={draft}
              onChange={event => setDraft(event.target.value)}
              onBlur={() => void save(false)}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter") void save(true);
                if (event.key === "Escape") close(true);
              }}
            />
          )}
          <div aria-live="polite">
            {status && (
              <p data-testid="item-status" className={fullStatus ? "skink-item-note skink-item-note-full" : "skink-item-note"}>
                {status}
              </p>
            )}
          </div>
        </div>
        <div className="skink-item-actions">
          <RunButton item={item} state={state} list={list} />
          {!done && (
            <button type="button" data-testid="item-edit" aria-label={`Edit: ${name}`} onClick={() => setDraft(item.text ?? "")}>
              Edit
            </button>
          )}
          <button type="button" data-testid="item-remove" aria-label={`Remove: ${name}`} onClick={() => void remove()}>
            Remove
          </button>
        </div>
      </fieldset>
    </li>
  );
}

function Conversation({
  item,
  state,
  agent,
  disabled,
  draft,
  setDraft,
  permissionRequest,
  setPermissionRequest,
}: {
  item: Item;
  state: ListState;
  agent: Agent;
  disabled: boolean;
  draft: string;
  setDraft: Dispatch<SetStateAction<string>>;
  permissionRequest: PermissionRequest | null;
  setPermissionRequest: (request: PermissionRequest | null) => void;
}) {
  const { wire, client, list } = agent;
  const openLink = useCallback((url: string) => void wire.links.open(url).catch(() => {}), [wire]);
  const id = item.identifier;
  const view = useTaskView(list.conversation(id));
  const busy = state.running === id || state.queued.includes(id) || state.modelWaiting.includes(id);

  useEffect(() => {
    if (permissionRequest?.sessionId === item.sessionId && view.waiting?.requestId !== permissionRequest?.requestId) {
      setPermissionRequest(null);
    }
  }, [permissionRequest, view.waiting, item.sessionId, setPermissionRequest]);

  const headingId = `conversation-title-${id}`;
  return (
    // A region, not a second <main>: the list (below) is the document's
    // one main landmark. Named by its own heading, an h2 under the one
    // page h1 (the list's own), not a second top-level heading.
    <section className="skink-conversation" data-testid="conversation" aria-labelledby={headingId}>
      <div className="skink-item-head">
        <h2 id={headingId}>{itemName(item)}</h2>
        {!disabled && <RunButton item={item} state={state} list={list} />}
      </div>
      <Transcript view={view} onLink={openLink} />
      <p data-testid="task-status" data-status={view.status} className="skink-task-status" aria-live="polite">
        {disabled ? "" : rowStatus(item, state) || taskStatusMessage(view.status)}
      </p>
      {!disabled && <PermissionPrompt view={view} request={permissionRequest} client={client} />}
      <Composer
        label="Reply"
        action="Send"
        // Stopped before it started: there's no conversation to reply to.
        disabled={disabled || (!busy && !item.sessionId)}
        busy={busy}
        draft={draft}
        setDraft={setDraft}
        onSend={text => list.run(id, text)}
        onDone={() => void list.finish(id)}
        doneDisabled={disabled}
      />
    </section>
  );
}

/** The shell lays pages out itself; the wire only needs a place to be given. */
const HERE = { left: 0, top: 0, width: 0, height: 0 };

// The open item's conversation portals here (shell.xhtml), a sibling of
// #panes, so the list and the conversation can both be on screen at once.
const conversationRootOrNull = document.getElementById("conversation-root");
if (!conversationRootOrNull) throw new Error("shell.xhtml is missing #conversation-root");
const CONVERSATION_ROOT: HTMLElement = conversationRootOrNull;

const EMPTY_LIST_STATE: ListState = {
  items: null, running: null, queued: [], modelWaiting: [], removing: [], unseen: [], open: null, error: null,
  runErrors: {},
};

/** Before the agent connects there's no `TaskList` yet, so this falls back
 * to a snapshot that never changes — same trick as `useTaskView` above. */
function useListState(list: TaskList | null): ListState {
  return useSyncExternalStore(
    listener => (list ? list.subscribe(listener) : () => {}),
    () => (list ? list.getSnapshot() : EMPTY_LIST_STATE),
  );
}

/** On screen from the first frame, before `agent` exists: guarded inside,
 * not skipped by a conditional mount, so no hook here runs conditionally. */
function ListScreen({
  agent,
  disabled,
  draft,
  setDraft,
  permissionRequest,
  setPermissionRequest,
}: {
  agent: Agent | null;
  disabled: boolean;
  draft: string;
  setDraft: Dispatch<SetStateAction<string>>;
  permissionRequest: PermissionRequest | null;
  setPermissionRequest: (request: PermissionRequest | null) => void;
}) {
  const wire = agent?.wire ?? null;
  const list = agent?.list ?? null;
  const state = useListState(list);
  const open = state.items?.find(item => item.identifier === state.open);
  // An item's pages show with it, and close when it leaves the list.
  const viewed = open ? (open.sessionId ?? "") : null;
  const openId = open?.identifier;
  const viewedRef = useRef<string | null>(null);
  useEffect(() => {
    viewedRef.current = viewed;
    if (wire && viewed !== null) void wire.panes.place(viewed, HERE).catch(() => {});
  }, [wire, viewed, openId]);
  // Only when the item changes, not when it gets its session: that is how
  // the host knows a page beside the list now belongs to this item.
  useEffect(() => () => {
    if (wire && viewedRef.current !== null) void wire.panes.place(viewedRef.current, null).catch(() => {});
  }, [wire, openId]);
  const sessionsRef = useRef<string[]>([]);
  useEffect(() => {
    if (!wire || !state.items) return;
    const sessions = state.items.flatMap(item => item.sessionId ?? []);
    for (const gone of sessionsRef.current.filter(session => !sessions.includes(session))) {
      void wire.panes.close(gone).catch(() => {});
    }
    sessionsRef.current = sessions;
  }, [wire, state.items]);
  // The conversation renders exactly when open && agent && list (below);
  // the root's own "open" attribute, which the shell's layout reads, is
  // kept exactly in step with that, not just with which item is open.
  const conversationShown = open !== undefined && !!agent && !!list;
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute("open", conversationShown);
  }, [conversationShown]);
  // The list's own box never unmounts, so nothing else puts the keyboard
  // there on its own when a conversation closes.
  const wasOpenRef = useRef(conversationShown);
  useEffect(() => {
    if (wasOpenRef.current && !conversationShown) {
      document.querySelector<HTMLElement>("[data-testid=add-input]")?.focus();
    }
    wasOpenRef.current = conversationShown;
  }, [conversationShown]);
  // Replies and edits are by item; the main composer's own draft is lifted
  // to Shell, so it survives the agent not existing yet.
  const [replies, setReplies] = useState<Record<string, string>>({});
  const [edits, setEdits] = useState<Record<string, string | null>>({});
  const asking = state.items?.find(item => item.status === "waiting" && item !== open);

  // Enter before `list` exists queues the text, sent once it shows up
  // unless setDraftTracked (below) sees a real edit first.
  const pendingSendRef = useRef<{ text: string; stay: boolean } | null>(null);
  // A real edit (any plain string other than the queued text, "" included
  // — emptying the box is still an edit) abandons the queued send;
  // Composer's own clear/restore are never a plain string at this point.
  function setDraftTracked(value: SetStateAction<string>): void {
    const pending = pendingSendRef.current;
    if (pending && typeof value === "string" && value !== pending.text) {
      pendingSendRef.current = null;
    }
    setDraft(value);
  }
  useEffect(() => {
    const pending = pendingSendRef.current;
    if (!list || !pending) return;
    pendingSendRef.current = null;
    setDraft("");
    void list.ask(pending.text, pending.stay).then(sent => {
      if (!sent) setDraft(current => putBack(pending.text, current));
    });
  }, [list, setDraft]);
  function trySend(text: string, stay: boolean): Promise<Sent> {
    if (list) return list.ask(text, stay);
    pendingSendRef.current = { text, stay };
    return Promise.resolve(false); // Composer restores the text; the effect above sends it for real
  }

  return (
    <>
      {state.error && (
        <p data-testid="list-error" className="skink-error" role="alert">
          {state.error}
        </p>
      )}
      <div role="alert" className="skink-asking-area">
        {asking && !disabled && list && (
          <button type="button" data-testid="asking" className="skink-asking" onClick={() => void list.show(asking.identifier)}>
            Needs your answer: {itemName(asking)}
          </button>
        )}
      </div>
      {
        // Always rendered, from the first frame, agent or not: full width
        // until an item is open, then a column beside it. Switching
        // conversations is clicking a different row, below, which stays
        // on screen the whole time.
      }
      <main className="skink-list">
        <h1 data-testid="list-heading">What’s next?</h1>
        <Composer
          testId="add"
          label="What’s next?"
          action="Go"
          disabled={false}
          draft={draft}
          setDraft={setDraftTracked}
          onSend={text => trySend(text, false)}
          onStay={text => trySend(text, true)}
        />
        <ul data-testid="list">
          {list &&
            state.items?.map(item => (
              <Row
                key={item.identifier}
                item={item}
                state={state}
                list={list}
                disabled={disabled}
                draft={edits[item.identifier] ?? null}
                setDraft={next => setEdits(all => ({ ...all, [item.identifier]: next }))}
              />
            ))}
        </ul>
      </main>
      {open &&
        agent &&
        list &&
        createPortal(
          <div className="skink-pane-root">
            <Conversation
              key={open.identifier}
              item={open}
              state={state}
              agent={agent}
              disabled={disabled}
              draft={replies[open.identifier] ?? ""}
              setDraft={next =>
                setReplies(all => {
                  const id = open.identifier;
                  return { ...all, [id]: typeof next === "function" ? next(all[id] ?? "") : next };
                })
              }
              permissionRequest={permissionRequest}
              setPermissionRequest={setPermissionRequest}
            />
          </div>,
          CONVERSATION_ROOT,
        )}
    </>
  );
}

function Shell({ version, wire, cwd }: { version: string; wire: SkinkWireClient; cwd: string }) {
  const { phase, phaseMessageText, agent, link, permissionRequest, setPermissionRequest } = useShell(wire, cwd);
  const ready = phase === "ready";
  // Lifted above ListScreen so what's typed before the agent exists is
  // still there once it does.
  const [draft, setDraft] = useState("");

  // Tasks are this window's tabs, so closing one finishes it.
  useEffect(
    () =>
      onCloseKey(() => {
        const open = agent?.list.getSnapshot().open ?? null;
        if (open === null) window.close();
        else void (ready ? agent!.list.finish(open) : agent!.list.show(null));
      }),
    [agent, ready],
  );

  return (
    <div id="skink-next-shell" className="skink-pane-root" data-goose-version={version}>
      <p className="skink-visually-hidden">Skink {version}</p>
      <p
        data-testid="agent-status"
        role="status"
        data-state={phase}
        className={ready ? "skink-visually-hidden" : "skink-status"}
      >
        {phaseMessage(phase, phaseMessageText)}
      </p>
      {link && (
        <p data-testid="incoming-link" className="skink-incoming-link">
          {link}
        </p>
      )}
      <ListScreen
        agent={agent}
        disabled={!ready}
        draft={draft}
        setDraft={setDraft}
        permissionRequest={permissionRequest}
        setPermissionRequest={setPermissionRequest}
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
