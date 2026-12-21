/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { initialTaskView, reduceTask, type AgentEvent, type TaskView } from "./task.ts";
import type { SessionUpdate, TaskNotification } from "./connection.ts";
import { loadFixture, splitTranscript } from "./fixtures.ts";

/** Turn a phase's raw JSON-RPC lines into the `AgentEvent`s the reducer
 * takes, dropping anything that isn't a `session/update` or `_skink/task`
 * push (a request, a notification's own line that isn't one of these two,
 * and a plain response are connection concerns, not reducer input). */
function eventsOf(lines: unknown[]): AgentEvent[] {
  const events: AgentEvent[] = [];
  for (const line of lines) {
    const msg = line as { method?: string; params?: unknown };
    if (msg.method === "session/update") {
      const params = msg.params as { update: SessionUpdate };
      events.push({ kind: "update", update: params.update });
    } else if (msg.method === "_skink/task") {
      const params = msg.params as { task: TaskNotification };
      events.push({ kind: "task", task: params.task });
    }
  }
  return events;
}

function fold(events: AgentEvent[]): TaskView {
  return events.reduce(reduceTask, initialTaskView());
}

function foldPhase(lines: unknown[]): TaskView {
  return fold(eventsOf(lines));
}

for (const [name, questionText, lookingUpText, finalText, toolStatus, permission] of [
  ["allow.jsonl", "search-please", "Looking that up...", "Found it.", "completed", "allowed"],
  ["deny.jsonl", "search-please", "Looking that up...", "Can't search.", "failed", "denied"],
] as const) {
  test(`${name}: the live turn, up to the mid-turn reload, is exactly what that reload's own replay rebuilds`, () => {
    const phases = splitTranscript(name);
    const live = foldPhase(phases.liveBeforeReload);
    const reload = foldPhase(phases.reloadReplay);
    assert.equal(live.status, "waiting");
    assert.deepEqual(live, reload, "a client watching from two places at once mid-turn must see the same state");
    assert.equal(live.turns.length, 1);
    assert.equal(live.turns[0]!.question, questionText);
    assert.equal(live.turns[0]!.text, lookingUpText);
    assert.equal(live.turns[0]!.toolCalls.length, 1);
    assert.equal(live.turns[0]!.toolCalls[0]!.status, "pending");
    assert.equal(live.waiting?.toolCallId, live.turns[0]!.toolCalls[0]!.id);
  });

  test(`${name}: answering the re-sent permission request clears waiting and finishes the live turn`, () => {
    const phases = splitTranscript(name);
    // Either the original connection's own view or the reload's replayed
    // view is a valid starting point — they're equal, per the test above —
    // so continuing from the reload's view is exactly what a client that
    // called session/load mid-turn, instead of trusting its own earlier
    // state, would do next.
    const afterReload = foldPhase(phases.reloadReplay);
    const live = eventsOf(phases.liveAfterAnswer).reduce(reduceTask, afterReload);
    assert.equal(live.waiting, undefined);
    assert.equal(live.status, "idle");
    assert.equal(live.turns.length, 1);
    assert.equal(live.turns[0]!.text, lookingUpText + finalText);
    assert.equal(live.turns[0]!.stopReason, "end_turn");
    assert.equal(live.turns[0]!.toolCalls[0]!.status, toolStatus);
  });

  test(`${name}: a later reconnect's full replay agrees with the completed live view on identifier, status and turn content`, () => {
    const phases = splitTranscript(name);
    const live = eventsOf([...phases.liveBeforeReload, ...phases.liveAfterAnswer]).reduce(reduceTask, initialTaskView());
    const replay = foldPhase(phases.reconnectReplay);

    assert.equal(replay.identifier, live.identifier);
    assert.equal(replay.status, live.status);
    assert.equal(replay.status, "idle");
    assert.equal(replay.turns.length, live.turns.length);
    assert.equal(replay.turns[0]!.question, live.turns[0]!.question);
    assert.equal(replay.turns[0]!.text, live.turns[0]!.text);
    assert.equal(replay.turns[0]!.toolCalls[0]!.id, live.turns[0]!.toolCalls[0]!.id);
    assert.equal(replay.turns[0]!.toolCalls[0]!.title, live.turns[0]!.toolCalls[0]!.title);
    assert.equal(replay.turns[0]!.toolCalls[0]!.kind, live.turns[0]!.toolCalls[0]!.kind);
    assert.equal(replay.turns[0]!.toolCalls[0]!.status, live.turns[0]!.toolCalls[0]!.status);

    // Two known, reported gaps in the agent's own pushes, not a reducer
    // bug: a live turn's own tool_call_update never carries
    // _meta.skink.permission (only a later replay's does), and a replay's
    // own closing _skink/task never carries stopReason (only the live
    // one, at the moment the turn actually ended, does). The reducer
    // reflects each push faithfully; it can't invent a value neither push
    // carried. These two assertions exist to fail loudly, as a trip-wire,
    // the day the agent closes either gap — at which point the assertions
    // above should simply absorb them too.
    assert.equal(live.turns[0]!.stopReason, "end_turn");
    assert.equal(replay.turns[0]!.stopReason, undefined);
    assert.equal(live.turns[0]!.toolCalls[0]!.permission, undefined);
    assert.equal(replay.turns[0]!.toolCalls[0]!.permission, permission);
  });
}

