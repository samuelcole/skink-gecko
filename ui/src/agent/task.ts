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
  };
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
      // Only a text chunk is folded into the question/answer text this
      // view renders; some other content kind the agent may ever add is
      // accepted on the wire (see ChunkContent) but has nothing here to
      // render it as, so it's ignored rather than guessed at.
      return update.content.type === "text" && typeof update.content.text === "string"
        ? { ...view, turns: appendUserChunk(view.turns, update.content.text) }
        : view;
    case "agent_message_chunk":
      return update.content.type === "text" && typeof update.content.text === "string"
        ? { ...view, turns: appendAgentChunk(view.turns, update.content.text) }
        : view;
    case "tool_call":
      return { ...view, turns: appendToolCall(view.turns, update.toolCallId, update.title, update.kind, update.status) };
    case "tool_call_update":
      return {
        ...view,
        turns: applyToolCallUpdate(view.turns, update.toolCallId, update.status, update._meta?.skink?.permission),
      };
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

function appendToolCall(turns: TurnView[], id: string, title: string, kind: string, status: string): TurnView[] {
  const base = turns.length === 0 ? [emptyTurn()] : turns;
  // A duplicate `tool_call` open for an id already recorded — a replay
  // burst re-sending the same push, or this being the (possibly late)
  // open for an id a tool_call_update already created a placeholder for
  // (see applyToolCallUpdate) — only ever needs title/kind applied:
  // tool_call is the one push that carries those, but status only ever
  // moves forward through a tool_call_update, including one that's
  // already recorded here because it arrived first.
  if (findToolCall(base, id)) return updateToolCallFields(base, id, current => ({ ...current, title, kind }));
  const last = base[base.length - 1]!;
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
  status: string | undefined,
  permission?: PermissionOutcome,
): TurnView[] {
  if (!findToolCall(turns, toolCallId)) {
    // An update for a toolCallId this view never saw opened: rather than
    // dropping it (there's a real status, maybe a real permission, that
    // would otherwise be lost), hold it as a placeholder — title/kind
    // stay blank, since tool_call is the only push that ever carries
    // those — so a tool_call_update that arrives before its own
    // tool_call still wins; appendToolCall, above, fills the metadata in
    // without disturbing the status or permission recorded here once the
    // open push does arrive.
    const base = turns.length === 0 ? [emptyTurn()] : turns;
    const last = base[base.length - 1]!;
    const copy = base.slice();
    copy[copy.length - 1] = {
      ...last,
      toolCalls: [
        ...last.toolCalls,
        {
          id: toolCallId,
          title: "",
          kind: "",
          status: status ?? "",
          ...(permission !== undefined ? { permission } : {}),
        },
      ],
    };
    return copy;
  }
  // A partial update — one that carries only `content` or `_meta`, with
  // no `status` of its own — leaves the tool call's existing status
  // alone instead of overwriting it with `undefined`.
  return updateToolCallFields(turns, toolCallId, current => ({
    ...current,
    ...(status !== undefined ? { status } : {}),
    ...(permission !== undefined ? { permission } : {}),
  }));
}
