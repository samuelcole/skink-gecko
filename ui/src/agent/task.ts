/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A pure reducer from the agent's own messages (./connection.ts's
// `SessionUpdate` and `TaskNotification`) to one session's `TaskView`. It
// holds nothing the agent doesn't already keep: every field here is either
// carried verbatim from a `session/update`/`_skink/task` push or assembled
// by concatenating the text chunks those pushes stream. There is no cache,
// no id beyond what the wire already gave a tool call or a permission
// request, and no step that can't be redone: folding the exact same pushes
// over `initialTaskView()` again — as a `session/load` replay does — must
// produce an equal `TaskView`, which is what lets this device and another
// one watching the same task agree after either reconnects.

import type { ChunkContent, HandBack, Passage, PermissionOutcome, StepPart, SessionUpdate, TaskNotification, TaskStatus, TaskWaiting } from "./connection.ts";

export interface ToolCallView {
  id: string;
  title: string;
  kind: string;
  status: string;
  permission?: PermissionOutcome;
  /** What the call does, in the agent's words. Absent for a tool it has none for. */
  step?: string;
  /** Not done, because the person was using the page. Its status is "failed". */
  left?: boolean;
  /** What a call that does several things has done so far, in order. */
  steps?: StepPart[];
  /** The page's own words that it marked. */
  passage?: Passage;
}

export interface TurnView {
  question: string;
  /** The person typed the question. Absent if that isn't known. */
  typed?: true;
  text: string;
  toolCalls: ToolCallView[];
  stopReason?: string;
  /** The answer left a step to the person, and it can be taken up again. */
  handBack?: HandBack;
  /** The answer was cut short, and the person can ask for the rest. */
  goOn?: true;
}

export interface TaskView {
  identifier: string;
  status: TaskStatus;
  turns: TurnView[];
  waiting?: TaskWaiting;
  /** How many pushes this view couldn't fold in — a well-formed push the
   * connection dispatched, but this reducer had nothing to attach to a
   * turn's own tool call (see applyToolCallUpdate) or no text to render
   * (a "text" chunk with no `text`). Absent, not zero, when nothing's
   * been dropped, so a view nothing ever went wrong for still compares
   * equal to a plain `{identifier, status, turns}` literal. A UI can
   * watch this (together with AcpClient's own `droppedMessageCount`, for
   * pushes malformed enough never to reach a reducer at all) to show a
   * "this view may be incomplete" state. */
  dropped?: number;
}

/** The two kinds of agent message the reducer folds, already unwrapped to
 * one session (routing by `sessionId` is ./store.ts's job, not this pure
 * function's). */
export type AgentEvent = { kind: "update"; update: SessionUpdate } | { kind: "task"; task: TaskNotification };

export function initialTaskView(): TaskView {
  return { identifier: "", status: "idle", turns: [] };
}

/** What Skink is taking up again once the page is handed back ("Opening
 * oakhill.example"), until its first step or words say so themselves. A turn
 * with no words of the person's is one that began that way. */
export function takingUp({ status, turns }: TaskView): string | undefined {
  const last = turns.at(-1);
  if (status !== "running" || !last || last.question || last.text || last.toolCalls.length > 0) return undefined;
  return turns.at(-2)?.handBack?.doing;
}

export function reduceTask(view: TaskView, event: AgentEvent): TaskView {
  return event.kind === "task" ? applyTask(view, event.task) : applyUpdate(view, event.update);
}

function applyTask(view: TaskView, task: TaskNotification): TaskView {
  const turns = task.stopReason !== undefined ? withLastTurnStopReason(view.turns, task.stopReason) : view.turns;
  // `waiting` is only ever present on the returned view when the push
  // itself carried one: an absent `waiting` key (not a present one set to
  // `undefined`) is what lets a plain `{ identifier, status, turns }`
  // object literal — the shape a fresh view, or one with nothing waiting,
  // actually has — compare equal to this.
  return {
    identifier: task.identifier,
    status: task.status,
    turns,
    ...(task.waiting !== undefined ? { waiting: task.waiting } : {}),
    ...(view.dropped !== undefined ? { dropped: view.dropped } : {}),
  };
}

