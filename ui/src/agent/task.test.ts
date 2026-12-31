/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { initialTaskView, reduceTask, type AgentEvent, type TaskView, takingUp, turnPassages, type TurnView } from "./task.ts";
import type { SessionUpdate, TaskNotification } from "./connection.ts";
import { splitLiveAndReplay, splitTranscript } from "./fixtures.ts";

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

for (const name of ["allow.jsonl", "deny.jsonl", "cancel.jsonl", "expire.jsonl"] as const) {
  test(`${name}: a later reconnect's full replay rebuilds exactly the completed live view`, () => {
    const { live, replay } = splitLiveAndReplay(name);
    const liveView = foldPhase(live);
    const replayView = foldPhase(replay);
    assert.deepEqual(liveView, replayView, "watching this task live or only through a reconnect must agree");
    // Not a vacuous comparison: there's a real turn, with a real tool
    // call, on both sides.
    assert.equal(liveView.turns.length, 1);
    assert.equal(liveView.turns[0]!.toolCalls.length, 1);
  });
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
    assert.equal(live.turns[0]!.toolCalls[0]!.permission, permission);
  });
}

test("cancel.jsonl: a session/cancel mid-turn ends the task as cancelled, with the tool call marked cancelled", () => {
  const { live } = splitLiveAndReplay("cancel.jsonl");
  const view = foldPhase(live);
  assert.equal(view.status, "cancelled");
  assert.equal(view.waiting, undefined);
  assert.equal(view.turns.length, 1);
  const [turn] = view.turns;
  assert.equal(turn!.question, "search-please");
  assert.equal(turn!.stopReason, "cancelled");
  assert.equal(turn!.toolCalls[0]!.status, "failed");
  assert.equal(turn!.toolCalls[0]!.permission, "cancelled");
});

test("expire.jsonl: an unanswered permission request expires, failing the tool call but finishing the turn", () => {
  const { live } = splitLiveAndReplay("expire.jsonl");
  const view = foldPhase(live);
  assert.equal(view.status, "idle");
  assert.equal(view.waiting, undefined);
  assert.equal(view.turns.length, 1);
  const [turn] = view.turns;
  assert.equal(turn!.stopReason, "end_turn");
  assert.equal(turn!.text, "Looking that up...Can't search.");
  assert.equal(turn!.toolCalls[0]!.status, "failed");
  assert.equal(turn!.toolCalls[0]!.permission, "expired");
});

