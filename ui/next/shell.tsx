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
import { useContext, createContext, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type Dispatch, type KeyboardEvent, type SetStateAction } from "react";
import { SkinkWireClient } from "../src/wire/client.ts";
import { createInProcessTransport } from "../src/wire/inProcessTransport.ts";
import { connectChromeHost } from "./chromeHost.ts";
import { onCloseKey } from "./closeKey.ts";
import { boot, type ConnectionPhase } from "./boot.ts";
import { needsYou, TaskList, type ListState, type Sent } from "./list.ts";
import { Markdown } from "./markdown.ts";
import type { AcpClient, Item, PermissionRequest, Suggestion } from "../src/agent/connection.ts";
import { ModelChoice, type ChoiceState, type Place } from "./choice.ts";
import { ChoiceScreen } from "./ChoiceScreen.tsx";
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

function modelChoice(wire: SkinkWireClient, ready: () => void): ModelChoice {
  return new ModelChoice({
    async choose(place, onProgress, address) {
      const stop = wire.providers.onModelProgress(onProgress);
      try {
        const result = await wire.providers.chooseProvider(place, address);
        const error = (result as { error?: unknown } | null)?.error;
        if (typeof error === "string") throw new Error(error);
        return result === true;
      } finally {
        stop();
      }
    },
    cancel: () => void wire.providers.cancelModel().catch(() => {}),
    ready,
  });
}

const STARTING: Record<Place, string> = {
  local: "Starting the download",
  otari: "Connecting",
  chatgpt: "Waiting for you to sign in",
};

/** What a task waiting for a model says. */
function waitingNote({ asking, working, progress }: ChoiceState): string {
  if (working) return `${progress ?? STARTING[working]}. Starts when done.`.replace("….", "…");
  return asking ? "Waiting for you to choose where Skink’s AI runs." : "Starts when the model has loaded.";
}
const WaitingNote = createContext("");

