/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/** What Skink wants to do on a page, read from the agent's question and put
 * into words. The page's words and the AI's are always quoted, so neither can
 * pass for the window's own. */

/** The window's own words, or someone else's to put in quotes. */
export type Part = string | { quote: string; /** Set apart, since it can hold quote marks. */ own?: boolean };

export interface AskedStep {
  act: "click" | "type" | "press" | "choose";
  /** What would be typed, exactly. */
  text: string;
  key: string;
  /** The entry in a list, by the page's own name for it. */
  option: string;
  role: string;
  name: string;
  under: string;
  /** How many have its name, which one it is, and the words in its row if
   * they tell it apart. */
  alike: number;
  nth: number;
  near: string;
  /** What a field without a name has in it. */
  holds: string;
  /** Boxes beside a button that have nothing in them. */
  empty: string[];
  why: string;
  effect: string;
  guess: string;
  alwaysAsks: string[];
}

export interface PageAsk {
  site: string;
  steps: AskedStep[];
}

const MOST_GUESS = 80;

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/** Someone else's words on one line, without the marks that could end the
 * quote around them or turn the text beside them around. */
function plain(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ")
    .replace(/[“”„‟"]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

const count = (value: unknown): number => (typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 1);

function readStep(value: unknown): AskedStep | null {
  const step = record(value);
  const act = step.do;
  if (act !== "click" && act !== "type" && act !== "press" && act !== "choose") return null;
  if (act === "type" && typeof step.text !== "string") return null;
  if (act === "press" && !plain(step.key)) return null;
  if (act === "choose" && !plain(step.option)) return null;
  const { alwaysAsks } = record(step.browser);
  if (!Array.isArray(alwaysAsks)) return null;
  const page = record(step.page);
  const agent = record(step.agent);
  return {
    act,
    text: act === "type" ? (step.text as string) : "",
    key: act === "press" ? plain(step.key) : "",
    option: act === "choose" ? plain(step.option) : "",
    role: plain(page.role),
    name: plain(page.name),
    under: plain(page.under),
    alike: count(page.alike),
    nth: count(page.nth),
    near: count(page.alike) > 1 ? plain(page.near) : "",
    holds: plain(page.holds),
    empty: Array.isArray(page.empty) ? page.empty.map(plain).filter(Boolean).slice(0, 5) : [],
    why: plain(agent.why),
    effect: typeof agent.effect === "string" ? agent.effect : "unsure",
    guess: plain(agent.guess),
    alwaysAsks: alwaysAsks.map(String),
  };
}

export interface LevelAsk {
  site: string;
  from: string;
  to: string;
  why: string;
}

const LEVELS: Record<string, string> = { guide: "You drive", act_with_ok: "Ask me first", act_on_own: "Do it for me" };
const SITE = /^https?:\/\/[^\s/]+$/;

/** Skink asking to go further on a site in this task, or null. */
export function readLevel(toolCall: unknown): LevelAsk | null {
  const ask = record(record(record(record(toolCall)._meta).skink).ask);
  const { origin, from, to } = record(ask.browser);
  if (ask.kind !== "level" || typeof origin !== "string" || !SITE.test(origin)) return null;
  if (typeof from !== "string" || typeof to !== "string" || !Object.hasOwn(LEVELS, from) || !Object.hasOwn(LEVELS, to)) return null;
  return { site: origin.replace(/^https:\/\//, ""), from: LEVELS[from]!, to: LEVELS[to]!, why: plain(record(ask.agent).why) };
}

const asksAlone = (step: AskedStep) => step.effect !== "none" || step.alwaysAsks.length > 0;

/** The question in a permission request's tool call, or null when it isn't one
 * this can word in full. The caller then shows everything as it came. */
export function readAsk(toolCall: unknown): PageAsk | null {
  const ask = record(record(record(record(toolCall)._meta).skink).ask);
  const { origin } = record(ask.browser);
  if (ask.kind !== "actions" || typeof origin !== "string" || !SITE.test(origin)) return null;
  if (!Array.isArray(ask.steps) || !ask.steps.length) return null;
  const steps = ask.steps.map(readStep);
  if (!steps.every(step => step !== null)) return null;
  // A list has no warnings. The agent never puts such a step in one.
  if (steps.length > 1 && steps.some(asksAlone)) return null;
  return { site: origin.replace(/^https:\/\//, ""), steps };
}

const ROLES: Record<string, string> = {
  button: "a button",
  link: "a link",
  checkbox: "a checkbox",
  radio: "a choice",
  combobox: "a menu",
  menuitem: "a menu item",
  tab: "a tab",
  textbox: "a field",
  searchbox: "a search field",
};

const ordinal = (n: number): string => {
  const teen = n % 100 > 10 && n % 100 < 14;
  return `${n}${(!teen && { 1: "st", 2: "nd", 3: "rd" }[n % 10]) || "th"}`;
};

/** The thing on the page, by its own name if it has one. When others have the
 * same name, by its row, or else by its place among them. */
const thing = (step: AskedStep): Part[] => {
  const kind = ROLES[step.role] ?? "something";
  if (!step.name && step.holds) return [`${kind.replace(/^an? /, "the ")} that says `, { quote: step.holds }];
  const own: Part = step.name ? { quote: step.name } : `${kind} with no name`;
  if (step.alike < 2) return [own];
  if (step.near) return [own, " next to ", { quote: step.near }];
  const many = step.role === "link" ? "links" : step.role === "checkbox" ? "checkboxes" : "buttons";
  return [`the ${ordinal(step.nth)} of ${step.alike} `, ...(step.name ? [own, ` ${many}`] : [`${many} with no name`])];
};

const KEYS: Record<string, string> = { ArrowUp: "the up arrow", ArrowDown: "the down arrow", ArrowLeft: "the left arrow", ArrowRight: "the right arrow" };
const keyName = (key: string) => KEYS[key] ?? key;

/** What it's under on the page, which tells one of several "Delete" buttons
 * from the next. */
const under = (step: AskedStep): Part[] => (step.under && !step.near ? ["under ", { quote: step.under }] : []);

/** One step on its own, as a sentence. */
export function sentence({ site, steps: [step] }: PageAsk): Part[] {
  const doing: Part[] =
    step.act === "type"
      ? ["type ", { quote: step.text }, " in ", ...thing(step)]
      : step.act === "press"
        ? [`press ${keyName(step.key)} in `, ...thing(step)]
        : step.act === "choose"
          ? ["choose ", { quote: step.option }, " in ", ...thing(step)]
          : ["press ", ...thing(step)];
  return ["Skink wants to ", ...doing, ...(under(step).length ? [" ", ...under(step)] : []), ` on ${site}.`];
}

/** Text to be typed that won't fit in a line or two, or has lines or quote
 * marks of its own.
 * Then the question says where it goes first, and shows it below. */
export const longText = ({ steps }: PageAsk): string | null => {
  const [step] = steps;
  // Quote marks in it could seem to end it, and the rest to be Skink's own words.
  return steps.length === 1 && step!.act === "type" && (step!.text.length > 80 || /[\r\n“”„‟"]/.test(step!.text)) ? step!.text : null;
};

/** What comes before a long text: "Skink wants to type this into “Message” on …:" */
export function longSentence({ site, steps: [step] }: PageAsk): Part[] {
  return ["Skink wants to type this into ", ...thing(step!), ...(under(step!).length ? [" ", ...under(step!)] : []), ` on ${site}:`];
}

export const heading = ({ site, steps }: PageAsk): string => `Skink wants to do ${steps.length} things on ${site}`;

/** A step's line in a list, and the quieter line that says where it is. */
export function listed(step: AskedStep): { what: Part[]; where: Part[] } {
  if (step.act === "click") return { what: ["Click ", ...thing(step)], where: under(step) };
  const where: Part[] = ["in ", ...thing(step), ...(under(step).length ? [", ", ...under(step)] : [])];
  if (step.act === "choose") return { what: ["Choose ", { quote: step.option }], where };
  return { what: step.act === "type" ? ["Type ", { quote: step.text, own: true }] : [`Press ${keyName(step.key)}`], where };
}

const CLAIMS: [string, string][] = [
  ["pays", "This pays for something."],
  ["deletes", "This deletes something."],
  ["publishes", "This posts something."],
  ["sends", "This sends something."],
];

/** The AI isn't sure what the step does. */
const UNSURE = "Skink can't tell what this does.";
/** The browser couldn't check the step, whatever the AI says. */
const UNCHECKED = "Skink couldn't check what this does.";
/** It sends a form, and the AI didn't say that it sends anything. */
const FORM = "This sends a form.";

/** Why a step gets a question of its own: only the biggest reason, and always
 * the one about a password or card field. */
export function warnings(step: AskedStep): string[] {
  const asks = new Set(step.alwaysAsks);
  const beside = asks.delete("sensitive");
  let biggest = CLAIMS.find(([effect]) => effect === step.effect)?.[1];
  // When Skink isn't sure, sending may be the least of it.
  if (!biggest && step.effect !== "none") biggest = UNSURE;
  if (!biggest && asks.has("form")) biggest = FORM;
  if (!biggest && asks.has("lineBreak")) biggest = "Typing this may send it.";
  if (!biggest && asks.size) biggest = UNCHECKED;
  return [...(biggest ? [biggest] : []), ...(beside ? ["This is next to a password or card field."] : [])];
}

/** What the person might have missed: only what's there to see, not whether it
 * matters. */
export const stillEmpty = ({ empty }: Pick<AskedStep, "empty">): Part[] | null =>
  empty.length ? ["Still empty: ", ...empty.flatMap((name, index): Part[] => [...(index ? [", "] : []), { quote: name }]), "."] : null;

/** At most about 80 characters, ending with a whole word. */
export function shortGuess(guess: string): string {
  const characters = [...guess];
  if (characters.length <= MOST_GUESS) return guess;
  const cut = characters.slice(0, MOST_GUESS).join("");
  const word = /\s/.test(characters[MOST_GUESS]) ? cut : cut.replace(/\s+\S*$/, "");
  return `${word.replace(/[\s.,;:!?–—-]+$/, "")}…`;
}

/** What the AI says about it: its guess when it isn't sure what a step does,
 * and otherwise its reason. */
export function agentSays(step: AskedStep): { label: string; words: string; guess: boolean } | null {
  if (step.effect !== "none" && !CLAIMS.some(([effect]) => effect === step.effect) && step.guess) {
    return { label: "Skink's guess:", words: shortGuess(step.guess), guess: true };
  }
  // For an ordinary step the AI's reason only repeats what was asked for.
  return step.why && asksAlone(step) ? { label: "Skink's reason:", words: step.why, guess: false } : null;
}

export const allowLabel = ({ steps }: PageAsk): string => (steps.length > 1 ? `Allow all ${steps.length}` : "Allow once");

/** How many of a list's lines end below what's on show. Half a pixel of
 * rounding doesn't hide one. */
export const moreBelow = (bottoms: number[], shownTo: number): number => bottoms.filter(bottom => bottom > shownTo + 1).length;
