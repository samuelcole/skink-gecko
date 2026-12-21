/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { initialTaskView, reduceTask, type AgentEvent, type TaskView } from "./task.ts";
import type { SessionUpdate, TaskNotification } from "./connection.ts";
import { loadFixture } from "./fixtures.ts";

/** Turn a fixture's raw JSON-RPC lines into the `AgentEvent`s the reducer
 * takes, dropping anything that isn't a `session/update` or `_skink/task`
 * push (the permission request and the final RPC result are connection
 * concerns, not reducer input). */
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

test("an allowed tool call ends in one turn with its question, answer and an allowed tool call", () => {
  const view = fold(eventsOf(loadFixture("allow.jsonl")));
  assert.equal(view.identifier, "task-1");
  assert.equal(view.status, "idle");
  assert.equal(view.waiting, undefined);
  assert.equal(view.turns.length, 1);
  const [turn] = view.turns;
  assert.equal(turn!.question, "What's the weather in Portland?");
  assert.equal(turn!.text, "It's 62°F and cloudy in Portland right now.");
  assert.equal(turn!.stopReason, "end_turn");
  assert.deepEqual(turn!.toolCalls, [
    { id: "call-1", title: "Check the weather", kind: "fetch", status: "completed", permission: "allowed" },
  ]);
});

test("a denied tool call still ends the turn, with the tool call marked denied", () => {
  const view = fold(eventsOf(loadFixture("deny.jsonl")));
  assert.equal(view.identifier, "task-2");
  assert.equal(view.status, "idle");
  assert.equal(view.turns.length, 1);
  const [turn] = view.turns;
  assert.equal(turn!.question, "Delete every file in my downloads folder.");
  assert.equal(turn!.text, "I won't delete those files without your permission.");
  assert.equal(turn!.stopReason, "end_turn");
  assert.deepEqual(turn!.toolCalls, [
    { id: "call-2", title: "Delete files", kind: "execute", status: "failed", permission: "denied" },
  ]);
});

test("a cancelled permission ends the task as cancelled, with the tool call marked cancelled", () => {
  const view = fold(eventsOf(loadFixture("cancel.jsonl")));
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

test("folding the same pushes twice from nothing — a live run and a session/load replay — gives equal views", () => {
  const events = eventsOf(loadFixture("allow.jsonl"));
  const live = fold(events);
  const replay = fold(events);
  assert.deepEqual(live, replay);
  assert.notEqual(live, replay, "equal views built independently must not share one object");
});

test("a mid-turn replay's waiting push, re-sent with the same request, is one waiting item until answered", () => {
  const events = eventsOf(loadFixture("allow.jsonl"));
  // Lines 1-4: the question, the turn starting, the tool call opening, and
  // the task going to "waiting" — everything a reconnecting client's
  // session/load replay would have delivered by the time the agent
  // re-sends the pending session/request_permission (a connection.ts
  // concern; see connection.test.ts) with the same id as before.
  const upToWaiting = fold(events.slice(0, 4));
  assert.equal(upToWaiting.status, "waiting");
  assert.deepEqual(upToWaiting.waiting, { requestId: "100", toolCallId: "call-1", title: "Check the weather" });

  // Answering (connection.ts's job) is followed by the agent's own
  // tool_call_update and the next _skink/task, which closes the wait.
  const afterAnswer = events.slice(4).reduce(reduceTask, upToWaiting);
  assert.equal(afterAnswer.waiting, undefined);
  assert.deepEqual(afterAnswer, fold(events), "replaying the rest must reach the same view as the full live fold");
});

test("duplicate tool_call and tool_call_update pushes for the same id do not double the tool call", () => {
  const events = eventsOf(loadFixture("allow.jsonl"));
  const duplicated = [...events, events[2]!, events[4]!]; // re-deliver the tool_call open and its update
  const view = fold(duplicated);
  assert.equal(view.turns.length, 1);
  assert.equal(view.turns[0]!.toolCalls.length, 1, "a repeated tool_call push must not add a second entry");
  assert.deepEqual(view.turns[0]!.toolCalls[0], {
    id: "call-1",
    title: "Check the weather",
    kind: "fetch",
    status: "completed",
    permission: "allowed",
  });
});

test("a second question starts a new turn once the first has agent text", () => {
  const events = eventsOf(loadFixture("allow.jsonl"));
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