function useShell(wire: SkinkWireClient, cwd: string) {
  const listRef = useRef<TaskList | undefined>(undefined);
  const chosenRef = useRef(false);
  // The list of an agent that has closed, and the tasks it was holding.
  const closedRef = useRef<TaskList | undefined>(undefined);
  const heldRef = useRef<ReturnType<TaskList["release"]>>([]);
  // The task that was open when an agent closed. The next one opens it again.
  const openRef = useRef<string | null>(null);
  const [replacing, setReplacing] = useState(false);
  // Goes up when a model is chosen with no agent to use it, to start one.
  const [boots, setBoots] = useState(0);
  const [model, setModel] = useState("");
  const [missing, setMissing] = useState(false);
  const nameModel = () => void wire.providers.chatModel().then(setModel, () => {});
  const [choice] = useState(() => modelChoice(wire, () => {
    chosenRef.current = true;
    setMissing(false);
    nameModel();
    if (listRef.current) listRef.current.setModelState("ready");
    else {
      heldRef.current.push(...(closedRef.current?.release() ?? []));
      closedRef.current = undefined;
      setBoots(count => count + 1);
    }
  }));
  const [phase, setPhaseState] = useState<ConnectionPhase>("connecting");
  const [phaseMessageText, setPhaseMessageText] = useState<string | undefined>(undefined);
  const [agent, setAgent] = useState<Agent | null>(null);
  const [link, setLink] = useState<string | null>(null);
  // Carries the tool's input and page, which TaskView leaves out.
  const [permissionRequest, setPermissionRequest] = useState<PermissionRequest | null>(null);

  useEffect(() => {
    let list: TaskList | undefined;
    const reopen = openRef.current;
    let shown = false;
    const handle = boot(wire, {
      onPhase(nextPhase, message) {
        setPhaseState(nextPhase);
        setPhaseMessageText(message);
        if (nextPhase === "closed") {
          // What waits for the answer about a model can still get one, and
          // then runs on another agent. Nothing else will start now.
          if (choice.wanted) closedRef.current = listRef.current;
          else list?.releaseWaiting();
          listRef.current = undefined;
          if (shown) openRef.current = list?.getSnapshot().open ?? null;
        }
        // The agent they were handed to is gone: their text goes back in the box.
        if (nextPhase === "closed" || nextPhase === "unavailable") for (const { resolve } of heldRef.current.splice(0)) resolve(null);
      },
      onReady(client, model) {
        list = new TaskList(client, cwd, model.state,
          async () => (await choice.ask()) || (choice.getSnapshot().error ?? false));
        listRef.current = list;
        chosenRef.current = false;
        list.setModelState(model.state, model.reason);
        setMissing(model.reason === "model_missing");
        nameModel();
        // A download or sign-in that tasks asked for shows on them, so it
        // stops with the last of them.
        const { subscribe, getSnapshot } = list;
        subscribe(() => {
          if (choice.forTasks && !getSnapshot().modelWaiting.length) choice.cancel();
        });
        const starting = list;
        const show = () => {
          shown = true;
          setAgent({ wire, client, list: starting });
        };
        // With a task open, the closed agent's list stays on screen until
        // this one has the task too, so nothing moves in between.
        if (reopen === null) show();
        else setReplacing(true);
        void starting.start().then(() => {
          if (reopen !== null) {
            setReplacing(false);
            if (listRef.current === starting) {
              void starting.show(reopen);
              show();
            }
          }
          for (const { id, followUp, resolve } of heldRef.current.splice(0)) void starting.run(id, followUp).then(resolve);
        });
      },
      onModelState(model) {
        // Another model has been chosen since, so this one's isn't news.
        if (chosenRef.current) return;
        list?.setModelState(model.state, model.reason);
        setMissing(model.reason === "model_missing");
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
      listRef.current = undefined;
    };
    window.addEventListener("unload", dispose, { once: true });
    return () => {
      window.removeEventListener("unload", dispose);
      dispose();
    };
  }, [boots]);

  return { phase: replacing && phase === "ready" ? "connecting" as const : phase, phaseMessageText, agent, choice, model: missing ? "" : model, link, permissionRequest, setPermissionRequest };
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

// Following the bottom as turns arrive, holding a scrolled-up position as
// later ones grow underneath it, starting a short conversation at the top
// and a long one at the bottom, surviving a resize or being hidden and
// shown again: all of this is shell.css's own layout (.skink-transcript,
// reversed, around .skink-transcript-list), not this component's job.
function Transcript({ view, onLink }: { view: TaskView; onLink: (url: string) => void }) {
  return (
    <div data-testid="transcript" className="skink-transcript">
      <ol className="skink-transcript-list">
        {view.turns.map((turn, index) => (
          // Turns have no id of their own on the wire; position is stable
          // for a view that only ever appends or edits its own last turn.
          <Turn key={index} turn={turn} onLink={onLink} />
        ))}
      </ol>
    </div>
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
  onClose,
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
  /** While doneDisabled is for a reason this stays stuck for (no agent
   * to reach), the same button instead reads Close and does this, so
   * there's always a way out besides Cmd-W: it finishes nothing and
   * leaves the draft as it was. */
  onClose?: () => void;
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
          disabled={doneDisabled && !onClose}
          onClick={event => {
            if (doneDisabled && onClose) onClose();
            else if (draft !== "") {
              setDraft("");
              inputRef.current?.focus();
            } else if (event.detail < 2) {
              // The second click of a double click on Clear isn't for Done.
              onDone();
            }
          }}
        >
          {doneDisabled && onClose ? "Close" : draft === "" ? "Done" : "Clear"}
        </button>
      )}
    </form>
  );
}

/** How long a ticked-off item stays, faded, so a slip can be undone. */
const FADE_MS = 5000;

/** What a row says about its run. Nothing for an item nobody has run. */
function rowStatus(item: Item, state: ListState, waiting: string): string {
  const id = item.identifier;
  if (state.removing.includes(id)) return state.running ? "Will be removed when Skink finishes its current task." : "Removing…";
  if (state.modelWaiting.includes(id)) return waiting;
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
  const status = rowStatus(item, state, useContext(WaitingNote));
  const marked = needsYou(item, state);
  const open = state.open === id;
  const nameRef = useRef<HTMLButtonElement | null>(null);
  const savingRef = useRef(false);
  const rowRef = useRef<HTMLLIElement | null>(null);

  useEffect(() => {
    // Reopened to add something: not archived while open, and the five
    // seconds start again once it's closed, not from whenever it first
    // finished.
    if (!done || busy || disabled || open) return;
    const timer = setTimeout(() => void list.archive(id), FADE_MS);
    return () => clearTimeout(timer);
  }, [done, busy, disabled, open, id, list]);

  // A task becoming open — by a click, by Enter adding it, or any other
  // way — brings its own row into view, moving as little as possible.
  // Opening also narrows the list to its own column, rewrapping every
  // row's own name and so changing its height and position: a frame,
  // not this same effect, so it reads where the row ends up once that
  // reflow (elsewhere in the tree, its own effect) has already applied,
  // not before.
  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => rowRef.current?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(raf);
  }, [open]);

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
          {/* Never cut, whatever the status: a fixed one is one of a
              short, known set of sentences that must always be fully
              visible, and a run's own failure (test_too_little_memory_
              still_lets_the_list_work) must stay in plain, readable
              words too — nothing here currently needs shortening. */}
          {/* A download's every percent would be read aloud. */}
          <div aria-live={state.modelWaiting.includes(id) ? "off" : "polite"}>
            {status && (
              <p data-testid="item-status" className="skink-item-note skink-item-note-full">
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

/** Something Skink offers. No checkbox and no way to open it, because it
 * isn't the person's until they start it. */
function SuggestionRow({ suggestion, list, disabled }: { suggestion: Suggestion; list: TaskList; disabled: boolean }) {
  const { identifier: id, reason } = suggestion;
  const name = suggestion.text ?? suggestion.url ?? "";
  const rowRef = useRef<HTMLLIElement | null>(null);

  function settle(change: () => Promise<unknown>) {
    const wasHere = rowRef.current?.contains(document.activeElement);
    void change();
    // The button is going; don't leave the keyboard nowhere.
    if (wasHere) document.querySelector<HTMLElement>("[data-testid=add-input]")?.focus();
  }

  return (
    <li ref={rowRef} data-testid="suggestion" className="skink-item skink-suggestion">
      <fieldset disabled={disabled}>
        <legend className="skink-visually-hidden">Suggestion: {name}</legend>
        <div className="skink-item-body">
          <p data-testid="suggestion-name">{name}</p>
          {reason && (
            <p data-testid="suggestion-reason" className="skink-item-note">
              {reason}
            </p>
          )}
        </div>
        <div className="skink-item-actions">
          <button type="button" data-testid="suggestion-accept" aria-label={`Start: ${name}`} onClick={() => settle(() => list.accept(id))}>
            Start
          </button>
          <button type="button" data-testid="suggestion-dismiss" aria-label={`Dismiss: ${name}`} onClick={() => settle(() => list.dismiss(id))}>
            Dismiss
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
  const waiting = useContext(WaitingNote);
  const busy = state.running === id || state.queued.includes(id) || state.modelWaiting.includes(id);

  useEffect(() => {
    if (permissionRequest?.sessionId === item.sessionId && view.waiting?.requestId !== permissionRequest?.requestId) {
      setPermissionRequest(null);
    }
  }, [permissionRequest, view.waiting, item.sessionId, setPermissionRequest]);

  // Stopped before it started: there's no conversation to reply to.
  const unstarted = !busy && !item.sessionId;
  useEffect(() => {
    // The reply box had the keyboard and can't keep it.
    const focused = document.activeElement;
    if (!disabled && unstarted && (!focused?.closest("#root, #conversation-root") || focused.matches(":disabled"))) {
      document.querySelector<HTMLElement>("[data-testid=add-input]")?.focus();
    }
  }, [disabled, unstarted]);

  const headingId = `conversation-title-${id}`;
  return (
    // A region, not a second <main>: the list (below) is the document's
    // one main landmark. Named by its own heading, an h2 under the one
    // page h1 (the list's own), not a second top-level heading.
    <section className="skink-conversation" data-testid="conversation" aria-labelledby={headingId}>
      <div className="skink-item-head">
        {/* tabIndex: shell.css bounds this heading's own height for a
            long name, scrolling inside it — reachable from the keyboard,
            since a heading isn't in the tab order on its own. */}
        <h2 id={headingId} tabIndex={0}>{itemName(item)}</h2>
        {!disabled && <RunButton item={item} state={state} list={list} />}
      </div>
      <Transcript view={view} onLink={openLink} />
      <p data-testid="task-status" data-status={view.status} className="skink-task-status" aria-live={state.modelWaiting.includes(id) ? "off" : "polite"}>
        {disabled ? "" : rowStatus(item, state, waiting) || taskStatusMessage(view.status)}
      </p>
      {!disabled && <PermissionPrompt view={view} request={permissionRequest} client={client} />}
      <Composer
        label="Reply"
        action="Send"
        disabled={disabled || unstarted}
        busy={busy}
        draft={draft}
        setDraft={setDraft}
        onSend={text => list.run(id, text)}
        onDone={() => void list.finish(id)}
        doneDisabled={disabled}
        onClose={() => void list.show(null)}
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
  items: null, suggestions: [], running: null, queued: [], modelWaiting: [], removing: [], unseen: [], open: null, error: null,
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
  // When a conversation closes, the keyboard goes to the list's own box if
  // it was in the conversation (gone by now, so it's nowhere) or in the
  // task's page (still there, but hidden next). Anywhere else, such as the
  // checkbox that closed it, it stays.
  const wasOpenRef = useRef(conversationShown);
  useEffect(() => {
    if (wasOpenRef.current && !conversationShown) {
      const now = document.activeElement;
      if (!now || now === document.body || now === document.documentElement || now.closest("#panes")) {
        document.querySelector<HTMLElement>("[data-testid=add-input]")?.focus();
      }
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
          {list &&
            state.suggestions.map(suggestion => (
              <SuggestionRow key={suggestion.identifier} suggestion={suggestion} list={list} disabled={disabled} />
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
  const { phase, phaseMessageText, agent, choice, model, link, permissionRequest, setPermissionRequest } = useShell(wire, cwd);
  const ready = phase === "ready";
  const choosing = useSyncExternalStore(choice.subscribe, choice.getSnapshot);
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
      <WaitingNote value={waitingNote(choosing)}>
        <ListScreen
          agent={agent}
          disabled={!ready}
          draft={draft}
          setDraft={setDraft}
          permissionRequest={permissionRequest}
          setPermissionRequest={setPermissionRequest}
        />
      </WaitingNote>
      <p className="skink-model">
        {choosing.working ? (
          <>
            <span data-testid="model-progress">{choosing.progress ?? `${STARTING[choosing.working]}…`}</span>
            <button type="button" data-testid="model-cancel" onClick={() => choice.cancel()}>
              Cancel
            </button>
          </>
        ) : (
          <>
            {choosing.error && !choosing.asking ? (
              <span role="alert" data-testid="model-error">The download didn’t finish.</span>
            ) : (
              <span data-testid="model-name">Skink’s AI: {model || "not set up yet"}</span>
            )}
            <button type="button" data-testid="model-change" onClick={() => choice.change()}>
              {choosing.error && !choosing.asking ? "Try again" : model ? "Change" : "Set up"}
            </button>
          </>
        )}
      </p>
      <ChoiceScreen choice={choice} servers={() => wire.otariSearch.chatServers() as Promise<string[]>} />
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