test("cancel.jsonl (hand-made: no recorded transcript exercises a cancelled permission yet)", () => {
  const view = foldPhase(loadFixture("cancel.jsonl"));
  assert.equal(view.identifier, "task-3");
  assert.equal(view.status, "cancelled");
  assert.equal(view.waiting, undefined);
  assert.equal(view.turns.length, 1);
  const [turn] = view.turns;
  assert.equal(turn!.stopReason, "cancelled");
  assert.deepEqual(turn!.toolCalls, [
    { id: "call-3", title: "Read the document", kind: "fetch", status: "cancelled", permission: "cancelled" },
  ]);
});

test("folding the same real pushes twice from nothing gives equal views", () => {
  const events = eventsOf(splitTranscript("allow.jsonl").liveBeforeReload);
  const first = fold(events);
  const second = fold(events);
  assert.deepEqual(first, second);
  assert.notEqual(first, second, "equal views built independently must not share one object");
});

test("duplicate tool_call and tool_call_update pushes for the same id do not double the tool call", () => {
  const phases = splitTranscript("allow.jsonl");
  const events = eventsOf([...phases.liveBeforeReload, ...phases.liveAfterAnswer]);
  const toolCallOpen = events.find(e => e.kind === "update" && e.update.sessionUpdate === "tool_call")!;
  const toolCallUpdate = [...events].reverse().find(e => e.kind === "update" && e.update.sessionUpdate === "tool_call_update")!;
  const view = fold([...events, toolCallOpen, toolCallUpdate]);
  assert.equal(view.turns.length, 1);
  assert.equal(view.turns[0]!.toolCalls.length, 1, "a repeated tool_call push must not add a second entry");
});

test("a second question starts a new turn once the first has agent text", () => {
  const events = eventsOf(splitTranscript("allow.jsonl").liveBeforeReload);
  const secondQuestion: AgentEvent = {
    kind: "update",
    update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "And tomorrow?" } },
  };
  const view = fold([...events, secondQuestion]);
  assert.equal(view.turns.length, 2);
  assert.equal(view.turns[1]!.question, "And tomorrow?");
  assert.equal(view.turns[1]!.text, "");
});

test("a tool_call_update for an id this view never saw opened is dropped, not invented as a new tool call", () => {
  const view = reduceTask(initialTaskView(), {
    kind: "update",
    update: { sessionUpdate: "tool_call_update", toolCallId: "never-opened", status: "completed" },
  });
  assert.deepEqual(view.turns, []);
});
