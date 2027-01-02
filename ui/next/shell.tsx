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
import { ComposerDictation } from "./ComposerDictation.tsx";
import type { LocalDictation } from "./dictationMic.ts";
import { Component, Fragment, useContext, createContext, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type Dispatch, type KeyboardEvent, type ReactNode, type SetStateAction } from "react";
import { SkinkWireClient, type PointOutcome, type ShareAsked } from "../src/wire/client.ts";
import { createInProcessTransport } from "../src/wire/inProcessTransport.ts";
import { connectChromeHost, packagedDictation } from "./chromeHost.ts";
import { onCloseKey } from "./closeKey.ts";
import { discardable } from "./discardable.ts";
import { boot, type ConnectionPhase } from "./boot.ts";
import { itemOf, NO_MODEL, NO_SPACE, TOO_LONG, TaskList, unsentIn, type ListState, type Sent } from "./list.ts";
import { boxArrives, boxGrows, boxTravels, columnsTravel, rowsTravel, scroller, snapshotRows, type RowSnap } from "./travel.ts";
import { PageEdges } from "./PageEdges.tsx";
import { putBack, together, useUnsent } from "./unsent.ts";
import { ReplyEdge, useNarrow, usePageEnd, usePagePress } from "./SkinkBar.tsx";
import { PageLine, usePlace, type LinePlace } from "./SkinkLine.tsx";
import { STARTING_WORD, underWay } from "./steps.ts";
import { Steps } from "./Steps.tsx";
import { WorkButton } from "./WorkButton.tsx";
import { QuestionScroll } from "./QuestionScroll.tsx";
import { NOT_NOW, OldTasksQuestion, SHARE, ShareQuestion, USE_ANYWAY } from "./ShareQuestion.tsx";
import { Markdown, onlyAddress, typedAddress } from "./markdown.ts";
import { allowLabel, playAsk, readAsk, readLevel, siteSearch } from "./pageAsk.ts";
import { LevelQuestion, PageQuestion, SiteSearchQuestion } from "./PageQuestion.tsx";
import type { AcpClient, Item, Passage, PermissionRequest, Suggestion } from "../src/agent/connection.ts";
import { ModelChoice, type ChoiceState, type Place, type SignIn } from "./choice.ts";
import { AnswerChoice } from "./AnswerChoice.tsx";
import type { AnswerChoices, AnswerStop } from "../src/wire/client.ts";
import { ChoiceScreen } from "./ChoiceScreen.tsx";
import { MEMORY_WORDS, type MemoryState } from "./loading.ts";
import { LoadingBar, LoadingContext, useLoading } from "./Loading.tsx";
import { Memories } from "./memories.ts";
import { Settings } from "./settings.ts";
import { SettingsScreen } from "./SettingsScreen.tsx";
import type { TaskStore } from "../src/agent/store.ts";
import type { TaskView, TurnView } from "../src/agent/task.ts";
import { initialTaskView, takingUp, turnPassages } from "../src/agent/task.ts";

// Plain, short, for someone who isn't a developer, and never "agent".
// "unavailable" shows CANT_START only when boot.ts passed no message of its
// own (a host-given refusal the person can act on, e.g. a sign-in problem);
// boot.ts's own doc comment on onPhase says which is which.
const CANT_START = "Skink’s AI couldn’t start, so your tasks can’t run yet.";
const STILL_CANT = "Skink’s AI still can’t start. Download Skink again from meetskink.com. Your list will still be here.";
const CLOSED = "Skink’s connection closed. Quit Skink and open it again.";
/** Either of those in the one short line a bar has. Opened, it says it in full. */
const STOPPED = "Skink stopped. Reopen it.";
const STILL_OPENING = "Still opening…";

function phaseMessage(phase: ConnectionPhase, message: string | undefined, tries: number): string {
  switch (phase) {
    // Nothing in words: the list and the box are already on screen, and a
    // blank status line for the brief moment this takes would only flash.
    case "connecting":
      return tries ? "Starting Skink’s AI…" : "";
    case "ready":
      return "";
    case "closed":
      return CLOSED;
    case "unavailable":
      return message || (tries ? STILL_CANT : CANT_START);
  }
}

/** What's wrong when there's no agent and there won't be one, or "". */
const Trouble = createContext("");
const Dictation = createContext<LocalDictation | null>(null);
const DictationVisible = createContext(true);

const WAITS_FOR_LOCAL = `Waiting for ${navigator.platform.startsWith("Mac") ? "this Mac" : "this computer"}’s AI`;