function withDrop(view: TaskView): TaskView {
  return { ...view, dropped: (view.dropped ?? 0) + 1 };
}

function withLastTurnStopReason(turns: TurnView[], stopReason: string): TurnView[] {
  if (turns.length === 0) return turns;
  const last = turns[turns.length - 1]!;
  if (last.stopReason === stopReason) return turns;
  const copy = turns.slice();
  copy[copy.length - 1] = { ...last, stopReason };
  return copy;
}

function applyUpdate(view: TaskView, update: SessionUpdate): TaskView {
  switch (update.sessionUpdate) {
    case "user_message_chunk":
      return applyChunk(view, update.content, (turns, text) => appendUserChunk(turns, text, update._meta?.skink?.typed === true));
    case "agent_message_chunk":
      return applyChunk(view, update.content, (turns, text) => appendAgentChunk(turns, text, update._meta?.skink));
    case "tool_call":
      return { ...view, turns: appendToolCall(view.turns, update.toolCallId, update.title, update.kind, update.status, update._meta?.skink?.step) };
    case "tool_call_update": {
      const call = findToolCall(view.turns, update.toolCallId);
      if (!call) {
        // The agent always opens a tool call (tool_call) before it ever
        // updates one. An update for an id this view never saw opened
        // means an earlier push — most likely that very tool_call — was
        // missed or dropped, so there's nothing to safely attach this
        // one to either: dropped and counted, not folded in as a tool
        // call row that was never really announced.
        return withDrop(view);
      }
      let meta = update._meta?.skink;
      // Before the agent had a close step, only its live result distinguished
      // keeping the page from closing it. Don't guess on a replay without it.
      if (call.title === "pages__webpane_close" && !meta?.step) {
        const content = "content" in update && update.content;
        const text = Array.isArray(content) && content[0]?.content?.text;
        const step = update.status === "failed" ? "Couldn't close the page" :
          text === "Kept the page open" || text === "Closed the page" ? text : undefined;
        if (step) meta = { ...meta, step };
      }
      return {
        ...view,
        turns: applyToolCallUpdate(view.turns, update.toolCallId, update.status, meta),
      };
    }
    default:
      return view;
  }
}

/** A message chunk's own `content`: only `type === "text"` is folded into
 * the question/answer text a turn renders — some other content kind the
 * agent may ever add is accepted on the wire (see ChunkContent) but has
 * nothing here to render it as, so it's ignored, not an error. A "text"
 * chunk with no actual `text`, though, is malformed: dropped and counted. */
function applyChunk(view: TaskView, content: ChunkContent, append: (turns: TurnView[], text: string) => TurnView[]): TaskView {
  if (content.type !== "text") return view;
  if (typeof content.text !== "string") return withDrop(view);
  return { ...view, turns: append(view.turns, content.text) };
}

function emptyTurn(): TurnView {
  return { question: "", text: "", toolCalls: [] };
}

/** A turn that has already received any agent activity (text or a tool
 * call) or has already ended (`stopReason` set) is done receiving its
 * question: the next `user_message_chunk` starts a new turn. Until then,
 * further chunks extend the same streamed question. */
function turnIsOpenForQuestion(turn: TurnView): boolean {
  return turn.text.length === 0 && turn.toolCalls.length === 0 && turn.stopReason === undefined;
}

function appendUserChunk(turns: TurnView[], text: string, typed: boolean): TurnView[] {
  const last = turns[turns.length - 1];
  if (!last || !turnIsOpenForQuestion(last)) return [...turns, { ...emptyTurn(), question: text, ...(typed ? { typed } : {}) }];
  const copy = turns.slice();
  const { typed: before, ...rest } = last;
  // All of it was typed, or it counts as not typed.
  copy[copy.length - 1] = { ...rest, question: last.question + text, ...(before && typed ? { typed } : {}) };
  return copy;
}

