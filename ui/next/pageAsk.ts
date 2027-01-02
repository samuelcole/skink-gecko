/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/** What Skink wants to do on a page, read from the agent's question and put
 * into words. The page's words are always quoted, so they can't pass for the
 * window's own. What the AI says a step is for, or would do, is left out:
 * nothing checks it. Asked for a checkout button that wasn't there, one chose
 * "Sort by price" and said "The checkout process will start." */

/** The window's own words, or someone else's to put in quotes. */
export type Part = string | { quote: string; /** Set apart, since it can hold quote marks. */ own?: boolean };

export interface AskedStep {
  act: "click" | "type" | "press" | "choose";
  /** What would be typed, exactly. */
  text: string;
  key: string;
  /** The entry in a list, by the page's own name for it. */
  option: string;
  /** The entry's own optgroup, by the page's words for it. "" with none. */
  group: string;
  role: string;
  /** The agent confirmed an earlier press on this same button in this task. */
  repeat: boolean;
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
  effect: string;
  alwaysAsks: string[];
}

export interface PageAsk {
  site: string;
  steps: AskedStep[];
}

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
    group: act === "choose" ? plain(page.group) : "",
    role: plain(page.role),
    repeat: act === "click" && page.role === "button" && !!plain(page.name) && step.repeat === true,
    name: plain(page.name),
    under: plain(page.under),
    alike: count(page.alike),
    nth: count(page.nth),
    near: count(page.alike) > 1 ? plain(page.near) : "",
    holds: plain(page.holds),
    empty: Array.isArray(page.empty) ? page.empty.map(plain).filter(Boolean).slice(0, 5) : [],
    effect: typeof agent.effect === "string" ? agent.effect : "unsure",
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

/** Playing what's on the page, which Skink asks about every time. Or null. */
export function playAsk(toolCall: unknown): Part[] | null {
  const ask = record(record(record(record(toolCall)._meta).skink).ask);
  const { origin, action } = record(ask.browser);
  if (ask.kind !== "control" || action !== "play" || typeof origin !== "string" || !SITE.test(origin)) return null;
  return [`Skink wants to play what’s on ${origin.replace(/^https:\/\//, "")}.`];
}

/** The question before a site's own search, in a task that used memory: the
 * words, all of them, and the site they go to. Null for anything else. */
export function siteSearch(toolCall: unknown): Part[] | null {
  const { title, rawInput } = record(toolCall);
  const { url, search, ...more } = record(rawInput);
  if (title !== "pages__webpane_open" || typeof url !== "string" || typeof search !== "string" || !search.trim() || Object.keys(more).length) return null;
  const to = URL.canParse(url) ? new URL(url) : null;
  // Only a front page: anything more in the address is sent too, and the sentence doesn't say it.
  if (!to || !SITE.test(to.origin) || ![to.origin, to.origin + "/"].includes(to.href)) return null;
  return ["Skink wants to search ", to.origin.replace(/^https:\/\//, ""), " for ", { quote: search, own: true }, "."];
}

// Only the agent sets this, after matching the live link. It still asks alone.
const opensLink = (step: AskedStep) => step.act === "click" && step.role === "link" && step.effect === "open_link";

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

const repeatedButton = (step: AskedStep): Part[] => [
  { quote: step.name }, ...(step.near ? [" for ", { quote: step.near }] : under(step).length ? [" ", ...under(step)] : []),
];

/** The entry a step chooses, with its own optgroup beside it when it has one:
 * "from", since "under" already names the heading above the list. */
const chosen = (step: AskedStep): Part[] => [{ quote: step.option }, ...(step.group ? [" from ", { quote: step.group }] : [])];

/** One step on its own, as a sentence. */
export function sentence({ site, steps: [step] }: PageAsk): Part[] {
  if (step.repeat) return ["Skink already pressed ", ...repeatedButton(step), ". Press it again?"];
  const doing: Part[] =
    step.act === "type"
      ? ["type ", { quote: step.text }, " in ", ...thing(step)]
      : step.act === "press"
        ? [`press ${keyName(step.key)} in `, ...thing(step)]
        : step.act === "choose"
          ? ["choose ", ...chosen(step), " in ", ...thing(step)]
          : [opensLink(step) ? "open " : "press ", ...thing(step)];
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
  if (step.repeat) return { what: ["Press ", ...repeatedButton(step), " again. Skink already pressed it."], where: [] };
  if (step.act === "click") return { what: ["Click ", ...thing(step)], where: under(step) };
  const where: Part[] = ["in ", ...thing(step), ...(under(step).length ? [", ", ...under(step)] : [])];
  if (step.act === "choose") return { what: ["Choose ", ...chosen(step)], where };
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
  if (!biggest && step.effect !== "none" && !opensLink(step)) biggest = UNSURE;
  if (!biggest && asks.has("form")) biggest = FORM;
  if (!biggest && asks.has("lineBreak")) biggest = "Typing this may send it.";
  if (!biggest && asks.size) biggest = UNCHECKED;
  return [...(biggest ? [biggest] : []), ...(beside ? ["This is next to a password or card field."] : [])];
}

/** What the person might have missed: only what's there to see, not whether it
 * matters. */
export const stillEmpty = ({ empty }: Pick<AskedStep, "empty">): Part[] | null =>
  empty.length ? ["Still empty: ", ...empty.flatMap((name, index): Part[] => [...(index ? [", "] : []), { quote: name }]), "."] : null;

export const allowLabel = ({ steps }: PageAsk): string => (steps.length > 1 ? `Allow all ${steps.length}` : "Allow once");

/** How many of a list's lines end below what's on show. Half a pixel of
 * rounding doesn't hide one. */
export const moreBelow = (bottoms: number[], shownTo: number): number => bottoms.filter(bottom => bottom > shownTo + 1).length;