test("folding the same real pushes twice from nothing gives equal views", () => {
  const events = eventsOf(splitTranscript("allow.jsonl").liveBeforeReload);
  const first = fold(events);
  const second = fold(events);
  assert.deepEqual(first, second);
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

test("only a marked retry replaces the preceding question, live and on replay", () => {
  const ask = (retry = false): AgentEvent => ({ kind: "update", update: {
    sessionUpdate: "user_message_chunk", content: { type: "text", text: "Where?" },
    _meta: { skink: { typed: true, ...(retry && { retry }) } },
  } });
  const answer = (text: string): AgentEvent => ({ kind: "update", update: {
    sessionUpdate: "agent_message_chunk", content: { type: "text", text },
  } });
  const failed: AgentEvent = { kind: "task", task: { identifier: "id", status: "failed", stopReason: "model_refused" } };
  for (const refusal of [failed, answer("A saved failure note")]) {
    const before = [ask(), answer("Here."), ask(), refusal];
    assert.equal(fold([...before, ask()]).turns.length, 3, "same words are not a retry");
    const retried = fold([...before, ask(true), refusal, ask(true), answer("There.")]);
    assert.deepEqual(retried.turns, fold([ask(), answer("Here."), ask(), answer("There.")]).turns);
  }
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

test("a tool_call_update for an id this view never saw opened is dropped and counted, not invented as a blank tool call", () => {
  const view = reduceTask(initialTaskView(), {
    kind: "update",
    update: { sessionUpdate: "tool_call_update", toolCallId: "never-opened", status: "completed", _meta: { skink: { permission: "allowed" } } },
  });
  assert.deepEqual(view.turns, []);
  assert.equal(view.dropped, 1);

  // A later, real tool_call for a different id must still work — one
  // dropped push doesn't poison the rest of the view.
  const afterOpen = reduceTask(view, {
    kind: "update",
    update: { sessionUpdate: "tool_call", toolCallId: "c1", title: "search", kind: "other", status: "pending" },
  });
  assert.equal(afterOpen.turns[0]!.toolCalls.length, 1);
  assert.equal(afterOpen.dropped, 1, "the earlier drop must still be counted");
});

test("a tool_call_update with no status merges, leaving the tool call's existing status alone", () => {
  const afterOpen = reduceTask(initialTaskView(), {
    kind: "update",
    update: { sessionUpdate: "tool_call", toolCallId: "c1", title: "search", kind: "other", status: "pending" },
  });
  const afterPartial = reduceTask(afterOpen, {
    kind: "update",
    update: { sessionUpdate: "tool_call_update", toolCallId: "c1", _meta: { skink: { permission: "allowed" } } },
  });
  assert.deepEqual(afterPartial.turns[0]!.toolCalls, [{ id: "c1", title: "search", kind: "other", status: "pending", permission: "allowed" }]);
});

test("a tool call says what it does in the agent's latest words, and a repeated open doesn't take them back", () => {
  const open = {
    kind: "update" as const,
    update: {
      sessionUpdate: "tool_call" as const, toolCallId: "c1", title: "pages__webpane_open", kind: "other", status: "pending",
      _meta: { skink: { step: "Opening example.org" } },
    },
  };
  let view = reduceTask(initialTaskView(), open);
  assert.equal(view.turns[0]!.toolCalls[0]!.step, "Opening example.org");
  view = reduceTask(view, {
    kind: "update",
    update: { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "failed", _meta: { skink: { step: "Couldn't open that page" } } },
  });
  view = reduceTask(view, open);
  assert.deepEqual(view.turns[0]!.toolCalls, [
    { id: "c1", title: "pages__webpane_open", kind: "other", status: "failed", step: "Couldn't open that page" },
  ]);
});

test("a message chunk with a non-text content type is ignored, not folded as text", () => {
  const view = reduceTask(initialTaskView(), {
    kind: "update",
    update: { sessionUpdate: "agent_message_chunk", content: { type: "image", text: "should not render" } },
  });
  assert.deepEqual(view, initialTaskView());
});

test("a text chunk with no actual text is dropped and counted, not folded as an empty string", () => {
  const view = reduceTask(initialTaskView(), {
    kind: "update",
    update: { sessionUpdate: "agent_message_chunk", content: { type: "text" } },
  });
  assert.deepEqual(view.turns, []);
  assert.equal(view.dropped, 1);
});

test("a _skink/task push carries the dropped count forward, not just the update pushes", () => {
  const afterDrop = reduceTask(initialTaskView(), {
    kind: "update",
    update: { sessionUpdate: "tool_call_update", toolCallId: "never-opened", status: "completed" },
  });
  const afterTask = reduceTask(afterDrop, { kind: "task", task: { identifier: "t1", status: "running" } });
  assert.equal(afterTask.dropped, 1);
});

test("a tool call's own passage carries through a tool_call_update, under its own turn", () => {
  const open = {
    kind: "update" as const,
    update: { sessionUpdate: "tool_call" as const, toolCallId: "c1", title: "pages__webpane_point", kind: "other", status: "pending" },
  };
  let view = reduceTask(initialTaskView(), open);
  assert.equal(view.turns[0]!.toolCalls[0]!.passage, undefined);
  view = reduceTask(view, {
    kind: "update",
    update: {
      sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed",
      _meta: { skink: { passage: { text: "eight on Tuesdays", site: "example.org", url: "https://example.org/hours" } } },
    },
  });
  assert.deepEqual(view.turns[0]!.toolCalls[0]!.passage, { text: "eight on Tuesdays", site: "example.org", url: "https://example.org/hours" });
});

test("turnPassages lists each tool call's passage in order, an exact repeat shown once, calls with none skipped", () => {
  const turn: TurnView = {
    question: "", text: "", toolCalls: [
      { id: "1", title: "a", kind: "other", status: "completed", passage: { text: "first" } },
      { id: "2", title: "b", kind: "other", status: "completed" }, // no passage: not a mark
      { id: "3", title: "c", kind: "other", status: "completed", passage: { text: "first" } }, // exact repeat
      { id: "4", title: "d", kind: "other", status: "completed", passage: { text: "first", site: "example.org" } }, // same text, different site: not a repeat
      { id: "5", title: "e", kind: "other", status: "completed", passage: { text: "second" } },
    ],
  };
  assert.deepEqual(turnPassages(turn), [
    { text: "first" },
    { text: "first", site: "example.org" },
    { text: "second" },
  ]);
});

test("turnPassages on a turn with no passages at all is empty", () => {
  const turn: TurnView = { question: "", text: "", toolCalls: [{ id: "1", title: "a", kind: "other", status: "completed" }] };
  assert.deepEqual(turnPassages(turn), []);
});

test("a _skink/task push with no waiting field leaves the view with no waiting key at all", () => {
  const view = reduceTask(initialTaskView(), {
    kind: "task",
    task: { identifier: "t1", status: "running" },
  });
  assert.deepEqual(view, { identifier: "t1", status: "running", turns: [] });
  assert.equal("waiting" in view, false, "an absent waiting field must not become a present key set to undefined");
});

test("a step left to the person is marked, and a later update can't unmark it", () => {
  let view = reduceTask(initialTaskView(), { kind: "update", update: { sessionUpdate: "tool_call", toolCallId: "c1", title: "pages__webpane_read", kind: "other", status: "pending" } });
  assert.equal(view.turns[0]!.toolCalls[0]!.left, undefined);
  view = reduceTask(view, { kind: "update", update: { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "failed", _meta: { skink: { left: true } } } });
  view = reduceTask(view, { kind: "update", update: { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "failed" } });
  assert.equal(view.turns[0]!.toolCalls[0]!.left, true);
});

test("each list of what a call has done replaces the one before it", () => {
  let view = reduceTask(initialTaskView(), { kind: "update", update: { sessionUpdate: "tool_call", toolCallId: "c1", title: "pages__webpane_act", kind: "other", status: "pending" } });
  const one = { text: "Clicked “Next”", status: "completed" };
  const two = { text: "Left “Pay” alone", status: "skipped" };
  for (const steps of [[one], [one, two]]) {
    view = reduceTask(view, { kind: "update", update: { sessionUpdate: "tool_call_update", toolCallId: "c1", _meta: { skink: { steps } } } });
  }
  view = reduceTask(view, { kind: "update", update: { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" } });
  assert.deepEqual(view.turns[0]!.toolCalls[0]!.steps, [one, two]);
});

test("the end of an answer can offer to hand the page back, for that turn only", () => {
  const say = (sessionUpdate: "user_message_chunk" | "agent_message_chunk", text: string, handBack?: { page?: string; doing?: string }): AgentEvent =>
    ({ kind: "update", update: { sessionUpdate, content: { type: "text", text }, ...(handBack ? { _meta: { skink: { handBack } } } : {}) } as SessionUpdate });
  const { turns } = fold([
    say("user_message_chunk", "buy the lamp"), say("agent_message_chunk", "Not yet."),
    say("agent_message_chunk", "\n\nSkink left shop.example to you.", { page: "shop_example" }),
    // Handed back: a turn of its own, without words.
    say("user_message_chunk", ""), say("agent_message_chunk", "Bought."),
  ]);
  assert.deepEqual(turns, [
    { question: "buy the lamp", text: "Not yet.\n\nSkink left shop.example to you.", toolCalls: [], handBack: { page: "shop_example" } },
    { question: "", text: "Bought.", toolCalls: [] },
  ]);
});

test("an answer that was cut short can be gone on with, that turn only", () => {
  const say = (sessionUpdate: "user_message_chunk" | "agent_message_chunk", text: string, goOn?: boolean): AgentEvent =>
    ({ kind: "update", update: { sessionUpdate, content: { type: "text", text }, ...(goOn === undefined ? {} : { _meta: { skink: { goOn } } }) } as SessionUpdate });
  const { turns } = fold([
    say("user_message_chunk", "compare them"), say("agent_message_chunk", "The first"),
    say("agent_message_chunk", "\n\nThis answer was cut short.", true),
    say("user_message_chunk", "Go on"), say("agent_message_chunk", "one is lighter.", false),
  ]);
  assert.deepEqual(turns, [
    { question: "compare them", text: "The first\n\nThis answer was cut short.", toolCalls: [], goOn: true },
    { question: "Go on", text: "one is lighter.", toolCalls: [] },
  ]);
});

test("an offer to hand the page back can come without words", () => {
  const say = (text: string, meta = {}): AgentEvent => ({ kind: "update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text }, ...meta } });
  const { turns } = fold([say("It closes at eight."), say("", { _meta: { skink: { handBack: { doing: "Back to fellside.example" } } } })]);
  assert.deepEqual(turns, [{ question: "", text: "It closes at eight.", toolCalls: [], handBack: { doing: "Back to fellside.example" } }]);
});

test("what's being taken up is said from the hand-back until a step or an answer", () => {
  const push = (sessionUpdate: "user_message_chunk" | "agent_message_chunk", text: string, meta = {}): AgentEvent =>
    ({ kind: "update", update: { sessionUpdate, content: { type: "text", text }, ...meta } });
  const left = { ...fold([push("user_message_chunk", "compare them"),
    push("agent_message_chunk", "Skink stopped before opening oak.example.", { _meta: { skink: { handBack: { doing: "Opening oak.example" } } } })]), status: "running" as const };
  assert.equal(takingUp(left), undefined);
  const back = reduceTask(left, push("user_message_chunk", ""));
  assert.equal(takingUp(back), "Opening oak.example");
  assert.equal(takingUp({ ...back, status: "idle" }), undefined);
  assert.equal(takingUp(reduceTask(left, push("user_message_chunk", "thanks"))), undefined);
  assert.equal(takingUp(reduceTask(back, push("agent_message_chunk", "Oak Hill."))), undefined);
  const step = { sessionUpdate: "tool_call" as const, toolCallId: "c1", title: "open", kind: "other", status: "pending" };
  assert.equal(takingUp(reduceTask(back, { kind: "update", update: step })), undefined);
});
