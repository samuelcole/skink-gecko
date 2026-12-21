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

import type { PermissionOutcome, SessionUpdate, TaskNotification, TaskStatus, TaskWaiting } from "./connection.ts";

export interface ToolCallView {
  id: string;
  title: string;
  kind: string;
  status: string;
  permission?: PermissionOutcome;
}

export interface TurnView {
  question: string;
  text: string;
  toolCalls: ToolCallView[];
  stopReason?: string;
}

export interface TaskView {
  identifier: string;
  status: TaskStatus;
  turns: TurnView[];
  waiting?: TaskWaiting;
}

/** The two kinds of agent message the reducer folds, already unwrapped to
 * one session (routing by `sessionId` is ./store.ts's job, not this pure
 * function's). */
export type AgentEvent = { kind: "update"; update: SessionUpdate } | { kind: "task"; task: TaskNotification };

export function initialTaskView(): TaskView {
  return { identifier: "", status: "idle", turns: [] };
}

export function reduceTask(view: TaskView, event: AgentEvent): TaskView {
  return event.kind === "task" ? applyTask(view, event.task) : applyUpdate(view, event.update);
}

function applyTask(view: TaskView, task: TaskNotification): TaskView {
  const turns = task.stopReason !== undefined ? withLastTurnStopReason(view.turns, task.stopReason) : view.turns;
  return { identifier: task.identifier, status: task.status, waiting: task.waiting, turns };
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
      return { ...view, turns: appendUserChunk(view.turns, update.content.text) };
    case "agent_message_chunk":
      return { ...view, turns: appendAgentChunk(view.turns, update.content.text) };
    case "tool_call":
      return { ...view, turns: appendToolCall(view.turns, update.toolCallId, update.title, update.kind, update.status) };
    case "tool_call_update":
      return { ...view, turns: applyToolCallUpdate(view.turns, update.toolCallId, update.status, update._meta?.skink?.permission) };
    default:
      return view;
  }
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

function appendUserChunk(turns: TurnView[], text: string): TurnView[] {
  const last = turns[turns.length - 1];
  if (!last || !turnIsOpenForQuestion(last)) return [...turns, { ...emptyTurn(), question: text }];
  const copy = turns.slice();
  copy[copy.length - 1] = { ...last, question: last.question + text };
  return copy;
}

function appendAgentChunk(turns: TurnView[], text: string): TurnView[] {
  if (turns.length === 0) return [{ ...emptyTurn(), text }];
  const last = turns[turns.length - 1]!;
  const copy = turns.slice();
  copy[copy.length - 1] = { ...last, text: last.text + text };
  return copy;
}

function appendToolCall(turns: TurnView[], id: string, title: string, kind: string, status: string): TurnView[] {
  const base = turns.length === 0 ? [emptyTurn()] : turns;
  const last = base[base.length - 1]!;
  // A duplicate replay of the same `tool_call` open (the same id already
  // seen in this or an earlier turn) updates that entry in place instead of
  // pushing a second one, so a repeated push can't double it.
  const existing = findToolCall(base, id);
  if (existing) return applyToolCallUpdate(base, id, status);
  const copy = base.slice();
  copy[copy.length - 1] = { ...last, toolCalls: [...last.toolCalls, { id, title, kind, status }] };
  return copy;
}

function findToolCall(turns: TurnView[], id: string): ToolCallView | undefined {
  for (let t = turns.length - 1; t >= 0; t--) {
    const found = turns[t]!.toolCalls.find(tc => tc.id === id);
    if (found) return found;
  }
  return undefined;
}

function applyToolCallUpdate(
  turns: TurnView[],
  toolCallId: string,
  status: string,
  permission?: PermissionOutcome,
): TurnView[] {
  for (let t = turns.length - 1; t >= 0; t--) {
    const idx = turns[t]!.toolCalls.findIndex(tc => tc.id === toolCallId);
    if (idx === -1) continue;
    const copy = turns.slice();
    const toolCalls = copy[t]!.toolCalls.slice();
    const current = toolCalls[idx]!;
    toolCalls[idx] = { ...current, status, ...(permission !== undefined ? { permission } : {}) };
    copy[t] = { ...copy[t]!, toolCalls };
    return copy;
  }
  // An update for a toolCallId this view never saw opened: nothing to
  // attach it to, so it's dropped rather than inventing a tool call that
  // was never announced.
  return turns;
}