function appendAgentChunk(turns: TurnView[], text: string, meta?: { handBack?: HandBack; goOn?: boolean }): TurnView[] {
  const offer = { ...(meta?.handBack ? { handBack: meta.handBack } : {}), ...(meta?.goOn ? { goOn: true as const } : {}) };
  if (turns.length === 0) return [{ ...emptyTurn(), text, ...offer }];
  const last = turns[turns.length - 1]!;
  const copy = turns.slice();
  copy[copy.length - 1] = { ...last, text: last.text + text, ...offer };
  return copy;
}

/** Find-and-replace a single tool call, wherever it is (the last turn
 * holding it, searched from the most recent turn back), leaving everything
 * else untouched. Shared by `appendToolCall` and `applyToolCallUpdate`
 * below so both go through the same splice. An id not found in any turn
 * is left alone — the caller decides what that means. */
function updateToolCallFields(turns: TurnView[], id: string, updater: (current: ToolCallView) => ToolCallView): TurnView[] {
  for (let t = turns.length - 1; t >= 0; t--) {
    const idx = turns[t]!.toolCalls.findIndex(tc => tc.id === id);
    if (idx === -1) continue;
    const copy = turns.slice();
    const toolCalls = copy[t]!.toolCalls.slice();
    toolCalls[idx] = updater(toolCalls[idx]!);
    copy[t] = { ...copy[t]!, toolCalls };
    return copy;
  }
  return turns;
}

function appendToolCall(turns: TurnView[], id: string, title: string, kind: string, status: string, step?: string): TurnView[] {
  const base = turns.length === 0 ? [emptyTurn()] : turns;
  // A duplicate `tool_call` open for an id already recorded — a replay
  // burst re-sending the same push — only ever needs title/kind applied:
  // tool_call is the one push that carries those, but status only ever
  // moves forward through a tool_call_update, so a repeat of the open
  // itself must not regress it.
  if (findToolCall(base, id)) return updateToolCallFields(base, id, current => ({ ...current, title, kind }));
  const last = base[base.length - 1]!;
  const copy = base.slice();
  copy[copy.length - 1] = { ...last, toolCalls: [...last.toolCalls, { id, title, kind, status, ...(step !== undefined ? { step } : {}) }] };
  return copy;
}

function findToolCall(turns: TurnView[], id: string): ToolCallView | undefined {
  for (let t = turns.length - 1; t >= 0; t--) {
    const found = turns[t]!.toolCalls.find(tc => tc.id === id);
    if (found) return found;
  }
  return undefined;
}

/** Applies a tool_call_update to a tool call the caller has already
 * confirmed exists (see applyUpdate's own check, above) — a partial
 * update, one that carries only `content` or `_meta` with no `status` of
 * its own, leaves the tool call's existing status alone instead of
 * overwriting it with `undefined`. */
function applyToolCallUpdate(
  turns: TurnView[],
  toolCallId: string,
  status: string | undefined,
  { permission, step, left, steps, passage }: { permission?: PermissionOutcome; step?: string; left?: boolean; steps?: StepPart[]; passage?: Passage } = {},
): TurnView[] {
  return updateToolCallFields(turns, toolCallId, current => ({
    ...current,
    ...(status !== undefined ? { status } : {}),
    ...(permission !== undefined ? { permission } : {}),
    ...(step !== undefined ? { step } : {}),
    ...(left === true ? { left } : {}),
    ...(steps !== undefined ? { steps } : {}),
    ...(passage !== undefined ? { passage } : {}),
  }));
}

/** The passages an answer pointed at, in order, each shown once: a call that
 * was tried again can mark the same words. */
export function turnPassages(turn: TurnView): Passage[] {
  const seen = new Map<string, Passage>();
  for (const { passage } of turn.toolCalls) {
    const key = passage && JSON.stringify([passage.text, passage.site, passage.url]);
    if (key && !seen.has(key)) seen.set(key, passage);
  }
  return [...seen.values()];
}