function taskStatusMessage(status: TaskView["status"]): string {
  switch (status) {
    case "idle":
      return "";
    case "queued":
      return "Waiting for its turn…";
    case "running":
      return STARTING_WORD;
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

function modelChoice(wire: SkinkWireClient, ready: (number: number, place: Place) => void, stayed: () => void): ModelChoice {
  return new ModelChoice({
    async choose(place, onProgress, address, number, anyway) {
      const stop = wire.providers.onModelProgress(onProgress);
      try {
        const result = await wire.providers.chooseProvider(place, address, number, anyway);
        const error = (result as { error?: unknown } | null)?.error;
        if (typeof error === "string") throw Object.assign(new Error(error), { unmarked: (result as { unmarked?: unknown }).unmarked === true });
        return result === "cancelled" ? result : result === true;
      } finally {
        stop();
      }
    },
    cancel: () => void wire.providers.cancelModel().catch(() => {}),
    unsure: address => wire.providers.unsureServer(address),
    ready,
    stayed,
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
  return asking ? "Waiting for you to choose where Skink’s AI runs." : "Starts when Skink’s AI is ready.";
}
const WaitingNote = createContext("");

function useTaskAI(item: Item, state: ListState) {
  const corner = useContext(ModelName).split(" · ")[0];
  const provider = item.sessionId && state.providers.get(item.sessionId);
  if (!state.together || !provider || (provider === "Local" && item.status === "queued")) return null;
  const name = provider === "Local" ? (navigator.platform.startsWith("Mac") ? "On this Mac" : "On this device")
    : provider === "ChatGPT" || provider === "Otari" ? provider : null;
  if (!name || name === corner) return null;
  return provider === "Local" ? `Using ${navigator.platform.startsWith("Mac") ? "this Mac" : "this computer"}’s AI` : `Using ${name}`;
}
/** What a task says that was sent before there was an AI, and then left: an AI
 * can be on its way since, or here. It still has to be started. */
function notStartedNote({ working, progress }: ChoiceState, model: string): string {
  if (working) return `Not started. ${progress ?? STARTING[working]}.`;
  return model ? "Not started." : NO_MODEL;
}
const NotStartedNote = createContext(NO_MODEL);

/** Whether a task's status can count up a download. Every percent would be
 * read aloud. */
function countsUp(id: string, state: ListState, notStarted: string): boolean {
  return state.modelWaiting.includes(id) || (state.runErrors[id] === NO_MODEL && notStarted !== NO_MODEL);
}
/** The name of the AI that new messages go to. */
const ModelName = createContext("");
/** Asks which AI to use, or for the sign-in to one again. */
const ChooseAI = createContext<(at: SignIn | null) => void>(() => {});

function useShell(wire: SkinkWireClient, cwd: string) {
  const listRef = useRef<TaskList | undefined>(undefined);
  const chosenRef = useRef(false);
  // The list of an agent that has closed, and the tasks it was holding.
  const closedRef = useRef<TaskList | undefined>(undefined);
  const heldRef = useRef<ReturnType<TaskList["release"]>>([]);
  // The task that was open when an agent closed. The next one opens it again.
  const openRef = useRef<Item | null>(null);
  const [replacing, setReplacing] = useState(false);
  // Goes up when a model is chosen with no agent to use it, to start one.
  const [boots, setBoots] = useState(0);
  // How often the person has pressed Try again since it last started, or since they chose a model or signed out.
  const [tries, setTries] = useState(0);
  const tryAgain = () => {
    setTries(count => count + 1);
    setBoots(count => count + 1);
  };
  const [model, setModel] = useState("");
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  // An agent that started without memory can't use it later. Once nothing is
  // running, a new one takes over.
  const replaceAgent = async () => {
    const list = listRef.current;
    if (!list) return;
    const busy = () => {
      const { running, queued, next, modelWaiting } = list.getSnapshot(), { asking, working } = choice.getSnapshot();
      // A reply to a task that waits for the model goes to the new one with it.
      // Nor does it go in the middle of a change of AI, which what waits belongs to.
      return asking || working !== null || running.length > 0 || queued.length > 0 || Object.keys(next).some(id => !modelWaiting.includes(id));
    };
    do {
      if (busy()) {
        await new Promise<void>(resolve => {
          const stop = list.subscribe(() => {
            if (busy()) return;
            stop();
            resolve();
          });
        });
      }
      const { install } = (await wire.memory.getState()) as { install: { state: string } | null };
      if (listRef.current !== list || install?.state !== "waiting") return;
    } while (busy());
    listRef.current = undefined;
    openRef.current = list.openItem();
    heldRef.current.push(...list.release());
    setBoots(count => count + 1);
  };
  // Set when the AI in use was signed out of during a change to another. Only if
  // that comes to nothing does it matter.
  const leftRef = useRef<boolean | null>(null);
  const leave = (missing: boolean) => {
    leftRef.current = null;
    chosenRef.current = true;
    listRef.current?.left(missing);
    setMissing(missing);
    setStorageWarning(null);
    nameModel();
  };
  const naming = useRef(0);
  const nameModel = async () => {
    const request = ++naming.current;
    const name = await wire.providers.chatModel().catch(() => "");
    if (request !== naming.current) return;
    if (listRef.current) listRef.current.ai = name.split(" · ")[0]!;
    setModel(name);
  };
  const [choice] = useState(() => modelChoice(wire, (number, place) => {
    leftRef.current = null;
    chosenRef.current = true;
    listRef.current?.chose(number, place);
    setMissing(false);
    setStorageWarning(null);
    nameModel();
    if (listRef.current) listRef.current.setModelState("ready");
    else {
      closedRef.current?.chose(number, place);
      heldRef.current.push(...(closedRef.current?.release() ?? []));
      closedRef.current = undefined;
      setTries(0);
      setBoots(count => count + 1);
    }
  }, () => {
    (listRef.current ?? closedRef.current)?.stayed();
    if (leftRef.current !== null) leave(leftRef.current);
  }));
  useEffect(() => {
    const host = paneHost();
    if (!host) return;
    host.taskIdle = task => {
      const list = listRef.current;
      return !!list && !list.opening(task) && discardable(list.getSnapshot(), task, id => list.conversation(id)?.getSnapshot());
    };
    return () => { delete host.taskIdle; };
  }, []);
  useEffect(() => choice.subscribe(() => {
    const { working } = choice.getSnapshot();
    if (working) listRef.current?.settingUp(working);
  }), [choice]);
  const [settings] = useState(() => new Settings({
    accounts: () => wire.page.accounts(),
    signOut: ({ provider, id }) => wire.page.signOut(provider, id),
    isDefaultBrowser: () => wire.page.isDefaultBrowser(),
    makeDefaultBrowser: () => wire.page.makeDefaultBrowser(),
    lost() {
      if (listRef.current?.getSnapshot().together) return; // the agent goes on: see onAiLeft
      // The list still works without an AI, so an agent starts for it.
      setModel("");
      setStorageWarning(null);
      setTries(0);
      setBoots(count => count + 1);
    },
    ask: () => choice.change(),
  }));
  const [memories] = useState(() => new Memories({
    list: (query, after) => wire.page.memories(query, after),
    forget: (id, reason, revision) => wire.page.forgetMemory(id, reason, revision),
  }));
  // The menu bar's Settings. A question about the AI that's already up stays,
  // with what was typed in it. Before boot below, which asks for what a
  // window was opened for.
  useEffect(() => wire.providers.onModelRenewed((warning, number) => {
    if (number !== undefined) listRef.current?.chose(number);
    setStorageWarning(warning);
    nameModel();
  }), []);
  useEffect(() => wire.providers.onAiLeft((missing, at) => {
    const { asking, working } = choice.getSnapshot();
    if (working) {
      leftRef.current = missing;
      return;
    }
    leave(missing);
    if (at && !asking) choice.change(at);
  }), [wire, choice]);
  useEffect(() => wire.app.onSetView(view => {
    if (view === "settings" && !choice.getSnapshot().asking) settings.open();
  }), [wire, choice, settings]);
  const [phase, setPhaseState] = useState<ConnectionPhase>("connecting");
  const [phaseMessageText, setPhaseMessageText] = useState<string | undefined>(undefined);
  const [helps, setHelps] = useState<SignIn | "tryAgain" | null>(null);
  const [agent, setAgent] = useState<Agent | null>(null);
  const [link, setLink] = useState<string | null>(null);
  // Carries the tool's input and page, which TaskView leaves out.
  // The last one of each session.
  const [permissionRequests, setPermissionRequests] = useState<Record<string, PermissionRequest>>({});
  const [shareAsked, setShareAsked] = useState<ShareAsked[]>([]);

  useEffect(() => {
    let list: TaskList | undefined;
    const reopen = openRef.current;
    let shown = false;
    // A question waits only so long, so show it unless the person is
    // in the middle of something else, a sign-in included.
    const showQuestion = (session: string) => {
      const state = list?.getSnapshot();
      const field = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
      const typing = !!field?.matches("textarea, input:not([type=checkbox])") && field.value !== "";
      const asks = state?.running.find(id => itemOf(state, id)?.sessionId === session) ?? state?.running[0];
      if (asks !== undefined && state!.open === null && !typing && !paneHost()?.signingIn?.()) void list!.show(asks);
    };
    const stopAsked = wire.providers.onShareQuestion(asked => {
      setShareAsked(asked);
      list?.asks(asked.map(({ session }) => session));
      const last = asked.at(-1);
      if (last) showQuestion(last.session);
    });
    const handle = boot(wire, {
      onPhase(nextPhase, message, help) {
        setPhaseState(nextPhase);
        setPhaseMessageText(message);
        setHelps(help ?? null);
        if (nextPhase === "ready") setTries(0);
        if (nextPhase === "closed") {
          // What waits for the answer about a model can still get one, and
          // then runs on another agent. Nothing else will start now.
          if (choice.wanted) closedRef.current = listRef.current;
          else list?.releaseWaiting();
          listRef.current = undefined;
          if (shown) openRef.current = list?.openItem() ?? null;
        }
        // The agent they were handed to is gone: their text goes back in the box.
        if (nextPhase === "closed" || nextPhase === "unavailable") for (const held of heldRef.current.splice(0)) held.giveUp();
      },
      onReady(client, model, channel, severalTasks) {
        list = new TaskList(client, cwd, model.state,
          async () => (await choice.ask()) || (choice.getSnapshot().error ?? false), -channel);
        list.severalTasks = severalTasks;
        listRef.current = list;
        chosenRef.current = false;
        list.setModelState(model.state, model.reason);
        setMissing(model.reason === "model_missing");
        const { working } = choice.getSnapshot();
        if (working) list.settingUp(working);
        // A saved sign-out no longer needs action if that AI is back in use.
        const named = nameModel();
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
        void named.then(() => starting.start()).then(() => {
          if (reopen !== null) {
            setReplacing(false);
            if (listRef.current === starting) {
              void starting.show(reopen.identifier, reopen);
              show();
            }
          }
          // Replaced already, it would lose them: they're for the next one.
          if (listRef.current !== starting) return;
          for (const held of heldRef.current.splice(0)) starting.take(held);
        });
      },
      onModelState(model) {
        // Another model has been chosen since, so this one's isn't news.
        if (chosenRef.current) return;
        list?.setModelState(model.state, model.reason);
        setMissing(model.reason === "model_missing");
      },
      onPermissionRequest(request) {
        setPermissionRequests(others => ({ ...others, [request.sessionId]: request }));
        showQuestion(request.sessionId);
      },
      onIncomingLink(url) {
        setLink(url);
        void list?.show(null); // the link's page shows beside the list
      },
    });
    const dispose = () => {
      stopAsked();
      setShareAsked([]);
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

  // Asked each time, since the next list takes them without a render here.
  const held = useCallback(() => unsentIn(heldRef.current), []);
  return { phase: replacing && phase === "ready" ? "connecting" as const : phase, phaseMessageText, helps, agent, choice, settings, memories, model: missing ? "" : model, storageWarning, link, permissionRequests, shareAsked, replaceAgent, tries, tryAgain, held };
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

/** Which question a task has for the person now. Empty without one: the
 * requests kept for each session include answered ones. */
function asks(item: Item, view: TaskView, share: ShareAsked | undefined): string {
  return String(view.waiting?.requestId ?? share?.id ?? (item.status === "waiting" ? "waiting" : ""));
}

/** What a click on a passage came to, when it can't be shown. */
const NOT_SHOWN = {
  notFound: "No longer on the page",
  many: "On the page more than once",
  cantOpen: "Couldn’t open the page",
};

/** The page's own words, and a way back to them. A click can always be tried
 * again, so it's never disabled. */
function Quote({ passage, onPoint }: { passage: Passage; onPoint: (passage: Passage) => Promise<PointOutcome> }) {
  const [problem, setProblem] = useState<keyof typeof NOT_SHOWN | null>(null);
  // Emptied by the click, so the same words said twice are heard twice.
  const [said, setSaid] = useState("");
  const latest = useRef(0);
  const line = problem ? NOT_SHOWN[problem] : passage.site ?? "";

  function click() {
    const mine = ++latest.current;
    setSaid("");
    const land = (next: keyof typeof NOT_SHOWN | null) => {
      if (latest.current !== mine) return;
      setProblem(next);
      setSaid(next ? NOT_SHOWN[next] : "");
    };
    // "stale": the person has moved on, which is no problem with the passage.
    onPoint(passage).then(done => land(done.ok || done.reason === "stale" ? null : done.reason), () => land("cantOpen"));
  }

  return (
    <>
      <button type="button" data-testid="quote" className="skink-quote" onClick={click}>
        <span data-testid="quote-words">“{passage.text}”</span>
        <span data-testid="quote-site" className="skink-quote-site">{line}</span>
      </button>
      <span className="skink-visually-hidden" aria-live="polite">{said}</span>
    </>
  );
}

function Turn({ turn, doing, waitingOn, onLink, onPoint }: {
  turn: TurnView;
  doing?: string;
  waitingOn?: string;
  onLink: (url: string) => void;
  onPoint: (passage: Passage) => Promise<PointOutcome>;
}) {
  // Asked to open an address, an answer that only repeats it says nothing.
  const asked = onlyAddress(turn.question ?? "");
  const repeats = asked !== null && onlyAddress(turn.text ?? "") === asked;
  return (
    <li data-testid="turn">
      {turn.question && <p data-testid="turn-question">{turn.question}</p>}
      {turn.text && !repeats && (
        <div data-testid="turn-text" className="skink-answer">
          <Markdown text={turn.text} onLink={onLink} />
        </div>
      )}
      {turnPassages(turn).map(passage => <Quote key={JSON.stringify([passage.text, passage.site, passage.url])} passage={passage} onPoint={onPoint} />)}
      {(doing || turn.toolCalls.length > 0) && <Steps calls={turn.toolCalls} doing={doing} asking={waitingOn} />}
    </li>
  );
}

// Following the bottom as turns arrive, holding a scrolled-up position as
// later ones grow underneath it, starting a short conversation at the top
// and a long one at the bottom, surviving a resize or being hidden and
// shown again: the reversed scroller in shell.css does this. The bar can
// outlast Gecko's own scroll anchoring, which stops after repeated small moves.
function Transcript({
  view,
  unsent,
  asking,
  next,
  doing,
  seePage,
  onTakeBack,
  onLink,
  onPoint,
}: {
  view: TaskView;
  /** What you asked, until Skink has it. */
  unsent: string;
  /** What you wrote that waits for your yes to go to another AI. */
  asking: string | null;
  /** What you wrote while it was busy. */
  next: ListState["next"][string] | undefined;
  /** What Skink is taking up again, until its first step says so. */
  doing: string | undefined;
  seePage: ReactNode;
  onTakeBack: () => void;
  onLink: (url: string) => void;
  onPoint: (passage: Passage) => Promise<PointOutcome>;
}) {
  const transcript = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const scroll = transcript.current!;
    const room = () => parseFloat(getComputedStyle(scroll).getPropertyValue("--reply-loading-room")) || 0;
    let previousRoom = room(), top = scroll.scrollTop, width = scroll.clientWidth;
    const scrolled = () => {
      // A scroll event for Gecko's own correction can come before resize.
      // Let the resize see that change rather than correcting it again.
      if (room() === previousRoom) top = scroll.scrollTop;
    };
    const sized = new ResizeObserver(() => {
      const next = room(), wide = scroll.clientWidth;
      // Do not fight a scroll that already moved, a change of columns, or a
      // reader at the end (where there has to be room for the last line).
      if (next !== previousRoom && wide > 0 && wide === width && top < -1 && scroll.scrollTop === top) {
        // Compare the bar's two heights using the current tail. A queued reply
        // or a page prompt can replace the last turn without resizing the box.
        const gap = scroll.firstElementChild?.lastElementChild?.matches('[data-testid="turn"]')
          ? parseFloat(getComputedStyle(scroll).getPropertyValue("--turn-gap")) : 0;
        scroll.scrollTop += Math.max(0, previousRoom - gap) - Math.max(0, next - gap);
      }
      previousRoom = next;
      top = scroll.scrollTop;
      width = wide;
    });
    scroll.addEventListener("scroll", scrolled, { passive: true });
    sized.observe(scroll);
    return () => {
      sized.disconnect();
      scroll.removeEventListener("scroll", scrolled);
    };
  }, []);
  return (
    <div ref={transcript} data-testid="transcript" className="skink-transcript">
      <ol className="skink-transcript-list">
        {unsent && view.turns.length === 0 && (
          <li data-testid="turn">
            <p data-testid="turn-question">{unsent}</p>
          </li>
        )}
        {view.turns.map((turn, index) => (
          // Turns have no id of their own on the wire; position is stable
          // for a view that only ever appends or edits its own last turn.
          <Turn key={index} turn={turn} doing={index === view.turns.length - 1 ? doing : undefined} waitingOn={view.waiting?.toolCallId} onLink={onLink} onPoint={onPoint} />
        ))}
        {seePage && <li>{seePage}</li>}
        {asking && (
          <li data-testid="turn">
            <p data-testid="turn-question">{asking}</p>
          </li>
        )}
        {next && (
          <li data-testid="next" className="skink-next">
            <p id="skink-next-words" data-testid="next-words">{next.text}</p>
            <span>{next.first ? "Skink answers this next" : "Waits for its turn"}</span>
            <button type="button" data-testid="take-back" aria-describedby="skink-next-words" onClick={onTakeBack}>
              Take back
            </button>
          </li>
        )}
      </ol>
    </div>
  );
}

interface PermissionToolCall {
  title?: string;
  rawInput?: unknown;
  // Added by the host: which page the tool belongs to.
  // Or, for one Skink wrote, whose site and what it says it does.
  // Or who an earlier task would go to, when that's what's asked.
  _meta?: { skink?: { page?: { site: string; tool: string } | null; share?: { to: string; known: boolean }; saved?: { site: string; does: string; code: string }; lookedInCompletedTasks?: boolean } };
}

/** How long Allow takes to work, like Firefox's own permission dialogs: the
 * question can appear under a click that was already on its way. It counts
 * from when the question is on show, not from when it came. */
const ALLOW_DELAY_MS = 1000;

function AllowButton({ shown, label, plain, onAllow }: { shown: boolean; label: string; plain?: boolean; onAllow: () => void }) {
  const [armed, setArmed] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(() => setArmed(true), ALLOW_DELAY_MS);
    return () => {
      clearTimeout(timer);
      setArmed(false);
    };
  }, [shown]);
  // The question goes once it's answered. If it has the keyboard, that goes
  // back to the reply.
  useLayoutEffect(() => {
    const actions = buttonRef.current?.parentElement;
    return () => {
      if (actions?.contains(document.activeElement)) document.querySelector<HTMLElement>("[data-testid=composer-input]")?.focus();
    };
  }, []);
  return (
    <button ref={buttonRef} type="button" data-testid="permission-allow" className={plain ? "skink-plain" : "skink-main"} disabled={!armed} onClick={onAllow}>
      {label}
    </button>
  );
}

/* Characters that draw nothing, move text about or break a line unasked.
 * Emoji are matched first: some of these join and style them. */
const unseen = new RegExp(
  "(\\p{RGI_Emoji})|(?!\\n)[\\p{Cc}\\p{Cf}\\p{Co}\\p{Zl}\\p{Zp}\\p{Default_Ignorable_Code_Point}]", "gv");

/** Those characters written out as \uXXXX, so what's read is what gets sent. */
function visible(text: string) {
  return text.replace(unseen, (found, emoji) => emoji ? found
    : found.split("").map(unit => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0")).join(""));
}

/** Keep ordinary text readable, but distinguish e.g. false from "false"
 * and a list from text that looks like one. */
function siteValue(value: unknown) {
  if (typeof value !== "string" || value.trim() !== value || !Number.isNaN(Number(value)) ||
      ["true", "false", "null"].includes(value) || /^["{\[]/.test(value) || visible(value) !== value) {
    return visible(JSON.stringify(value));
  }
  return value;
}

const fieldsOf = (input: unknown) =>
  input && typeof input === "object" && !Array.isArray(input) ? Object.entries(input) : null;

function Input({ input, label }: { input: unknown; label: string }) {
  const fields = fieldsOf(input);
  return (
    <>
      {fields && fields.length > 0 && (
        <dl className="skink-site-values" data-scrolls="" tabIndex={0} aria-label={label}>
          {fields.map(([key, value]) => (
            <Fragment key={key}>
              <dt><bdi>{siteValue(key)}</bdi></dt>
              <dd><bdi>{siteValue(value)}</bdi></dd>
            </Fragment>
          ))}
        </dl>
      )}
      {!fields && input !== undefined && <pre className="skink-permission-input">{visible(JSON.stringify(input, null, 2))}</pre>}
    </>
  );
}

/** A tool Skink wrote. What it does is the AI's word for it. */
function SavedToolQuestion({ site, does, code, input }: { site: string; does: string; code: string; input: unknown }) {
  return (
    <div className="skink-ask">
      <div role="alert">
        <p>Skink wants to use a tool it made on <strong>{site}</strong>: <bdi>{visible(does)}</bdi></p>
      </div>
      <Input input={input} label="Everything the tool gets" />
      <details className="skink-tool-code" data-testid="tool-code">
        <summary>Show the code</summary>
        <pre data-scrolls="" tabIndex={0} aria-label="The tool’s code">{visible(code)}</pre>
      </details>
    </div>
  );
}

/** Only the destination and arguments are known. Even the name of the
 * tool is the site's claim about what will happen. */
function SiteQuestion({ site, input }: { site: string; input: unknown }) {
  const fields = fieldsOf(input);
  let question = "Let Skink send this to";
  if (input === undefined || fields?.length === 0) {
    question = "Let Skink use a tool on";
  } else if (fields && fields.length > 5) {
    question = `Let Skink send all ${fields.length} of these values to`;
  }
  return (
    <div className="skink-ask">
      <div role="alert">
        <p>{question} <strong>{site}</strong>?</p>
        <p className="skink-share-what">The site decides what happens next.</p>
      </div>
      <Input input={input} label="Everything Skink wants to send" />
    </div>
  );
}

function PermissionPrompt({
  view,
  request,
  client,
  shown,
}: {
  view: TaskView;
  request: PermissionRequest | null;
  client: AcpClient;
  /** Not behind the bar of a narrow window. */
  shown: boolean;
}) {
  const waiting = view.waiting;
  if (!waiting) return null;
  // Don't offer an answer before the request itself says what it is for.
  if (request?.requestId !== waiting.requestId) return null;
  const { title, rawInput, _meta } = (request.toolCall ?? {}) as PermissionToolCall;
  const page = _meta?.skink?.page;
  const query = !page && title === "pages__web_search" && rawInput && typeof rawInput === "object" && "query" in rawInput
    ? rawInput.query : null;
  const share = _meta?.skink?.share;
  const saved = _meta?.skink?.saved;
  const ask = readAsk(request.toolCall);
  const level = readLevel(request.toolCall);
  const search = page ? null : playAsk(request.toolCall) ?? siteSearch(request.toolCall);

  function answer(allow: boolean) {
    // The prompt disappears only once TaskView's own `waiting` clears, so a
    // stale or already-answered click is a silent no-op, answerable again.
    client.answerPermission(waiting!.requestId, allow);
  }

  return (
    <div data-testid="permission-prompt" role="group" aria-label="Permission request" className="skink-permission">
      <QuestionScroll key={waiting.requestId}>
        {ask ? (
          <PageQuestion ask={ask} />
        ) : level ? (
          <LevelQuestion ask={level} />
        ) : saved ? (
          <SavedToolQuestion {...saved} input={rawInput} />
        ) : share ? (
          <OldTasksQuestion {...share} />
        ) : search ? (
          <SiteSearchQuestion parts={search} />
        ) : typeof query === "string" ? (
          <div role="alert">
            <p>Search the web for "<bdi style={{ whiteSpace: "pre-wrap" }}>{query}</bdi>"?</p>
            <p className="skink-share-what">
              {_meta?.skink?.lookedInCompletedTasks === true
                ? "Skink looked in your completed tasks, so it's asking first."
                : "This search may include something Skink remembers, so it's asking first."}
            </p>
          </div>
        ) : page ? (
          <SiteQuestion site={page.site} input={rawInput} />
        ) : (
          <>
            <p role="alert">Skink wants to run <strong>{waiting.title}</strong>.</p>
            {rawInput !== undefined && <pre className="skink-permission-input">{JSON.stringify(rawInput, null, 2)}</pre>}
          </>
        )}
      </QuestionScroll>
      <div className="skink-permission-actions">
        <AllowButton key={waiting.requestId} shown={shown} label={ask ? allowLabel(ask) : level ? "Allow" : share ? SHARE : "Allow once"} onAllow={() => answer(true)} />
        <button type="button" data-testid="permission-deny" className="skink-plain" onClick={() => answer(false)}>
          {share ? NOT_NOW : "Deny"}
        </button>
      </div>
    </div>
  );
}

interface PageAddress {
  before: string;
  site: string;
  path: string;
  /** What `path` leaves out of a very long one. */
  rest?: string;
}

interface PageAttention {
  reason: "passage" | "bot_check" | "sign_in";
  site: string;
  origin: string;
}

interface PaneHost {
  attentionFor?(task: string): PageAttention | null;
  canGoBack?(): boolean;
  goBack?(): void;
  pageAction?(): string | null;
  runPageAction?(expected: string, task: string | null, stopTurn?: () => void): void;
  stopPageLoad?(task: string): void;
  address?(): PageAddress | null;
  selected?(): HTMLElement | null;
  signingIn?(): boolean;
  keepsAside?(task: string): boolean;
  /** Puts a task's page aside, still loaded, or brings it back. */
  setAside?(task: string, on: boolean, hold?: boolean, fromButton?: boolean): boolean;
  opens?(task: string | null): void;
  columnsTravel?: (pageButton?: boolean) => () => void;
  taskIdle?: (task: string) => boolean;
  showTaskForVideo?: (task: string | null) => boolean;
}
const paneHost = () => (window as { skinkPaneHost?: PaneHost }).skinkPaneHost;

/** Whether the keyboard is in a sign-in page. Nothing takes it from there by
 * itself: the rest of a password would go to Skink. */
const signInHasKeys = () => !!paneHost()?.signingIn?.() && document.activeElement === paneHost()?.selected?.();

/** Where words typed over a page's address go. Its own site needs no
 * http:// and can have any name: localhost, or a number. */
function addressOver(page: PageAddress | null, words: string): string | null {
  const text = words.trim();
  const same = page?.site && page.before === "" && text.startsWith(page.site) && /^($|[/?#])/.test(text.slice(page.site.length));
  return typedAddress(same ? `https://${text}` : text);
}

/** An address to type over. Only a web page has one. */
function wholeAddress(address: PageAddress | null): string {
  return address?.site ? address.before + address.site + address.path + (address.rest ?? "") : "";
}

/** What the host keeps an item's pages by. */
function pagesOf(item: Item): string {
  return item.sessionId ?? `item:${item.identifier}`;
}

/** The address of the page on show, as the shell reads it from the browser. */
function usePageAddress(): PageAddress | null {
  const [address, setAddress] = useState<PageAddress | null>(() => paneHost()?.address?.() ?? null);
  useEffect(() => {
    setAddress(paneHost()?.address?.() ?? null);
    const told = (event: Event) => setAddress((event as CustomEvent<PageAddress | null>).detail);
    window.addEventListener("skink-address", told);
    return () => window.removeEventListener("skink-address", told);
  }, []);
  return address;
}

/** Who has the page on show, and since when, as the shell knows it. Null
 * without a page. */
interface PageHolder {
  who: "skink" | "you";
  since: number;
}

function usePageHolder(): PageHolder | null {
  const now = () => (window as { skinkPaneHost?: { holder?(): PageHolder | null } }).skinkPaneHost?.holder?.() ?? null;
  const [holder, setHolder] = useState<PageHolder | null>(now);
  useEffect(() => {
    setHolder(now());
    const told = (event: Event) => setHolder((event as CustomEvent<PageHolder | null>).detail);
    window.addEventListener("skink-holder", told);
    return () => window.removeEventListener("skink-holder", told);
  }, []);
  return holder;
}

/** A site as the names of its page's own tools have it (SkinkUIHost's
 * sanitizeHostPort). */
const toolSite = (site: string) => site.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

/** Calls `before` when `when` changes, while the window still shows what it did:
 * by a layout effect, React has already changed it. */
class BeforeChange extends Component<{ when: unknown; before: () => void }> {
  getSnapshotBeforeUpdate(was: { when: unknown }): null {
    if (was.when !== this.props.when) this.props.before();
    return null;
  }
  componentDidUpdate(): void {} // React asks for it beside the one above
  render(): null {
    return null;
  }
}

/** Whether a page is on show: a task's own, or one that belongs to none. The
 * host's event follows every change to it. */
function usePageShown(): boolean {
  return useSyncExternalStore(
    changed => {
      window.addEventListener("skink-address", changed);
      return () => window.removeEventListener("skink-address", changed);
    },
    () => document.documentElement.hasAttribute("pages"),
  );
}

/** Whether the person put the page of the task on show aside. The same event
 * follows that too. */
function usePageAside(): boolean {
  return useSyncExternalStore(
    changed => {
      window.addEventListener("skink-address", changed);
      return () => window.removeEventListener("skink-address", changed);
    },
    () => document.documentElement.hasAttribute("page-aside"),
  );
}

/** Whether a sign-in is in front. It can't be put aside. */
function useSigningIn(): boolean {
  return useSyncExternalStore(
    changed => {
      window.addEventListener("skink-address", changed);
      return () => window.removeEventListener("skink-address", changed);
    },
    () => !!paneHost()?.signingIn?.(),
  );
}

function usePageAction(): string | null {
  return useSyncExternalStore(changed => {
    window.addEventListener("skink-address", changed);
    window.addEventListener("skink-page-load", changed);
    return () => {
      window.removeEventListener("skink-address", changed);
      window.removeEventListener("skink-page-load", changed);
    };
  }, () => paneHost()?.pageAction?.() ?? null);
}

function PageReload({ action, task, stopTurn }: {
  action: string | null; task: string | null; stopTurn?: () => void;
}) {
  const pressed = useRef<string | null>(null);
  const key = useRef<string | null>(null);
  const loading = action?.startsWith("stop:") ?? false;
  const name = loading ? "Stop loading page" : "Reload page";
  return <>
    <button type="button" data-testid="page-reload" className="skink-page-reload" disabled={!action}
      aria-label={name} title={name}
      onPointerDown={() => { pressed.current = action; }}
      onKeyDown={event => {
        if (event.key === "Enter" || event.key === " ") {
          if (event.repeat) event.preventDefault();
          else key.current = action;
        }
      }}
      onKeyUp={event => {
        if (event.key === "Enter" || event.key === " ") {
          // Space activates as the default action of keyup.
          window.setTimeout(() => { key.current = null; }, 0);
        }
      }}
      onBlur={() => { key.current = null; }}
      onClick={event => {
        // An unfinished press must not turn into a different action.
        const started = event.detail > 0 ? pressed.current : key.current ?? action;
        pressed.current = key.current = null;
        if (action && started === action) paneHost()?.runPageAction?.(action, task, stopTurn);
      }}>
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor"
        strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d={loading ? "m4.5 4.5 9 9m0-9-9 9" : "M14.5 5.4a6 6 0 1 0 .25 6.8M14.8 2.4v3.9h-3.9"} />
      </svg>
    </button>
    <span role="status" className="skink-visually-hidden">{loading ? "Page loading" : ""}</span>
    {loading && <span data-testid="page-loading" className="skink-page-loading" aria-hidden="true" />}
  </>;
}

function stopTask(list: TaskList, item: Item) {
  list.stop(item.identifier);
  paneHost()?.stopPageLoad?.(pagesOf(item));
}

function Composer({
  testId = "composer",
  label,
  action,
  disabled,
  busy = false,
  working = false,
  onPage = false,
  asking = false,
  onStop,
  place,
  onHandBack,
  onLook,
  draft,
  setDraft,
  onSend,
  onNext,
  onStay,
  onDone,
  doneDisabled = false,
  at,
  address = null,
  fresh,
  bar = null,
  onClose,
  foot,
  canDictate = false,
  onCommand,
  loading,
  pageTask = null,
  stopPageTurn,
}: {
  /** Only the current reply or the new-task box, never the address field. */
  canDictate?: boolean;
  /** Sends what the person said, apart from what's in the box. */
  onCommand?: (text: string) => Promise<Sent>;
  pageTask?: string | null;
  stopPageTurn?: () => void;
  /** In a narrow window, over a page: this box is a bar until it's `up`. */
  bar?: { up: boolean; site: string; doing: string; trouble: boolean; news: string | null; onUp: () => void } | null;
  /** The page under this box, named in it while it isn't in use. */
  address?: PageAddress | null;
  /** New Task (Command-T): a number that changes each time it's pressed,
   * undefined until the first one. Only the list's own "add" box takes
   * this: it focuses fresh, rather than selecting the page's address the
   * way a plain click would. */
  fresh?: number;
  /** Skink's own AI, bottom-left in the box — only the list's own "add"
   * box ever has one, and only with nothing open. The field always sits
   * in its own flex column (skink-box-body), whether or not this is ever
   * passed, so gaining or losing it never remounts the textarea under it. */
  foot?: ReactNode;
  /** The bar that shows a download is in this box. A reply has it anyway. */
  loading?: boolean;
  /** The list's "add an item" box and a conversation's reply box can both
   * be on screen at once, so each needs its own test-id; "composer" stays
   * the default for the reply box. */
  testId?: string;
  label: string;
  action: string;
  disabled: boolean;
  busy?: boolean;
  /** Skink is on it now, rather than waiting for something. */
  working?: boolean;
  /** Skink has the page. */
  onPage?: boolean;
  /** It waits for an answer, which the question itself takes. */
  asking?: boolean;
  /** Makes the button that sends also the one that stops the task. */
  onStop?: () => void;
  /** Where Skink's line is, for that button. */
  place?: LinePlace;
  /** Given while the page can be handed back to Skink. */
  onHandBack?: () => void;
  onLook?: () => void;
  draft: string;
  setDraft: Dispatch<SetStateAction<string>>;
  /** Anything but true puts the text back, for another try. */
  onSend: (text: string) => Promise<Sent>;
  /** Takes the text while Skink is `busy`, to be sent next. Without it the
   * text stays in the box. */
  onNext?: (text: string) => void;
  /** What Shift-Enter does instead of starting a new line. */
  onStay?: (text: string) => Promise<Sent>;
  /** What's open. What was sent stays in the box until this changes, or
   * until it's taken, so it's in sight all the way to the conversation. */
  at?: string | null;
  /** Adds a button under the box that completes the task. */
  onDone?: () => void;
  doneDisabled?: boolean;
  /** While doneDisabled is for a reason this stays stuck for (no agent
   * to reach), the same button instead reads Close and does this, so
   * there's always a way out besides Cmd-W: it completes nothing and
   * leaves the draft as it was. */
  onClose?: () => void;
}) {
  const [sending, setSending] = useState(false);
  // How many are being sent, and the words of those that failed, in order.
  const outRef = useRef({ count: 0, failed: [] as string[] });
  const [sent, setSent] = useState<{ text: string; at: string | null } | null>(null);
  const held = sent !== null && sent.at === at && draft === "" ? sent.text : "";
  const narrow = useNarrow();
  const pageAction = usePageAction();
  const inAddress = testId === "add" && (!narrow || !at) && (address !== null || pageAction !== null);
  const showPageButtons = (inAddress || (narrow && bar)) && !paneHost()?.signingIn?.();
  const composingRef = useRef(false);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  // In the box, with nothing written in it, over a page: its address is there
  // to change, all of it selected, so typing replaces it.
  const [changing, setChanging] = useState(false);
  const fromAddressRef = useRef(false);
  const keptRef = useRef(false); // some of the page's address is still in the draft
  const pressedRef = useRef(false); // clicked since it got the keyboard
  // New Task's own focus, consumed by the very onFocus it causes, below.
  const freshRef = useRef(false);
  // A new task over a page: the box at its full size, on top of the page.
  const [over, setOver] = useState(false);
  const formRef = useRef<HTMLFormElement | null>(null);
  const sizeRef = useRef<DOMRect | null>(null);
  const fieldRef = useRef<HTMLDivElement | null>(null);
  useGrowing(fieldRef, onDone !== undefined && bar === null, draft);
  useLayoutEffect(() => {
    if (formRef.current && sizeRef.current) boxGrows(formRef.current, sizeRef.current);
    sizeRef.current = null;
  }, [over]);
  const whole = wholeAddress(address);
  const showsAddress = changing && draft === "" && whole !== "";
  useEffect(() => setOver(false), [whole]); // another page, or none
  // Pressing Go doesn't move the keyboard, so it doesn't end this. Going to the
  // page or a reply does; so doesn't another app coming to the front.
  useEffect(() => {
    if (!over) return;
    const left = (event: FocusEvent) => {
      if (!formRef.current?.contains(event.target as Node)) setOver(false);
    };
    document.addEventListener("focusin", left);
    return () => document.removeEventListener("focusin", left);
  }, [over]);
  // The page can change while its address is waiting to be typed over. The new
  // one is selected too, or the words would be added to its end.
  // So is one drawn only after the box got the keyboard: when that happens in an
  // effect, as when a dialog closes, onFocus selects before the address is there.
  useLayoutEffect(() => {
    if (showsAddress && document.activeElement === inputRef.current) inputRef.current?.select();
  }, [whole, showsAddress]);

  // Words kept from before go on where they stopped.
  useLayoutEffect(() => cursorAtEnd(inputRef.current), []);

  // Ready to type as soon as it can take anything. autoFocus alone misses
  // the usual case: it mounts disabled, while the list is still loading.
  const away = bar !== null && !bar.up;
  const dictation = useContext(Dictation);
  const dictationVisible = useContext(DictationVisible);
  // The bar's hint can wrap at large text sizes. Size the field for it just like a draft,
  // but not under a question: its buttons need the room.
  const barHint = bar ? "Reply to Skink" : "";
  const mountedRef = useRef(false);
  useEffect(() => {
    // Only a box that was just opened may take the keyboard from another one
    // with words in it: this also runs when the agent comes back.
    const other = document.activeElement;
    const typing = mountedRef.current && other instanceof HTMLTextAreaElement && other !== inputRef.current && other.value !== "";
    mountedRef.current = true;
    if (!disabled && !away && !typing && !signInHasKeys()) inputRef.current?.focus();
  }, [disabled, away]);

  const freshSeenRef = useRef(fresh);
  useEffect(() => {
    const input = inputRef.current;
    // Each press counts once, when it's made. A box that isn't ready takes the
    // keyboard by itself once it is.
    if (fresh === freshSeenRef.current) return;
    freshSeenRef.current = fresh;
    if (disabled || !input) return;
    if (over && address !== null) {
      setOver(false);
      input.blur();
      return;
    }
    setOver(address !== null);
    // Even if the keyboard never left the address, these are task words now.
    fromAddressRef.current = false;
    setChanging(false);
    if (document.activeElement !== input) {
      freshRef.current = true;
      input.focus();
      freshRef.current = false;
    }
    if (draft) input.select();
  }, [fresh, disabled, over, address, draft]);

  async function submit(send = onSend) {
    if (showsAddress) return paneHost()?.selected?.()?.focus(); // already there
    setOver(false);
    const text = draft.trim();
    if (!text || disabled) return;
    fromAddressRef.current = false;
    setChanging(false);
    // First: the reply before this one counts as being sent until it's answered.
    if (busy) {
      if (!onNext) return;
      setDraft("");
      onNext(text);
      return;
    }
    // The next new task can follow while one is still being saved.
    if (sending && !onStay) return;
    setSending(true);
    const mine = at !== undefined ? { text: draft, at } : null;
    if (mine) setSent(mine);
    setDraft("");
    const out = outRef.current;
    out.count++;
    const taken = await send(text);
    if (taken === null) out.failed.push(text);
    setSent(current => (current === mine ? null : current));
    if (--out.count === 0) {
      setSending(false);
      const failed = out.failed.splice(0).join("\n\n");
      if (failed) setDraft(current => putBack(failed, current));
    }
    // The conversation shows it already, so it gives way to anything newer.
    if (taken === false) setDraft(current => (current === "" ? text : current));
  }

  const mic = dictation && canDictate && !disabled && !away && (
    <ComposerDictation key={at ?? testId} source={dictation} visible={dictationVisible} draft={draft}
      input={() => inputRef.current}
      command={onCommand}
      replace={text => { setSent(null); setDraft(text); }}
      submit={() => { if (!composingRef.current) void submit(); }} />
  );

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // New Task over a page: Escape puts it back as the address, whatever's
    // typed kept, never erased — the same as pressing Command-T again.
    if (event.key === "Escape" && over && !event.nativeEvent.isComposing) {
      event.preventDefault();
      setOver(false);
      event.currentTarget.blur();
      return;
    }
    // Nothing typed yet, over the page but not through New Task (the box
    // was simply never changed): Escape puts the address back the same way
    // leaving the box always does.
    const freshOverPage = !showsAddress && !fromAddressRef.current && address !== null && draft === "";
    if (event.key === "Escape" && (showsAddress || fromAddressRef.current || freshOverPage) && !event.nativeEvent.isComposing) {
      event.preventDefault();
      // Asks for the address back, so what looks like half of one goes too.
      if (/[.:/]/.test(draft)) keptRef.current = true;
      event.currentTarget.blur();
      return;
    }
    if (event.key !== "Enter" || (event.shiftKey && !onStay)) return;
    if (event.nativeEvent.isComposing || composingRef.current) return;
    event.preventDefault();
    void submit(event.shiftKey ? onStay : onSend);
  }

  return (
    <>
    <form
      ref={formRef}
      data-testid={testId}
      data-over={over || undefined}
      className="skink-composer"
      onMouseDown={event => {
        // Anywhere in the box is for its text, but the text itself and a button.
        if (event.button !== 0 || (event.target as Element).closest("button, a, input, select, textarea")) return;
        event.preventDefault();
        inputRef.current?.focus();
      }}
      onSubmit={event => {
        event.preventDefault();
        void submit();
      }}
    >
      {showPageButtons && !over && (
        <button type="button" data-testid="page-back" className="skink-page-back" aria-label="Back"
          title={navigator.platform.startsWith("Mac") ? "Back (⌘[)" : "Back (Ctrl+[)"}
          disabled={!paneHost()?.canGoBack?.()} onClick={() => paneHost()?.goBack?.()}>
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18">
            <path d="M15 9H3m6-6L3 9l6 6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      )}
      {showPageButtons && !over && <PageReload action={pageAction} task={pageTask} stopTurn={stopPageTurn} />}
      <label htmlFor={`skink-${testId}-input`} className="skink-visually-hidden">
        {label}
      </label>
      {bar && (
        <>
          <span className="skink-bar-site">
            <bdi>{bar.site}</bdi>
          </span>
          <span className="skink-bar-note" data-news={bar.news ?? undefined}>
            {!away ? "" : bar.trouble ? STOPPED : bar.news === "asks" ? "Needs your answer" : draft || (bar.doing ? <span className="skink-bar-doing">{bar.doing}</span> : "")}
          </span>
          <button
            type="button"
            data-testid="bar"
            className="skink-bar-open"
            aria-expanded={bar.up}
            aria-label={`Ask Skink${bar.news === "asks" ? ", needs your answer" : bar.news ? ", something new" : bar.doing ? `, ${bar.doing}` : ""}`}
            inert={bar.up}
            onClick={bar.onUp}
          >
            {bar.news === "ready" && !bar.doing && <i className="skink-bar-dot" />}
          </button>
        </>
      )}
      <div className="skink-box-body">
        <div ref={fieldRef} className="skink-field" data-text={draft || held || (asking ? "" : barHint)} inert={away}>
          <textarea
            id={`skink-${testId}-input`}
            data-testid={`${testId}-input`}
            className="skink-composer-input"
            rows={1}
            value={showsAddress ? whole : draft || held}
            data-address={showsAddress || undefined}
            placeholder={barHint || (onDone ? undefined : label)}
            aria-describedby={address ? `skink-${testId}-address` : undefined}
            disabled={disabled}
            ref={inputRef}
            onChange={event => {
              const typed = event.target.value;
              // Something newer, after what's being sent.
              const value = held && typed.startsWith(held) ? typed.slice(held.length) : held ? "" : typed;
              if (held) setSent(null);
              if (showsAddress) fromAddressRef.current = keptRef.current = true;
              // Everything there was just put in: typed over, not changed.
              if (value === "" || value === (event.nativeEvent as InputEvent).data) keptRef.current = false;
              setChanging(false);
              setDraft(value);
            }}
            onMouseDown={event => {
              // The first click would put the cursor somewhere in the address
              // instead. The box can have the keyboard without a click, as
              // when a dialog closes. The next click does place the cursor.
              const here = document.activeElement === event.currentTarget;
              if (whole === "" || draft !== "" || event.button !== 0) return;
              if (here && (pressedRef.current || !showsAddress)) return;
              pressedRef.current = true;
              event.preventDefault();
              if (here) event.currentTarget.select();
              else event.currentTarget.focus();
            }}
            onFocus={event => {
              // New Task: fresh, not the page's address selected for editing.
              if (freshRef.current) return;
              if (whole === "" || draft !== "") return;
              const input = event.currentTarget;
              flushSync(() => setChanging(true));
              input.select();
            }}
            onBlur={() => {
              pressedRef.current = false;
              setChanging(false);
              // An address isn't where the page is, whole or half changed. Words stay.
              if (fromAddressRef.current && !/\s/.test(draft) && (keptRef.current || addressOver(address, draft))) setDraft("");
              fromAddressRef.current = false;
            }}
            onKeyDown={onKeyDown}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
          />
        </div>
        {(foot || (!onStop && mic)) && <div className="skink-box-foot">{foot}{!onStop && mic}</div>}
        {onStop && mic}
      </div>
      <BeforeChange when={over} before={() => (sizeRef.current = formRef.current?.getBoundingClientRect() ?? null)} />
      {address && draft === "" && (
        <span id={`skink-${testId}-address`} data-testid="address" className="skink-address">
          {address.before && <span>{address.before}</span>}
          {address.site && (
            <span className="skink-address-site">
              <bdi>{address.site}</bdi>
            </span>
          )}
          <bdi className="skink-address-path">{address.path}</bdi>
        </span>
      )}
      {!onStop && (
        <button type="submit" data-testid={`${testId}-send`} className="skink-main" disabled={disabled || busy || (sending && !onStay) || draft.trim() === ""}>
          {action}
        </button>
      )}
      {onStop && place && (
        <div className="skink-composer-buttons">
          <WorkButton
            state={working ? "working" : busy ? "waiting" : "idle"}
            onPage={onPage}
            place={place}
            narrow={bar !== null}
            // With the box out of sight, it's still the way to stop.
            asking={asking}
            sendable={!disabled && draft.trim() !== "" && !(busy && away)}
            testId={`${testId}-send`}
            onStop={onStop}
            onHandBack={onHandBack}
            onLook={onLook}
            onGone={() => (away ? document.querySelector<HTMLElement>("[data-testid=bar]") : inputRef.current)?.focus()}
          />
        </div>
      )}
      {/* In the box there is to type in: the reply, or this one with no task open. */}
      {(loading || (onStop && !bar)) && <LoadingBar />}
    </form>
    {onDone && (
      <button
        type="button"
        data-testid="composer-done"
        className="skink-under-reply"
        disabled={doneDisabled && !onClose}
        onClick={doneDisabled && onClose ? onClose : onDone}
      >
        {doneDisabled && onClose ? "Close" : "Complete"}
      </button>
    )}
    </>
  );
}

/** The reply grows and shrinks with its words over the UI's one timing. */
function useGrowing(ref: { current: HTMLElement | null }, on: boolean, words: string): void {
  const lastRef = useRef<{ width: number; height: number } | null>(null);
  const movingRef = useRef<Animation | null>(null);
  // Its size also changes with the columns, and it grows from there next.
  useEffect(() => {
    const field = ref.current;
    if (!field) return;
    const sized = new ResizeObserver(() => {
      if (movingRef.current?.playState === "running") return;
      const { width, height } = field.getBoundingClientRect();
      lastRef.current = { width, height };
    });
    sized.observe(field);
    return () => sized.disconnect();
  }, [ref]);
  useLayoutEffect(() => {
    const field = ref.current;
    if (!field) return;
    const moving = movingRef.current?.playState === "running";
    const from = moving ? field.getBoundingClientRect().height : lastRef.current?.height;
    movingRef.current?.cancel();
    movingRef.current = null;
    const { width, height } = field.getBoundingClientRect();
    // Another width wraps the words anew: that isn't their doing.
    const same = lastRef.current?.width === width;
    lastRef.current = { width, height };
    if (!on || !same || from === undefined || Math.abs(from - height) < 1 || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    movingRef.current = field.animate([{ height: `${from}px` }, { height: `${height}px` }], { duration: 300, easing: "cubic-bezier(.3, .7, .2, 1)" });
  }, [ref, on, words]);
}

/** How long a completed item stays on the list, so a slip can be undone. */
const FADE_MS = 5000;

/** When it was completed, and the words it was found by if its name doesn't
 * have them. */
function completedNote({ finished_at, match }: Item): string {
  const at = new Date(finished_at ?? "");
  const year = at.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
  const when = Number.isNaN(at.getTime()) ? "Completed" : `Completed ${at.toLocaleDateString(undefined, { day: "numeric", month: "short", year })}`;
  return match ? `${when} · ${match.role === "user" ? "You" : "Skink"} said “…${match.text}…”` : when;
}

/** What a row says about its run. Nothing for an item nobody has run. */
function rowStatus(item: Item, state: ListState, waiting: string, notStarted: string, view: TaskView, inConversation = false): string {
  const id = item.identifier;
  if (state.removing.includes(id)) return (state.together ? state.running.includes(id) : state.running.length > 0) ? "Will be deleted once Skink stops." : "Deleting…";
  if (state.modelWaiting.includes(id)) return waiting;
  // Next in a line with nothing ahead of it: it's on its way.
  if (state.queued.includes(id)) return state.together || (state.running.length === 0 && state.queued[0] === id) ? "Starting…" : "Waiting for its turn…";
  if (item.status === "waiting") return "Needs your answer";
  if (item.status === "queued") return item.sessionId && state.providers.get(item.sessionId) === "Local" ? WAITS_FOR_LOCAL : "Waiting for its turn…";
  if (state.running.includes(id)) return underWay(view);
  if (state.next[id]) return "Waiting for its turn…";
  // Undo restores an oversized draft, so keep its warning but don't display
  // it in place of the completed task's status.
  if (state.runErrors[id] && (inConversation || item.state === "open" || state.runErrors[id] !== TOO_LONG)) {
    return state.runErrors[id] === NO_MODEL ? notStarted : state.runErrors[id];
  }
  if (item.state === "done") return "Completed";
  if (item.state === "archived") return completedNote(item);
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
  const chooseAI = useContext(ChooseAI);
  const model = useContext(ModelName).split(" · ")[0]!;
  const id = item.identifier;
  const name = itemName(item);
  if (state.running.includes(id) || state.queued.includes(id) || state.modelWaiting.includes(id) || state.next[id]) {
    return (
      <button type="button" data-testid="item-stop" aria-label={`Stop: ${name}`} onClick={() => stopTask(list, item)}>
        Stop
      </button>
    );
  }
  if (item.state !== "open" || (item.result && item.status === "idle")) return null;
  // The oversized reply never reached the agent. Retry would send older words.
  if (state.runErrors[id] === TOO_LONG) return null;
  // Its service said no, so the same thing again won't do.
  const refusal = state.refusals[id];
  if (refusal && refusal !== "changed") {
    const signIn = typeof refusal === "object" ? refusal : null;
    const label = signIn ? "Sign in again" : "Choose another AI";
    return (
      <button type="button" data-testid="item-choose-ai" aria-label={`${label}: ${name}`} onClick={() => chooseAI(signIn)}>
        {label}
      </button>
    );
  }
  // A page to look at: there's nothing to start.
  if (!item.sessionId && typedAddress(name) !== null) return null;
  // Try again resends the last message. Let the person see it first.
  if (item.sessionId && list.opening(item.sessionId)) return null;
  // Its sign-in was replaced, so it can go to another AI now: say which.
  const where = refusal === "changed" && model ? (model.startsWith("On ") ? ` on ${model.slice(3)}` : ` with ${model}`) : "";
  const label = item.sessionId ? `Try again${where}` : "Start";
  return (
    <button type="button" data-testid="item-run" aria-label={`${label}: ${name}`} onClick={() => void list.again(id)}>
      {label}
    </button>
  );
}

// A textarea starts with its cursor before the words.
function cursorAtEnd(field: HTMLTextAreaElement | null) {
  field?.setSelectionRange(field.value.length, field.value.length);
}

/** A button in the place of the word that was there. `was` keeps its width, so
 * nothing beside it moves. */
function InPlaceOf({ was, children }: { was: string; children: ReactNode }) {
  return (
    <span className="skink-in-place">
      <span className="skink-held" aria-hidden="true">{was}</span>
      {children}
    </span>
  );
}

/** The open task's fill behind the page's rounded corner, when its row is right
 * beside it, and behind the list's scroll bar, on a Mac that always shows one.
 * It can't be the row's own: the list is cut off where it scrolls. */
function UnderPage() {
  const ref = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const under = ref.current!;
    const list = under.parentElement!.querySelector<HTMLElement>(".skink-list")!;
    const draw = () => {
      const row = list.querySelector("[data-open]")?.getBoundingClientRect();
      // A notice above the list can push it down.
      const { top } = list.getBoundingClientRect();
      const high = list.clientHeight;
      const at = (y: number | undefined) => `${Math.min(high, Math.max(0, (y ?? top) - top))}px`;
      under.style.setProperty("--top", `${top - (under.offsetParent?.getBoundingClientRect().top ?? 0)}px`);
      under.style.setProperty("--high", `${high}px`);
      under.style.setProperty("--bar", `${list.offsetWidth - list.clientWidth}px`);
      under.style.setProperty("--from", at(row?.top));
      under.style.setProperty("--to", at(row?.bottom));
    };
    draw();
    const sized = new ResizeObserver(draw);
    sized.observe(list);
    for (const row of list.querySelectorAll("li")) sized.observe(row);
    list.addEventListener("scroll", draw, { passive: true });
    return () => {
      sized.disconnect();
      list.removeEventListener("scroll", draw);
    };
  });
  return <i ref={ref} className="skink-under" aria-hidden="true" />;
}

/** Eases a row, or the first row in `ref`, into view each time `now` becomes
 * something new. It stays in view when what's said under the list grows and
 * takes some of its room, but the list is never pulled away from the open
 * task or from where they scrolled. A frame later, when the rows have wrapped
 * to the list's new width. Firefox makes this instant under Reduce Motion. */
function useKeptInView(ref: { current: HTMLElement | null }, now: unknown) {
  useEffect(() => {
    const list = ref.current?.closest<HTMLElement>(".skink-list");
    const rows = ref.current?.closest<HTMLElement>(".skink-rows");
    if (!now || !list || !rows) return;
    const row = () => (ref.current?.matches("li") ? ref.current : ref.current?.querySelector("li"));
    const show = () => row()?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    const raf = requestAnimationFrame(show);
    // On its way there for the first second, unless they scroll.
    let until = performance.now() + 1000;
    const theirs = () => (until = 0);
    list.addEventListener("wheel", theirs, { passive: true });
    list.addEventListener("touchmove", theirs, { passive: true });
    // The rows scroll by themselves in the middle, and with the box otherwise.
    let box = scroller(rows);
    let height = box.clientHeight;
    const sized = new ResizeObserver(() => {
      const before = box;
      const was = height;
      box = scroller(rows);
      height = box.clientHeight;
      const kept = row();
      const at = kept?.getBoundingClientRect();
      const opened = rows.querySelector("[data-open]");
      // Out of sight, as in a narrow window: there's nothing to keep.
      if (!at || !was || !height || (opened && opened !== kept)) return;
      const top = box.getBoundingClientRect().top;
      const seen = box === before && at.top >= top - 1 && at.bottom <= top + was + 1;
      if (performance.now() < until || seen) show();
    });
    sized.observe(list);
    sized.observe(rows);
    return () => {
      cancelAnimationFrame(raf);
      sized.disconnect();
      list.removeEventListener("wheel", theirs);
      list.removeEventListener("touchmove", theirs);
    };
  }, [ref, now]);
}

function Row({
  returning,
  item,
  state,
  list,
  disabled,
  draft,
  setDraft,
  asking,
  setAsking,
}: {
  returning: boolean;
  item: Item;
  state: ListState;
  list: TaskList;
  disabled: boolean;
  /** The edit in progress, or null when there isn't one. */
  draft: string | null;
  setDraft: (draft: string | null) => void;
  /** Remove was pressed, and nothing happens until they say. */
  asking: boolean;
  setAsking: (asking: boolean) => void;
}) {
  const id = item.identifier;
  const name = itemName(item);
  const done = item.state === "done";
  const found = item.state === "archived";
  // It can't leave the list until its work has stopped.
  const busy = state.running.includes(id) || state.queued.includes(id) || state.modelWaiting.includes(id) || !!state.next[id];
  const view = useTaskView(state.running.includes(id) ? list.conversation(id) : null);
  const notStarted = useContext(NotStartedNote);
  const status = rowStatus(item, state, useContext(WaitingNote), notStarted, view);
  const ai = useTaskAI(item, state);
  // A run's own failure says more than fits in the usual two lines —
  // the only status here that can.
  const fullStatus = !!state.runErrors[id] && (item.state === "open" || state.runErrors[id] !== TOO_LONG);
  // Something to look at: it asked you, or it's ready. The open one is
  // already in front of you.
  const news = state.open === id || item.state !== "open" ? null : item.status === "waiting" ? "Needs you" : state.unseen.includes(id) ? "Ready" : null;
  const open = state.open === id;
  const nameRef = useRef<HTMLButtonElement | null>(null);
  const editRef = useRef<HTMLButtonElement | null>(null);
  const savingRef = useRef(false);
  const rowRef = useRef<HTMLLIElement | null>(null);
  const [pointed, setPointed] = useState(false);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    // Opened to add something, or being looked at: it stays, and the five
    // seconds start again after that, not from when it was completed.
    if (!done || busy || disabled || open || returning || pointed || focused) return;
    const timer = setTimeout(() => void list.archive(id), FADE_MS);
    return () => clearTimeout(timer);
  }, [done, busy, disabled, open, returning, pointed, focused, id, list]);

  // On a Mac, pressing a button or a circle with the mouse leaves the keyboard
  // where it was. Whoever does that isn't using it here any more, and a task
  // completed that way would never leave.
  useEffect(() => {
    if (!focused) return;
    const pressed = () => setFocused(false);
    window.addEventListener("pointerdown", pressed, true);
    return () => window.removeEventListener("pointerdown", pressed, true);
  }, [focused]);

  // A task becoming open, by a click, by Enter adding it or any other way,
  // eases its own row into view, moving as little as possible. So does a
  // narrow window made wide with a task open: the list was out of sight.
  const narrow = useNarrow();
  useKeptInView(rowRef, open && !narrow);

  // One that was just completed too, so its Undo is there to be seen. Not one
  // left over from before Skink was closed.
  const leftover = useRef(done);
  if (!done) leftover.current = false;
  useKeptInView(rowRef, done && !open && !leftover.current);

  // The question is about the task as it was: completing or reopening it some
  // other way takes the question back.
  const setAskingRef = useRef(setAsking);
  setAskingRef.current = setAsking;
  useLayoutEffect(() => () => setAskingRef.current(false), [item.state]);

  /** Swaps Remove for its question, or back. The keyboard goes with it, to
   * the button that changes nothing. */
  function ask(now: boolean) {
    const wasHere = !!rowRef.current?.contains(document.activeElement);
    flushSync(() => setAsking(now));
    if (wasHere) rowRef.current?.querySelector<HTMLElement>(now ? "[data-testid=item-keep]" : "[data-testid=item-remove]")?.focus();
  }

  async function reopen() {
    await leave(() => list.tick(id, false));
    requestAnimationFrame(() => document.querySelector(`[data-testid=item][data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
  }

  /** For a change that takes this row away. */
  async function leave(change: () => Promise<boolean>) {
    const row = rowRef.current;
    const wasHere = !!row?.contains(document.activeElement);
    const left = await change();
    if (!wasHere) return;
    if (!left) {
      // It's still here, and so is the keyboard.
      if (document.activeElement === document.body || document.activeElement === document.documentElement) nameRef.current?.focus();
      return;
    }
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
    <li
      ref={rowRef}
      data-row={`${found ? "f" : "t"}:${id}`}
      data-testid={found ? "found" : "item"}
      data-id={id}
      data-state={item.state}
      data-status={found ? "" : item.status ?? ""}
      data-open={open || undefined}
      data-asking={asking || undefined}
      className="skink-item"
      onPointerEnter={() => setPointed(true)}
      onPointerLeave={() => setPointed(false)}
      onFocus={event => setFocused(event.target.matches(":focus-visible"))}
      onBlur={() => setFocused(false)}
      onKeyDown={event => {
        setFocused(true);
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        if (draft !== null) close(true);
        else if (asking) ask(false);
        else return;
        event.preventDefault();
      }}
    >
      <fieldset disabled={disabled || state.removing.includes(id)}>
        <legend className="skink-visually-hidden">{name}</legend>
        <input
          type="checkbox"
          data-testid="item-check"
          aria-label={`Complete: ${name}`}
          checked={done || found}
          // Ticking the open row does what its own Complete button does:
          // finish() closes the conversation at once if this is the one
          // open, through the same list method, rather than leaving the
          // reply box behind for some later pass (list.archive()) to pull
          // out from under whoever's still typing. Unticking is still a
          // plain tick(false): there's nothing open to close.
          onChange={event => {
            setAsking(false);
            if (found) void reopen();
            else void (event.target.checked && open ? list.finish(id) : list.tick(id, event.target.checked));
          }}
        />
        <span className="skink-item-mark">{news && <span id={`news-${id}`} role="img" aria-label={news} />}</span>
        <div className="skink-item-body">
          {draft === null ? (
            <button type="button" ref={nameRef} data-testid="item-open" className="skink-item-name" aria-describedby={[news && `news-${id}`, ai && status && `ai-${id}`].filter(Boolean).join(" ") || undefined} aria-current={open ? "true" : undefined} onClick={() => void list.show(id)}>
              {name}
            </button>
          ) : (
            // The old name, unseen, keeps its room, so the rows below stay still.
            <div className="skink-item-edit" data-name={name}>
              <textarea
                data-testid="item-edit-input"
                aria-label={`Edit: ${name}`}
                rows={1}
                ref={cursorAtEnd}
                autoFocus
                value={draft}
                onChange={event => setDraft(event.target.value)}
                onBlur={event => {
                  if (event.relatedTarget !== editRef.current) void save(false);
                }}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void save(true);
                  }
                }}
              />
            </div>
          )}
          <div className="skink-item-second">
            <div aria-live={found || countsUp(id, state, notStarted) ? "off" : "polite"}>
              {status && (
                <p data-testid={ai ? undefined : "item-status"} className={fullStatus ? "skink-item-note skink-item-note-full" : "skink-item-note"}>
                  {ai ? <>
                    <span data-testid="item-status">{status}</span>
                    <span id={`ai-${id}`} className="skink-task-ai" data-testid="item-ai">{ai}</span>
                  </> : status}
                </p>
              )}
            </div>
            <div className="skink-item-actions">
              {done ? (
                <button type="button" data-testid="item-undo" aria-label={`Undo: ${name}`} onClick={() => {
                  // This button goes, and the task doesn't.
                  if (rowRef.current?.contains(document.activeElement)) nameRef.current?.focus();
                  void list.tick(id, false);
                }}>
                  Undo
                </button>
              ) : asking ? (
                <>
                  {busy && <span className="skink-held"><RunButton item={item} state={state} list={list} /></span>}
                  <InPlaceOf was="Reopen">
                    <button type="button" data-testid="item-delete" aria-label={`Delete for good: ${name}`} onClick={() => {
                      const deleted = leave(() => list.remove(id));
                      setAsking(false);
                      void deleted;
                    }}>
                      Delete
                    </button>
                  </InPlaceOf>
                  <InPlaceOf was="Remove">
                    <button type="button" data-testid="item-keep" aria-label={`Keep: ${name}`} onClick={() => ask(false)}>
                      Keep
                    </button>
                  </InPlaceOf>
                </>
              ) : found ? (
                <>
                  {/* A reply can wait for a model before the task reopens. */}
                  <RunButton item={item} state={state} list={list} />
                  <button type="button" data-testid="item-reopen" aria-label={`Reopen: ${name}`} onClick={() => void reopen()}>
                    Reopen
                  </button>
                  <button type="button" data-testid="item-remove" aria-label={`Remove: ${name}`} onClick={() => ask(true)}>
                    Remove
                  </button>
                </>
              ) : (
                <>
                  <RunButton item={item} state={state} list={list} />
                  <button
                    type="button"
                    ref={editRef}
                    data-testid="item-edit"
                    aria-label={`Edit: ${name}`}
                    aria-pressed={draft !== null}
                    onMouseDown={event => {
                      // Toggling Edit off must not blur (and save) the field first.
                      if (draft !== null) event.preventDefault();
                    }}
                    onBlur={event => {
                      if (draft !== null && event.relatedTarget !== rowRef.current?.querySelector("textarea")) void save(false);
                    }}
                    onClick={() => draft === null ? setDraft(item.text ?? "") : close(true)}
                  >
                    Edit
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </fieldset>
    </li>
  );
}

/** What to offer now. While the pointer is over the list nothing new comes
 * into it, or it would be under a press meant for something else. */
function useOffered(now: Suggestion[]): [Suggestion[], (over: boolean) => void] {
  const [over, setOver] = useState(false);
  const shown = useRef<string[] | null>(null);
  const offered = over && shown.current ? now.filter(({ identifier }) => shown.current!.includes(identifier)) : now;
  useLayoutEffect(() => {
    if (shown.current || offered.length) shown.current = offered.map(({ identifier }) => identifier);
  });
  return [offered, setOver];
}

/** Something Skink offers: a task that hasn't happened yet. A click on the row
 * starts it. Its circle is only drawn: there's nothing to complete. */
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
    <li ref={rowRef} data-row={`s:${id}`} data-testid="suggestion" className="skink-suggestion">
      <fieldset disabled={disabled}>
        <button type="button" data-testid="suggestion-accept" aria-label={`Suggestion: ${name}`} aria-describedby={reason ? `reason-${id}` : undefined} onClick={() => settle(() => list.accept(id))}>
          <span data-testid="suggestion-name">{name}</span>
          {reason && (
            <small id={`reason-${id}`} data-testid="suggestion-reason" className="skink-item-note">
              {reason}
            </small>
          )}
        </button>
        <button type="button" data-testid="suggestion-dismiss" aria-label={`Dismiss: ${name}`} onClick={() => settle(() => list.dismiss(id))}>
          <svg viewBox="0 0 10 10" aria-hidden="true">
            <path d="M1 1l8 8M9 1L1 9" />
          </svg>
        </button>
      </fieldset>
    </li>
  );
}

type Reading = { up: boolean | null; earlier: boolean; news: boolean };

function Conversation({
  initial,
  reading,
  item,
  state,
  agent,
  disabled,
  draft,
  setDraft,
  permissionRequests,
  shareAsked,
}: {
  initial: Reading | null;
  reading: { current: Reading };
  item: Item;
  state: ListState;
  agent: Agent;
  disabled: boolean;
  draft: string;
  setDraft: Dispatch<SetStateAction<string>>;
  permissionRequests: Record<string, PermissionRequest>;
  shareAsked: ShareAsked[];
}) {
  const { wire, client, list } = agent;
  const id = item.identifier;
  const view = useTaskView(list.conversation(id));
  const waiting = useContext(WaitingNote);
  const notStarted = useContext(NotStartedNote);
  const queued = state.queued.includes(id);
  const waitsForModel = state.modelWaiting.includes(id);
  const trouble = useContext(Trouble);
  const next = state.next[id];
  const busy = !trouble && (state.running.includes(id) || queued || waitsForModel || next !== undefined);
  const opening = item.sessionId && list.opening(item.sessionId) && !view.turns.length;
  /** Writing back closes the question, whatever it's about: nothing it asked
   * for is done, and Skink answers the message next. Called once the message
   * is in line, so the turn can't end with nothing after it. */
  const replyInstead = () => {
    if (view.waiting) client.answerPermission(view.waiting.requestId, "replied");
  };
  const narrow = useNarrow();
  // The list says what's wrong, but in a narrow window it's out of sight.
  const banner = trouble || (state.error === NO_SPACE ? state.error : "");
  const status = narrow && banner ? banner : trouble || disabled ? "" : opening ? STILL_OPENING : rowStatus({ ...item, match: undefined }, state, waiting, notStarted, view, true) || taskStatusMessage(view.status);
  const ai = useTaskAI(item, state);

  // In a narrow window with a page, this is a bar under the page until you
  // open it. It starts open when Skink brought the page to answer you: the
  // answer is there. A page you opened yourself has the window, and Skink waits.
  const page = usePageAddress();
  const [chosen, setUp] = useState(initial?.up ?? null);
  const yours = onlyAddress(itemName(item)) !== null && view.turns.length < 2;
  const up = chosen ?? !yours;
  const holder = usePageHolder();
  // Only at rest, for the last answer, and while it can still be done.
  const offer = !busy && !disabled && item.status !== "waiting" ? view.turns.at(-1)?.handBack : undefined;
  const canHandBack = page !== null && offer !== undefined && (offer.page === undefined || offer.page === toolSite(page.site));
  // An offer to hand the page back takes up the same question.
  const canGoOn = !canHandBack && !busy && item.state === "open" && !state.runErrors[id] && !!view.turns.at(-1)?.goOn;
  // With nothing to go on with, a press has it look at the page on show.
  const canLook = page !== null && !canHandBack && !trouble && !busy && !disabled && item.sessionId !== undefined && item.state === "open" && item.status !== "waiting";
  const [earlier, setEarlier] = useState(initial?.earlier ?? false);
  const [news, setNews] = useState(!yours && !trouble && !!initial?.news);
  const pageAction = usePageAction();
  const bar = narrow && (page !== null || pageAction !== null);
  const aside = usePageAside();
  const asking = busy && item.status === "waiting";
  const working = busy && state.running.includes(id) && !asking && item.status !== "queued";
  // While Skink has the page, its line is around it.
  const onPage = busy && page !== null && holder?.who === "skink";
  const place = usePlace(onPage, working);
  const hadPageRef = useRef(false);
  if (onPage) hadPageRef.current = true;
  const away = bar && !up;
  // Closing a task from its page can fail while both the list and the
  // conversation are hidden. Reveal the warning once, then allow Back.
  useEffect(() => {
    if (bar && state.error === NO_SPACE) setUp(true);
  }, [bar, state.error]);
  useLayoutEffect(() => {
    reading.current = { up: bar ? up : null, earlier, news };
  }, [reading, bar, up, earlier, news]);
  const sectionRef = useRef<HTMLElement | null>(null);
  const pages = pagesOf(item);
  const attention = useSyncExternalStore(
    changed => {
      window.addEventListener("skink-attention", changed);
      window.addEventListener("skink-address", changed);
      return () => {
        window.removeEventListener("skink-attention", changed);
        window.removeEventListener("skink-address", changed);
      };
    },
    () => paneHost()?.attentionFor?.(pages) ?? null,
  );
  const openLink = useCallback((url: string) => {
    setUp(false);
    void wire.links.open(url).catch(() => {});
  }, [wire]);
  // In a narrow window the page comes up only if there's something to see on it.
  const goTo = useCallback(async (passage: Passage) => {
    const done = await wire.panes.point(pages, { ...passage }, "");
    if (done.ok) setUp(false);
    return done;
  }, [wire, pages]);
  const putAway = useCallback(() => {
    setUp(false);
    setEarlier(false);
    // The box it was in is going.
    requestAnimationFrame(() => sectionRef.current?.querySelector<HTMLElement>("[data-testid=bar]")?.focus());
  }, []);
  const signingIn = useSigningIn();
  const putAside = (on: boolean, hold = false) => {
    const was = paneHost()?.keepsAside?.(pages);
    const done = !!paneHost()?.setAside?.(pages, on, hold);
    // The page is back over the reply, whoever opened it.
    if (!on && was) setUp(true);
    return done;
  };
  const handBack = () => {
    // On a phone you see the page again; the button is still there, as Stop.
    if (bar) setUp(false);
    else sectionRef.current?.querySelector<HTMLElement>("[data-testid=composer-input]")?.focus();
    void list.handBack(id);
  };
  const goOn = () => {
    // This button goes.
    sectionRef.current?.querySelector<HTMLElement>("[data-testid=composer-input]")?.focus();
    void list.goOn(id);
  };
  const look = () => {
    // The answer is all there is to see.
    if (bar) setUp(true);
    else sectionRef.current?.querySelector<HTMLElement>("[data-testid=composer-input]")?.focus();
    void list.look(id);
  };
  useEffect(() => {
    // The button that had the keyboard went when Skink asked, or nothing had
    // it: Escape still stops Skink then.
    if (!asking) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      const at = document.activeElement;
      if (event.key !== "Escape" || event.repeat || event.defaultPrevented || event.isComposing || (at && at !== document.documentElement)) return;
      event.preventDefault();
      stopTask(list, item);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [asking, list, item]);
  usePageEnd(sectionRef, bar, up);
  usePagePress(bar && up, putAway);
  // On return the page can arrive one render after its conversation.
  const hadBar = useRef(false);
  useEffect(() => {
    if (!bar && hadBar.current) setUp(null);
    hadBar.current = bar;
  }, [bar]);
  useLayoutEffect(() => {
    // The box had the keyboard, and it's going. A page keeps it if it has it.
    // Once the box is hidden, the keyboard is on the document itself.
    if (!away) return;
    const take = () => {
      const focused = document.activeElement;
      if (focused?.matches(".skink-work:enabled")) return true; // it's in the bar too
      const bar = sectionRef.current?.querySelector<HTMLElement>("[data-testid=bar]");
      if (!focused || focused === document.documentElement || sectionRef.current?.contains(focused)) bar?.focus();
      return document.activeElement === bar;
    };
    if (take()) return;
    const frame = requestAnimationFrame(take);
    return () => cancelAnimationFrame(frame);
  }, [away]);
  const wasBusyRef = useRef(busy);
  useEffect(() => {
    if (bar && up) setNews(false);
    else if (away && wasBusyRef.current && !busy && !yours && !trouble) setNews(true); // your own page is no answer
    wasBusyRef.current = busy;
  }, [bar, up, away, busy, yours, trouble]);
  // The list is out of sight in a narrow window, so the way to it says when
  // another task wants you.
  const others = state.items?.filter(other => other !== item && other.state === "open") ?? [];
  const elsewhere = others.some(other => other.status === "waiting") ? "asks" : others.some(other => state.unseen.includes(other.identifier)) ? "ready" : undefined;
  // Stopped before it started: there's no conversation to reply to.
  const unstarted = !busy && !item.sessionId && typedAddress(itemName(item)) === null;
  useEffect(() => {
    // The reply box had the keyboard and can't keep it.
    const focused = document.activeElement;
    if (!disabled && unstarted && !signInHasKeys() && (!focused?.closest("#root, #conversation-root") || focused.matches(":disabled"))) {
      // In a narrow window the list's box is out of sight; the way to it isn't.
      document.querySelector<HTMLElement>(narrow ? "[data-testid=to-list]" : "[data-testid=add-input]")?.focus();
    }
  }, [disabled, unstarted, narrow]);

  const share = shareAsked.find(({ session }) => session === item.sessionId);
  const chooseAI = useContext(ChooseAI);
  const answerShare = (yes: boolean) => {
    if (share) void wire.providers.answerShare(share.id, yes).catch(() => {});
  };

  const headingId = `conversation-title-${id}`;
  return (
    // A region, not a second <main>: the list (below) is the document's
    // one main landmark. Named by its own heading, an h2 under the one
    // page h1 (the list's own), not a second top-level heading.
    <section
      ref={sectionRef}
      className="skink-conversation"
      data-testid="conversation"
      data-bar={bar ? (up ? "up" : "away") : undefined}
      data-earlier={earlier || undefined}
      data-holder={holder?.who}
      aria-labelledby={headingId}
      onKeyDown={event => {
        if (event.key !== "Escape" || event.repeat || event.defaultPrevented || event.nativeEvent.isComposing) return;
        if (!busy && !(bar && up)) return;
        event.preventDefault();
        // Words in the box stay there. While Skink waits for an answer there's
        // no Stop, so this is the way to stop it all.
        if (busy) stopTask(list, item);
        else putAway();
      }}
    >
      <h2 id={headingId} className="skink-visually-hidden">
        {itemName(item)}
      </h2>
      <PageLine place={place} narrow={bar} runs={onPage && working} />
      {narrow && !signingIn && (aside || (bar && up)) && <ReplyEdge section={sectionRef} about={`${id} ${asks(item, view, share)}`} aside={aside} putAside={putAside} fold={putAway} />}
      <span role="status" className="skink-visually-hidden">
        {onPage ? "Skink has the page" : hadPageRef.current && page !== null ? "You have the page" : ""}
      </span>
      <div className="skink-panel" inert={away}>
        <div className="skink-panel-in">
          {narrow && (
            <div className="skink-panel-actions">
              <button type="button" data-testid="to-list" data-news={elsewhere} onClick={() => void list.show(null)}>
                ‹ List
                {elsewhere && <span className="skink-visually-hidden">{elsewhere === "asks" ? ", another task needs your answer" : ", another task is ready"}</span>}
              </button>
              {bar && (
                <button type="button" data-testid="earlier" data-widest="Show earlier" disabled={view.turns.length < 2} onClick={() => setEarlier(!earlier)}>
                  {earlier ? "Hide earlier" : "Show earlier"}
                </button>
              )}
              {(bar || aside) && (
                <button type="button" data-testid="put-away" onClick={() => {
                  paneHost()?.setAside?.(pages, false);
                  putAway();
                }}>
                  Back to page
                </button>
              )}
            </div>
          )}
          <span className="skink-visually-hidden" role="status">{attention && (
            attention.reason === "passage" ? `There's a passage to see on ${attention.site}.` :
            attention.reason === "bot_check" ? `${attention.site} wants to check that you're a person.` :
            `There's a field for you to fill in on ${attention.site}.`
          )}</span>
          <Transcript seePage={aside && attention && (
            <button type="button" data-testid="see-page" onClick={() => {
              if (paneHost()?.attentionFor?.(pages) !== attention) return;
              paneHost()?.setAside?.(pages, false);
              if (narrow) putAway();
            }}>
              <img src={`page-icon:${attention.origin}/`} width="16" height="16" alt="" />
              <span>See <bdi>{attention.site}</bdi></span>
            </button>
          )} view={view} unsent={!state.asking[id] && (!item.sessionId || (busy && view.turns.length === 0)) ? itemName(item) : ""} asking={state.asking[id] && view.turns.at(-1) === state.asking[id].before ? state.asking[id].text : null} next={next} doing={takingUp(view)} onTakeBack={() => {
            list.takeBack(id);
            // This button goes, and the words are in the box again.
            sectionRef.current?.querySelector<HTMLElement>("[data-testid=composer-input]")?.focus();
          }} onLink={openLink} onPoint={goTo} />
          <div className="skink-item-head">
            <p data-testid="task-status" data-status={view.status} className="skink-task-status" aria-live={countsUp(id, state, notStarted) ? "off" : "polite"}>
              {/* The last step already says it, and a question speaks for itself. */}
              <span className={status && busy && !waitsForModel && !queued && !ai ? "skink-visually-hidden" : undefined}>{status}</span>
              {ai && <span className="skink-task-ai" data-testid="task-ai">{ai}</span>}
            </p>
            {!disabled && !busy && (canGoOn ? (
              <button type="button" data-testid="item-go-on" onClick={goOn}>
                Go on
              </button>
            ) : <RunButton item={item} state={state} list={list} />)}
          </div>
          {!disabled && <PermissionPrompt view={view} request={(item.sessionId && permissionRequests[item.sessionId]) || null} client={client} shown={!away} />}
          {!disabled && share && (
            <ShareQuestion
              asked={share}
              yes={<AllowButton key={share.id} shown={!away} label={share.custom ? "Use it" : share.instead ? USE_ANYWAY : SHARE} plain={!!share.instead} onAllow={() => answerShare(true)} />}
              onNo={() => {
                answerShare(false);
                if (share.instead && !share.custom) chooseAI(null);
              }}
            />
          )}
        </div>
      </div>
      <Composer
        bar={bar ? { up, site: page ? page.before + page.site || page.path : "", doing: working ? underWay(view) : "", trouble: trouble !== "", news: trouble ? null : item.status === "waiting" ? "asks" : news ? "ready" : null, onUp: () => setUp(true) } : null}
        pageTask={pages}
        stopPageTurn={busy ? () => list.stop(id) : undefined}
        label="Reply"
        action="Send"
        canDictate={item.state !== "archived"}
        onCommand={text => list.command(id, text)}
        disabled={disabled || unstarted}
        busy={busy}
        working={working}
        onPage={onPage}
        asking={asking}
        place={place}
        onStop={() => stopTask(list, item)}
        onHandBack={canHandBack ? handBack : undefined}
        onLook={canLook ? look : undefined}
        draft={draft}
        setDraft={setDraft}
        onSend={text => {
          const sent = list.run(id, text);
          replyInstead();
          return sent;
        }}
        onNext={text => {
          list.sendNext(id, text, { closes: !!view.waiting });
          replyInstead();
          answerShare(false); // writing something else isn't a yes
        }}
        onDone={() => void list.finish(id)}
        doneDisabled={disabled || item.state === "archived"}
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
  items: null, found: [], foundFor: "", visiting: null, suggestions: [], together: false, running: [], queued: [], modelWaiting: [], next: {}, providers: new Map(), removing: [], unseen: [], open: null, error: null,
  runErrors: {}, refusals: {}, asking: {},
};

/** Before the agent connects there's no `TaskList` yet, so this falls back
 * to a snapshot that never changes — same trick as `useTaskView` above. */
function useListState(list: TaskList | null): ListState {
  return useSyncExternalStore(
    listener => (list ? list.subscribe(listener) : () => {}),
    () => (list ? list.getSnapshot() : EMPTY_LIST_STATE),
  );
}

/** The list as it was before a new task asked where Skink's AI should run,
 * for as long as that question is up: it fades in over a screen where nothing
 * moves. Once a place is picked, the task opens. After a no you're back where
 * you were, and the task waits in the list. A task that was already open when
 * it asked stays open. */
function useUnmoved(list: TaskList | null, now: ListState, choice: ModelChoice) {
  const { asking, working } = useSyncExternalStore(choice.subscribe, choice.getSnapshot);
  const before = useRef({ list, state: now });
  const held = useRef<{ id: string; step: "question" | "signing" | "retry" } | null>(null);
  const id = now.open;
  if (before.current.list !== list || id === null || id === before.current.state.open) held.current = null;
  else if (asking && now.modelWaiting.includes(id)) {
    if (held.current?.id !== id) held.current = { id, step: "question" };
    else if (held.current.step === "signing") held.current.step = "retry";
  } else if (held.current?.id !== id) held.current = null;
  else if (working === "otari") held.current.step = "signing";
  // Closing the page ends sign-in without asking again. Only Not now on
  // the original question or a retry takes us back.
  else if (held.current.step === "signing" || working || !(now.modelWaiting.includes(id) || now.runErrors[id])) held.current = null;
  const refused = held.current !== null && !asking && !working && !!now.runErrors[held.current.id];
  if (held.current === null) before.current = { list, state: now };
  const was = before.current.state;
  useLayoutEffect(() => {
    if (!refused || !list) return;
    const previous = itemOf(list.getSnapshot(), was.open) ?? was.visiting;
    void list.show(previous?.identifier ?? null, previous ?? undefined);
  }, [refused, list, was]);
  // Once the task has opened, keep its live list (and pages) even if
  // sign-in fails. The earlier screen only tells us where to go back to.
  return {
    state: held.current?.step === "question" ? was : now,
    // A completed task isn't in items. Keep its pages until we know
    // whether we're going back to it.
    returningTo: held.current ? was.visiting : null,
  };
}

/** On a narrow screen New task takes the same route as ‹ List. Remember
 * which task to go back to, including how far its conversation was open. */
function useNewTask(list: TaskList | null, open: Item | undefined, state: ListState, hasDraft: boolean) {
  const narrow = useNarrow();
  const reading = useRef<Reading>({ up: null, earlier: false, news: false });
  const [back, setBack] = useState<{ item: Item; reading: Reading } | null>(null);
  const [fresh, setFresh] = useState<number | undefined>(undefined);
  const onNew = useCallback(() => {
    if (narrow && open && list) {
      setBack({ item: open, reading: reading.current });
      void list.show(null);
    }
    setFresh(count => (count ?? 0) + 1);
  }, [narrow, open, list]);
  useLayoutEffect(() => {
    if (open || !narrow || (back && state.removing.includes(back.item.identifier))) setBack(null);
    else if (back && back.reading.up === false && !back.reading.news && state.unseen.includes(back.item.identifier)) {
      setBack({ ...back, reading: { ...back.reading, news: true } });
    }
  }, [open, narrow, back, state.removing, state.unseen]);
  const wasNarrow = useRef(narrow);
  useLayoutEffect(() => {
    // An empty box can get focus automatically when there's nothing to reply to.
    // Keep a draft in reach, but leave address edits with their page.
    if (!wasNarrow.current && narrow && open) {
      const box = document.querySelector("[data-testid=add]");
      if (box?.hasAttribute("data-over") || (hasDraft && !paneHost()?.address?.() && box?.matches(":focus-within"))) onNew();
    }
    wasNarrow.current = narrow;
  }, [narrow, open, onNew, hasDraft]);
  useEffect(() => {
    const mac = navigator.platform.startsWith("Mac");
    function goBack() {
      if (!back || !list) return;
      const previous = itemOf(list.getSnapshot(), back.item.identifier);
      if (previous || back.item.state === "archived") void list.show(back.item.identifier, back.item);
      else setBack(null);
    }
    function newTask() {
      if (document.querySelector("dialog:modal")) return;
      if (back) goBack();
      else onNew();
    }
    function onKeyDown(event: globalThis.KeyboardEvent) {
      const accel = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!accel || event.isComposing || event.shiftKey || event.altKey || !["n", "t"].includes(event.key.toLowerCase())) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) newTask();
    }
    // A row being edited gets Escape first.
    function onEscape(event: globalThis.KeyboardEvent) {
      if (!back || event.key !== "Escape" || event.defaultPrevented || event.isComposing || document.querySelector("dialog:modal")) return;
      event.preventDefault();
      if (!event.repeat) goBack();
    }
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keydown", onEscape);
    window.addEventListener("skink-new-task", newTask);
    return () => {
      window.removeEventListener("skink-new-task", newTask);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keydown", onEscape);
    };
  }, [back, list, onNew]);
  return { fresh, onNew, back, reading };
}

/** On screen from the first frame, before `agent` exists: guarded inside,
 * not skipped by a conditional mount, so no hook here runs conditionally. */
function ListScreen({
  storageWarning,
  agent,
  choice,
  disabled,
  draft,
  setDraft,
  permissionRequests,
  shareAsked,
  hostWire,
  memoryAbout,
  memoryHidden,
  replaceAgent,
  held,
  choosing,
  model,
}: {
  agent: Agent | null;
  choice: ModelChoice;
  disabled: boolean;
  draft: string;
  setDraft: Dispatch<SetStateAction<string>>;
  permissionRequests: Record<string, PermissionRequest>;
  shareAsked: ShareAsked[];
  /** The chrome-host connection, for how memory is doing: it reads straight off
   * the host, so it has something to say even before any agent connects. */
  hostWire: SkinkWireClient;
  memoryAbout: string;
  memoryHidden: boolean;
  replaceAgent: () => Promise<void>;
  /** Replies on their way from one agent to the next, by item id. */
  held: () => Record<string, string>;
  /** Skink's own AI: in the box's own footer with nothing open, the
   * window's left corner otherwise (DESIGN.md, "Components"). */
  choosing: ChoiceState;
  model: string;
  storageWarning: string | null;
}) {
  const wire = agent?.wire ?? null;
  const list = agent?.list ?? null;
  const trouble = useContext(Trouble);
  const { state, returningTo } = useUnmoved(list, useListState(list), choice);
  const open = itemOf(state, state.open);
  const { memory, saveFailed, now: loadingNow } = useLoading(hostWire, choice, choosing, `${memoryAbout} ${state.running.join(" ")}`, replaceAgent);
  const { fresh, onNew, back, reading } = useNewTask(list, open, state, draft !== "");
  // The conversation renders exactly when this says so (below), and the root's
  // own "open" attribute, which the layout reads, is kept in step with it.
  const conversationShown = open !== undefined && !!agent && !!list;
  // Two conditions: a list with tasks on it has the middle too, and only one
  // with none gives its suggestions a fill.
  const pageShown = usePageShown();
  const pageAside = usePageAside();
  const narrow = useNarrow();
  const signingIn = useSigningIn();
  const openView = useTaskView(open && list ? list.conversation(open.identifier) : null);
  const question = open ? asks(open, openView, shareAsked.find(({ session }) => session === open.sessionId)) : "";
  const nothingOpen = !conversationShown && !pageShown;
  const noTasks = state.items?.length === 0;
  // An item's pages show with it, and close when it leaves the list.
  const viewed = open ? pagesOf(open) : null;
  const openId = open?.identifier;
  const viewedRef = useRef<string | null>(null);
  useEffect(() => {
    viewedRef.current = viewed;
    if (wire && viewed !== null) void wire.panes.place(viewed, HERE).catch(() => {});
  }, [wire, viewed, openId]);
  // Only when the item changes, not when it gets its session: its pages stay
  // on show.
  useEffect(() => () => {
    if (wire && viewedRef.current !== null) void wire.panes.place(viewedRef.current, null).catch(() => {});
  }, [wire, openId]);
  const keptCompleted = returningTo ?? (back?.item.state === "archived" ? back.item : null);
  useEffect(() => {
    const host = paneHost();
    if (!host || !list) return;
    host.showTaskForVideo = task => {
      const { items, visiting } = list.getSnapshot();
      const completed = visiting ?? keptCompleted;
      const item = task === null ? null : items?.find(item => pagesOf(item) === task)
        ?? (completed && pagesOf(completed) === task ? completed : null);
      if (task !== null && !item) return false;
      void list.show(item?.identifier ?? null, item ?? undefined);
      return true;
    };
    return () => { delete host.showTaskForVideo; };
  }, [list, keptCompleted]);
  const sessionsRef = useRef<string[]>([]);
  useEffect(() => {
    if (!wire || !state.items) return;
    const visiting = state.visiting ?? keptCompleted;
    const sessions = [...state.items, ...(visiting ? [visiting] : [])].map(pagesOf);
    for (const gone of sessionsRef.current.filter(session => !sessions.includes(session))) {
      void wire.panes.close(gone).catch(() => {});
    }
    sessionsRef.current = sessions;
  }, [wire, state.items, state.visiting, keptCompleted]);
  const motionRef = useRef<{ middle: boolean; arrives: string | undefined; open: string | undefined; rows: Map<string, RowSnap>; box: ReturnType<typeof boxTravels> | null } | null>(null);
  function beforeMoving() {
    const box = document.querySelector<HTMLElement>("[data-testid=add]");
    const rows = document.querySelector<HTMLElement>(".skink-rows");
    if (!box || !rows) return;
    const middle = !!rows.closest("[data-home]");
    // Go sends the words to the conversation. A task opened from the list has its own.
    const words = open?.text === wordsRef.current ? wordsRef.current : "";
    if (words) wordsRef.current = ""; // only once, not when it's opened again
    const asked = () => CONVERSATION_ROOT.querySelector<HTMLElement>("[data-testid=turn-question]");
    // From the middle to the top. A page has put it there already.
    motionRef.current = { middle, arrives: words && open ? `t:${open.identifier}` : undefined, open: rows.querySelector<HTMLElement>("[data-open]")?.dataset.id, rows: snapshotRows(rows), box: middle && !pageShown ? boxTravels(box, words, asked) : null };
  }
  // The columns depend on whether the task has a page. The shell knows, and is
  // told before the root says a task is open, or after it says none is, so it
  // only draws them moving from one task to another.
  useLayoutEffect(() => {
    const host = paneHost();
    if (host) host.columnsTravel = columnsTravel;
    if (!conversationShown) document.documentElement.toggleAttribute("open", false);
    host?.opens?.(conversationShown ? viewed : null);
  }, [conversationShown, openId]);
  // A closed task's page goes a moment after it, and the middle is free then.
  const place = `${conversationShown} ${nothingOpen}`;
  const [offered, setOverList] = useOffered(state.suggestions);
  const offers = offered.map(({ identifier }) => identifier).join();
  // Null until the list has been read: what it starts with doesn't move.
  const tasks = state.items?.map(({ identifier }) => identifier).join() ?? null;
  const hadTasksRef = useRef(false);
  const rowsRef = useRef<Map<string, RowSnap> | null>(null);
  useLayoutEffect(() => {
    const rows = document.querySelector<HTMLElement>(".skink-rows");
    if (rows && rowsRef.current) rowsTravel(rows, rowsRef.current);
    rowsRef.current = null;
    hadTasksRef.current = tasks !== null;
  }, [offers, tasks]);
  useEffect(() => setOverList(false), [place]); // it has moved from under the pointer
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute("open", conversationShown);
    const motion = motionRef.current;
    motionRef.current = null;
    const box = document.querySelector<HTMLElement>("[data-testid=add]");
    const rows = document.querySelector<HTMLElement>(".skink-rows");
    if (!motion || !rows || !box || motion.middle === nothingOpen) return;
    // Where the open row will be, or the one that was, so its copy goes to the
    // right place.
    const kept = openId ?? motion.open;
    if (kept && rows.checkVisibility()) rows.querySelector(`[data-id="${CSS.escape(kept)}"]`)?.scrollIntoView({ block: "nearest", behavior: "instant" });
    if (motion.box) motion.box.go();
    else boxArrives(box);
    rowsTravel(rows, motion.rows, motion.arrives);
  }, [place]);
  // What the box last said, to draw on its way to the conversation.
  const wordsRef = useRef("");
  useLayoutEffect(() => {
    if (draft.trim()) wordsRef.current = draft.trim();
  }, [draft]);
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
  const [conversationHidden, setConversationHidden] = useState(false);
  const [edits, setEdits] = useState<Record<string, string | null>>({});
  // Before anything newer in the box, unless the conversation has them already.
  useEffect(() => {
    if (!list) return;
    list.returned = (id, text, shown) => setReplies(all => {
      const now = all[id] ?? "";
      return { ...all, [id]: shown ? now || text : putBack(text, now) };
    });
    list.retaken = (id, text) => setReplies(all => (all[id]?.trim() === text.trim() ? { ...all, [id]: "" } : all));
  }, [list]);
  // The row whose Remove was pressed: one at a time.
  const [removing, setRemoving] = useState<string | null>(null);
  // A space after a word counts even though the search drops it. Don't
  // mistake an accent typed separately for punctuation.
  useEffect(() => {
    if (!list) return;
    const letters = draft.replace(/\p{M}/gu, "");
    const ready = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(letters)
      || /[\p{L}\p{N}]{5}|[\p{L}\p{N}][^\p{L}\p{N}]/u.test(letters);
    if (!ready) void list.find(""); // also cancels any answer on its way
    if (!draft.trim()) return;
    const timer = setTimeout(() => void list.find(draft.trim()), ready ? 250 : 3000);
    return () => clearTimeout(timer);
  }, [list, draft]);
  const completed = [...state.found, ...(state.visiting && !state.found.some(item => item.identifier === state.visiting!.identifier) ? [state.visiting] : [])];
  const foundRef = useRef<HTMLElement | null>(null);
  // Once for what they typed, not when a task they completed joins the others.
  useKeptInView(foundRef, state.foundFor);
  const row = (item: Item) => list && (
    <Row
      key={item.identifier}
      returning={back?.item.identifier === item.identifier}
      item={item}
      state={state}
      list={list}
      disabled={disabled}
      draft={edits[item.identifier] ?? null}
      setDraft={next => setEdits(all => ({ ...all, [item.identifier]: next }))}
      asking={removing === item.identifier}
      setAsking={now => setRemoving(before => (now ? item.identifier : before === item.identifier ? null : before))}
    />
  );
  const asking = state.items?.find(item => item.status === "waiting" && item !== open);
  const pageAddress = usePageAddress();
  const address = back && !open ? null : pageAddress;
  // Half of the page's own address isn't words.
  const typed = address && !/\s/.test(draft) && addressOver(address, draft) ? "" : draft;
  useUnsent(agent?.client ?? null, { new: typed, items: together(held(), together(list?.unsent() ?? {}, replies)) }, saved => {
    // At once: a window closing first would save the boxes as they were.
    flushSync(() => {
      setDraft(current => putBack(saved.new, current));
      setReplies(all => together(saved.items, all));
    });
  });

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
    void trySend(pending.text, pending.stay).then(sent => {
      if (!sent) setDraft(current => putBack(pending.text, current));
    });
  }, [list, setDraft]);
  function trySend(text: string, stay: boolean): Promise<Sent> {
    const url = addressOver(address, text);
    // Typed over a page: it goes there, in the same task.
    if (url && address && wire && !stay) {
      return wire.links.open(url).then(
        () => {
          paneHost()?.selected?.()?.focus();
          return true;
        },
        () => null,
      );
    }
    // A page opens at once, whatever Skink is doing and with no AI chosen.
    if (url && list && wire) return list.ask(text, stay, id => void wire.links.open(url, `item:${id}`).catch(() => {}));
    if (list) return list.ask(text, stay);
    pendingSendRef.current = { text, stay };
    return Promise.resolve(false); // Composer restores the text; the effect above sends it for real
  }

  return (
    <LoadingContext.Provider value={loadingNow}>
      {state.error && !trouble && (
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
      <main className="skink-list" data-home={nothingOpen || undefined} data-empty={(nothingOpen && noTasks) || undefined}>
        <BeforeChange when={place} before={beforeMoving} />
        <h1 data-testid="list-heading" className="skink-visually-hidden">What’s next?</h1>
        {!nothingOpen && (
          <button
            type="button"
            data-testid="new-task"
            className="skink-new"
            title={`New task (${navigator.platform.startsWith("Mac") ? "⌘N or ⌘T" : "Ctrl+N or Ctrl+T"})`}
            // The box closes when the keyboard leaves it, and this would open it again.
            onMouseDown={event => event.preventDefault()}
            onClick={onNew}
          >
            <svg viewBox="0 0 14 14" aria-hidden="true">
              <path d="M7 1.5v11M1.5 7h11" />
            </svg>
            New task
          </button>
        )}
        <Composer
          testId="add"
          label="What’s next?"
          action="Go"
          canDictate={nothingOpen && !signingIn}
          onCommand={list ? text => list.ask(text) : undefined}
          disabled={false}
          draft={draft}
          setDraft={setDraftTracked}
          address={address}
          fresh={fresh}
          at={state.open}
          pageTask={viewed}
          stopPageTurn={open && list && !trouble && (state.running.includes(open.identifier) || state.queued.includes(open.identifier) ||
            state.modelWaiting.includes(open.identifier) || !!state.next[open.identifier]) ? () => list.stop(open.identifier) : undefined}
          loading={!conversationShown && !(narrow && pageShown)}
          foot={nothingOpen ? <ModelLine wire={wire} choosing={choosing} model={model} choice={choice} /> : undefined}
          onSend={text => trySend(text, false)}
          onStay={text => trySend(text, true)}
        />
        {
          // Nothing open: the box is on top, your tasks under it, then the
          // word that memory lost a message, then suggestions — whether there are 0, 1 or 30
          // tasks. With a task open, this wrapper carries no layout of its
          // own: the list is the narrow column it always was.
        }
        <div className="skink-rows" onPointerEnter={() => setOverList(true)} onPointerLeave={() => setOverList(false)}>
          <BeforeChange when={`${offers} ${tasks}`} before={() => {
            const rows = document.querySelector<HTMLElement>(".skink-rows");
            rowsRef.current = rows && hadTasksRef.current ? snapshotRows(rows) : null;
          }} />
          {storageWarning && !shareAsked.some(asked => asked.instead && !asked.custom && asked.session === open?.sessionId) && (
            <p role="alert" className="skink-may-store" data-testid="storage-warning">{storageWarning}</p>
          )}
          <ul data-testid="list">
            {state.items?.map(row)}
            <MemoryRow memory={memory} saveFailed={saveFailed} hidden={memoryHidden} />
            {list &&
              offered.map(suggestion => (
                <SuggestionRow key={suggestion.identifier} suggestion={suggestion} list={list} disabled={disabled} />
              ))}
          </ul>
          <p role="status" className="skink-visually-hidden">
            {state.found.length > 0 && `${state.found.length} completed ${state.found.length === 1 ? "task" : "tasks"} found`}
          </p>
          {list && completed.length > 0 && (
            <section ref={foundRef} aria-labelledby="completed-heading">
              <h2 id="completed-heading" data-row="completed" data-testid="found-heading" className="skink-found-heading">Completed</h2>
              <ul>{completed.map(row)}</ul>
            </section>
          )}
        </div>
      </main>
      <UnderPage />
      <PageEdges client={agent?.client ?? null} about={`${openId} ${question}`} active={pageShown || (pageAside && conversationShown)}
        aside={pageAside && conversationShown} putAside={conversationShown && viewed !== null && !signingIn ? (on, hold, fromButton) => !!paneHost()?.setAside?.(viewed, on, hold, fromButton) : null}
        needsList={!!asking || !!state.error || !!trouble}
        required={question !== ""} onConversationHidden={setConversationHidden}
        stop={open && list && !trouble && (state.running.includes(open.identifier) || state.queued.includes(open.identifier) ||
          state.modelWaiting.includes(open.identifier) || !!state.next[open.identifier]) ? () => stopTask(list, open) : null} />
      {
        // Something open: the window's own left corner, as today — never
        // both at once, so model-change/model-progress/model-error never
        // appear twice.
      }
      {!nothingOpen && (
        <p className="skink-model">
          <ModelLine wire={wire} choosing={choosing} model={model} choice={choice} />
        </p>
      )}
      {open &&
        agent &&
        list &&
        createPortal(
          <div className="skink-pane-root">
            <DictationVisible value={!conversationHidden}>
            <Conversation
              key={open.identifier}
              reading={reading}
              initial={back?.item.identifier === open.identifier ? back.reading : null}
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
              permissionRequests={permissionRequests}
              shareAsked={shareAsked}
            />
            </DictationVisible>
          </div>,
          CONVERSATION_ROOT,
        )}
    </LoadingContext.Provider>
  );
}

const SAVE_FAILED = "Skink couldn't save some messages to memory. Please repeat anything you wanted it to remember or forget.";

/** Tells a screen reader how memory is doing. The bar in the box shows it
 * (Loading.tsx). Only lost messages have a row of their own in the list, under
 * your tasks and above the suggestions: never a task, so with no check circle.
 * `hidden` covers what's already said elsewhere (a download in progress, an
 * online model's own error), but not lost messages: those are earlier ones,
 * whatever goes on now. */
function MemoryRow({ memory: { word }, saveFailed, hidden }: { memory: MemoryState; saveFailed: boolean; hidden: boolean }) {
  const status = hidden ? "" : word;
  const state = saveFailed && (!status || status === "installed") ? "saveFailed" : status;
  // That it works is news only to someone who heard that it didn't yet.
  const missed = useRef(false);
  if (status && status !== "installed" && status !== "checking") missed.current = true;
  // Heard, and then another AI was chosen: it's no news when that's done.
  const told = useRef(false);
  if (status === "installed" && missed.current) told.current = true;
  else if (told.current) {
    told.current = false;
    missed.current = !!status && status !== "checking";
  }
  const said = state === "saveFailed" || (status === "installed" && !missed.current) ? "" : MEMORY_WORDS[status];

  const rowsRef = useRef<Map<string, RowSnap> | null>(null);
  const list = () => document.querySelector<HTMLElement>(".skink-rows");
  useLayoutEffect(() => {
    const now = list();
    if (now && rowsRef.current) rowsTravel(now, rowsRef.current);
    rowsRef.current = null;
  }, [saveFailed]);

  // Always there, and empty with nothing to say: a screen reader can miss the
  // first words of a status that arrives with them.
  return (
    <li role={saveFailed ? undefined : "none"} data-row={saveFailed ? "memory" : undefined} data-testid={saveFailed ? "memory-row" : undefined} className={saveFailed ? "skink-row-memory" : undefined}>
      <BeforeChange when={String(saveFailed)} before={() => {
        const now = list();
        rowsRef.current = now && snapshotRows(now);
      }} />
      <span id="skink-memory-state" role="status" data-testid="memory-state" data-state={state} className={saveFailed ? undefined : "skink-visually-hidden"}>
        {said && <span className={saveFailed ? "skink-visually-hidden" : undefined}>{said}{saveFailed && " "}</span>}
        {saveFailed && SAVE_FAILED}
      </span>
    </li>
  );
}

/** Where Skink's AI runs, and the way to change it, in one: in the box with
 * nothing open, and in the window's corner otherwise. */
function ModelLine({ choosing, model, choice, wire }: { choosing: ChoiceState; model: string; choice: ModelChoice; wire: SkinkWireClient | null }) {
  const [value, setValue] = useState<AnswerChoices>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [provider, label] = model.split(" · ");
  if (wire && provider && (provider === "Otari" || provider === "ChatGPT") &&
      label && ["Quick", "Everyday", "Deep", "Unavailable"].includes(label) && !choosing.working && !choosing.error) {
    const load = async (stop?: AnswerStop) => {
      if (busy) return false;
      setBusy(true);
      setError("");
      try {
        setValue(await wire.providers.answerChoices(provider, stop));
        return true;
      } catch {
        setError(stop ? "That choice isn’t available. Try another." : "Couldn’t check the choices. Try again.");
        return false;
      } finally {
        setBusy(false);
      }
    };
    const selected = label === "Unavailable" ? undefined : label as AnswerStop;
    const current = value?.provider === provider ? value : { provider, options: [] };
    return <AnswerChoice key={provider} value={{ ...current, selected, missing: !selected || current.missing }}
      busy={busy} error={error} choose={load} refresh={() => void load()} change={() => choice.change()} />;
  }
  const progress = choosing.working && (choosing.progress ?? `${STARTING[choosing.working]}…`);
  // The bar shows a download, so its words are only read out.
  return choosing.working === "local" ? (
    <span className="skink-model-coming">
      {navigator.platform.startsWith("Mac") ? "On this Mac" : "On this device"}
      <span data-testid="model-progress" className="skink-visually-hidden">{progress}</span>
      <button type="button" data-testid="model-cancel" aria-label="Cancel the download" title="Cancel the download" onClick={() => choice.cancel()}>
        <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M1 1l8 8M9 1L1 9" /></svg>
      </button>
    </span>
  ) : choosing.working ? (
    <>
      <span data-testid="model-progress">{progress}</span>
      <button type="button" data-testid="model-cancel" onClick={() => choice.cancel()}>
        Cancel
      </button>
    </>
  ) : (
    <>
      {/* The model's own name is a detail: read out, and on pointing. */}
      <button
        type="button"
        data-testid="model-change"
        title={model.includes(" · ") ? model : undefined}
        aria-label={model ? `Skink’s AI: ${model}. Change` : undefined}
        onClick={() => choice.change()}
      >
        {model.split(" · ")[0] || "Set up Skink’s AI"}
      </button>
    </>
  );
}

// Without `speech` there's no microphone anywhere. It's null unless
// skink.voice.enabled is on and the app has the speech files.
function Shell({ version, wire, cwd, speech = null }: {
  version: string; wire: SkinkWireClient; cwd: string; speech?: LocalDictation | null;
}) {
  const { phase, phaseMessageText, helps, agent, choice, settings, memories, model, storageWarning, link, permissionRequests, shareAsked, replaceAgent, tries, tryAgain, held } = useShell(wire, cwd);
  const ready = phase === "ready";
  const trying = phase === "connecting" && tries > 0;
  const signIn = helps !== "tryAgain" && helps;
  const said = phaseMessage(phase, phaseMessageText, tries);
  // The button goes once it has worked, and the keyboard with it.
  const retryRef = useRef<HTMLButtonElement | null>(null);
  const retried = useRef(false);
  useLayoutEffect(() => {
    const now = document.activeElement;
    // With the button gone, nothing has it: null, as this window has no body.
    const nowhere = !now || now === document.documentElement;
    if (ready && retried.current && nowhere) {
      document.querySelector<HTMLElement>("[data-testid=add-input]")?.focus();
    }
    retried.current = nowhere ? retried.current && phase === "connecting" : now === retryRef.current;
  });
  const choosing = useSyncExternalStore(choice.subscribe, choice.getSnapshot);
  const showingSettings = useSyncExternalStore(settings.subscribe, settings.getSnapshot).open;
  // Lifted above ListScreen so what's typed before the agent exists is
  // still there once it does.
  const [draft, setDraft] = useState("");
  const chooseAI = useCallback((at: SignIn | null) => choice.change(at), [choice]);

  // Tasks are this window's tabs, so closing one completes it.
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
        data-trying={trying || undefined}
        className={ready ? "skink-visually-hidden" : "skink-status"}
      >
        {said}
        {signIn && (
          <>
            {" "}
            <button ref={retryRef} type="button" className="skink-plain" data-testid="agent-sign-in" aria-disabled={choosing.working !== null} onClick={() => choice.change(signIn)}>
              {signIn.yes ? "Choose where it runs" : "Sign in again"}
            </button>
          </>
        )}
        {/* With words of the host's own, it says whether trying again helps. */}
        {(trying || (phase === "unavailable" && (!phaseMessageText || helps === "tryAgain"))) && (
          <>
            {" "}
            {/* Not disabled while it tries: that would lose the keyboard. */}
            <button ref={retryRef} type="button" className="skink-plain" data-testid="agent-retry" aria-disabled={trying} onClick={() => trying || tryAgain()}>
              Try again
            </button>
          </>
        )}
      </p>
      {link && (
        <p data-testid="incoming-link" className="skink-incoming-link">
          {link}
        </p>
      )}
      <ChooseAI value={chooseAI}>
      <WaitingNote value={waitingNote(choosing)}>
      <ModelName value={choosing.working ? "" : model}>
      <NotStartedNote value={notStartedNote(choosing, model)}>
        <Trouble value={trying ? "" : said}>
          <Dictation value={showingSettings || choosing.asking ? null : speech}>
          <ListScreen
            agent={agent}
            choice={choice}
            disabled={!ready}
            draft={draft}
            setDraft={setDraft}
            permissionRequests={permissionRequests}
            shareAsked={shareAsked}
            hostWire={wire}
            memoryAbout={`${phase} ${model} ${choosing.working}`}
            memoryHidden={!!choosing.working || (!!choosing.error && !choosing.asking)}
            replaceAgent={replaceAgent}
            held={held}
            choosing={choosing}
            model={model}
            storageWarning={storageWarning}
          />
          </Dictation>
        </Trouble>
      </NotStartedNote>
      </ModelName>
      </WaitingNote>
      </ChooseAI>
      <SettingsScreen
        settings={settings}
        memories={memories}
        sitesHost={wire.page}
        speech={speech}
        ai={model.split(" · ")[0]}
        busy={choosing.working !== null}
        change={() => {
          settings.close();
          choice.change();
        }}
      />
      <ChoiceScreen choice={choice} model={model} accounts={wire.page.accounts} activeModel={wire.providers.activeModel}
        servers={() => wire.otariSearch.chatServers() as Promise<string[]>} />
    </div>
  );
}

async function main() {
  const host = connectChromeHost(window);
  const wire = new SkinkWireClient(createInProcessTransport(host));
  const config = await wire.settings.config();
  const container = document.getElementById("root");
  if (!container) throw new Error("shell.xhtml is missing #root");
  const speech = await packagedDictation().catch(() => null);
  createRoot(container).render(<Shell version={config.GOOSE_VERSION} wire={wire} cwd={config.GOOSE_WORKING_DIR} speech={speech} />);
  document.documentElement.dataset.gooseVersion = config.GOOSE_VERSION;
  document.documentElement.dataset.localMemory = String(config.localMemory);
  document.documentElement.dataset.ready = "true";
}

main().catch(error => {
  document.documentElement.dataset.readyError = typeof error?.message === "string" ? error.message : String(error);
});
