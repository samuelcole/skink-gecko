/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* The starting box rising to become the address box (DESIGN.md, "Motion").
   Only drawing: the real box is already in its new place, so typing, focus and
   clicks never wait for it. */

export const MOVE = { duration: 300, easing: "cubic-bezier(.3,.7,.2,1)" };

const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Where the box is, and how it looks with these words in it. Taken before the
 * change; `go` is called after it. */
export function boxTravels(box: HTMLElement, words: string): { go(): void } {
  if (still()) return { go() {} };
  const from = box.getBoundingClientRect();
  const look = getComputedStyle(box);
  const copy = document.createElement("div");
  copy.className = "skink-travel";
  copy.setAttribute("aria-hidden", "true");
  copy.textContent = words;
  Object.assign(copy.style, {
    left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px`,
    padding: look.padding, font: look.font, letterSpacing: look.letterSpacing,
    background: look.backgroundColor, boxShadow: look.boxShadow, borderRadius: look.borderRadius,
  });
  return {
    go() {
      const to = box.getBoundingClientRect();
      if (!to.width || !from.width || (to.top === from.top && to.left === from.left)) return;
      box.after(copy);
      const shrink = to.height / from.height;
      copy.animate([
        { transform: "none", opacity: 1 },
        { transform: `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${shrink})`, opacity: 0 },
      ], MOVE).finished.then(() => copy.remove(), () => copy.remove());
      // In its place all along, and seen once the copy has nearly gone.
      box.animate([
        { opacity: 0 }, { opacity: 0, offset: 0.5 }, { opacity: 1 },
      ], MOVE);
    },
  };
}

/** The box back in the open space: it's there at once, and seen as it fades in,
 * once the rows on their way to the middle have mostly passed it. */
export function boxArrives(box: HTMLElement): void {
  if (!still()) box.animate([{ opacity: 0 }, { opacity: 0, offset: 0.5 }, { opacity: 1 }], { ...MOVE, easing: "linear" });
}

/** The box growing over a page, or going back to one line, from the size it had. */
export function boxGrows(box: HTMLElement, from: DOMRect): void {
  const to = box.getBoundingClientRect();
  if (still() || from.height === to.height) return;
  box.animate([
    { height: `${from.height}px`, minHeight: 0, overflow: "hidden" },
    { height: `${to.height}px`, minHeight: 0, overflow: "hidden" },
  ], MOVE);
}

/* The list's rows, going to another place or making room. Only drawing, as
   above: the rows are already where they end up. */

export interface RowSnap {
  rect: DOMRect;
  copy: HTMLElement;
  size: number;
}

// How a row looks depends on where the list is, and its copy is outside the
// list, so the copy takes the look along.
const LOOK = [
  "display", "position", "top", "right", "bottom", "left", "box-sizing", "width", "height", "min-width", "min-height", "max-width", "max-height",
  "margin", "padding", "border", "border-radius", "background-color", "color", "opacity", "visibility", "overflow", "z-index", "inset",
  "font", "letter-spacing", "text-align", "text-decoration", "white-space", "overflow-wrap", "-webkit-text-stroke",
  "grid-template-columns", "grid-template-rows", "grid-area", "align-items", "align-content", "justify-content", "flex", "flex-wrap", "gap",
];

function copyOf(row: HTMLElement): HTMLElement {
  const copy = row.cloneNode(true) as HTMLElement;
  const from = [row, ...row.querySelectorAll<HTMLElement>("*")];
  const to = [copy, ...copy.querySelectorAll<HTMLElement>("*")];
  from.forEach((element, i) => {
    const look = getComputedStyle(element);
    for (const name of LOOK) to[i]!.style.setProperty(name, look.getPropertyValue(name));
    to[i]!.style.transition = "none";
    if (element instanceof HTMLTextAreaElement) (to[i] as HTMLTextAreaElement).value = element.value;
    for (const name of ["id", "data-testid", "data-row", "role", "aria-live"]) to[i]!.removeAttribute(name);
  });
  return copy;
}

/** Each word of a copy, in a span of its own. */
function words(copy: HTMLElement): HTMLElement[] {
  const found: HTMLElement[] = [];
  const texts: Text[] = [];
  const walk = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) texts.push(walk.currentNode as Text);
  for (const text of texts) {
    if (text.parentElement instanceof HTMLTextAreaElement) continue;
    text.replaceWith(...text.data.split(/(\s+)/).filter(Boolean).map(part => {
      if (/^\s/.test(part)) return part;
      const word = document.createElement("span");
      word.textContent = part;
      found.push(word);
      return word;
    }));
  }
  return found;
}

/** What a list scrolls in: it isn't the same element in the middle as beside a page. */
export function scroller(list: HTMLElement): HTMLElement {
  let at: HTMLElement | null = list;
  while (at && !/auto|scroll/.test(getComputedStyle(at).overflowY)) at = at.parentElement;
  return at ?? document.documentElement;
}

/** The rows in sight, by their own `data-row`. */
export function snapshotRows(list: HTMLElement): Map<string, RowSnap> {
  const seen = new Map<string, RowSnap>();
  if (still() || !list.checkVisibility()) return seen;
  const view = scroller(list).getBoundingClientRect();
  for (const row of list.querySelectorAll<HTMLElement>("[data-row]")) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom <= view.top + 1 || rect.top >= view.bottom - 1) continue;
    seen.set(row.dataset.row!, { rect, copy: copyOf(row), size: parseFloat(getComputedStyle(row).fontSize) });
  }
  return seen;
}

const travelling = new WeakMap<HTMLElement, () => void>();

/** Draws every row going from its place in `before` to the one it has now. A
 * row whose look changed goes both ways it was set, one fading into the other.
 * A list that's out of sight, before or now, just changes. */
export function rowsTravel(list: HTMLElement, before: Map<string, RowSnap>): void {
  travelling.get(list)?.();
  if (still() || !before.size) return;
  const after = snapshotRows(list);
  if (!after.size) return;
  const same = after.size === before.size && [...after].every(([key, { rect: a, size }]) => {
    const b = before.get(key);
    return b && b.size === size && b.rect.left === a.left && b.rect.top === a.top && b.rect.width === a.width && b.rect.height === a.height;
  });
  if (same) return;

  const layer = document.createElement("div");
  layer.className = "skink-rows-travel";
  layer.setAttribute("aria-hidden", "true");
  layer.inert = true;
  const moves: Animation[] = [];
  const put = ({ copy, rect }: RowSnap, ...ways: Keyframe[][]) => {
    Object.assign(copy.style, {
      position: "fixed", inset: "auto", margin: "0", listStyle: "none", left: `${rect.left}px`, top: `${rect.top}px`, transformOrigin: "0 0",
    });
    layer.append(copy);
    for (const way of ways) moves.push(copy.animate(way, { ...MOVE, fill: "both" }));
  };
  (list.closest(".skink-pane-root") ?? document.body).append(layer);
  // A row that only got wider or narrower: what sits in the same place in it
  // stays as it is, and only the words that wrap to another line change.
  const rewrap = (a: RowSnap, b: RowSnap, x: number, y: number) => {
    const back = document.createElement("div");
    const { backgroundColor, borderRadius } = a.copy.style;
    Object.assign(back.style, { position: "fixed", backgroundColor, borderRadius });
    a.copy.style.backgroundColor = "transparent";
    layer.append(back);
    const box = ({ left, top, width, height }: DOMRect) => ({ left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
    moves.push(back.animate([box(b.rect), box(a.rect)], { ...MOVE, fill: "both" }));
    put(b, [{ transform: "none" }, { transform: `translate(${-x}px, ${-y}px)` }]);
    put(a, [{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }]);
    b.copy.style.visibility = "hidden";
    for (const part of b.copy.querySelectorAll<HTMLElement>("*")) part.style.visibility = "hidden";
    const [was, now] = [b, a].map(({ copy }) => {
      const from = copy.getBoundingClientRect();
      return words(copy).map(word => {
        // A long one can be in pieces, on more than one line.
        return { word, at: [...word.getClientRects()].map(({ left, top }) => [left - from.left, top - from.top]) };
      });
    });
    now!.forEach(({ word, at }, i) => {
      const old = was![i];
      if (old && old.word.textContent === word.textContent && old.at.length === at.length
        && at.every(([left, top], j) => Math.abs(old.at[j]![0]! - left!) < 1 && Math.abs(old.at[j]![1]! - top!) < 1)) return;
      moves.push(word.animate([{ opacity: 0 }, { opacity: 0, offset: 0.25 }, { opacity: 1 }], { ...MOVE, fill: "both" }));
      if (!old) return;
      old.word.style.visibility = "visible";
      moves.push(old.word.animate([{ opacity: 1 }, { opacity: 0, offset: 0.25 }, { opacity: 0 }], { ...MOVE, fill: "both" }));
    });
  };
  for (const [key, a] of after) {
    const b = before.get(key);
    if (!b) {
      put(a, [{ opacity: 0 }, { opacity: 1 }]);
      continue;
    }
    const x = b.rect.left - a.rect.left, y = b.rect.top - a.rect.top;
    if (b.size === a.size && b.rect.width === a.rect.width) {
      put(a, [{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }]);
      continue;
    }
    if (b.size === a.size) {
      rewrap(a, b, x, y);
      continue;
    }
    const scale = b.size / a.size;
    put(a, [{ transform: `translate(${x}px, ${y}px) scale(${scale})` }, { transform: "none" }],
      [{ opacity: 0 }, { opacity: 1, offset: 0.5 }, { opacity: 1 }]);
    put(b, [{ transform: "none" }, { transform: `translate(${-x}px, ${-y}px) scale(${1 / scale})` }],
      [{ opacity: 1 }, { opacity: 0, offset: 0.3 }, { opacity: 0 }]);
  }
  for (const [key, b] of before) {
    if (!after.has(key)) put(b, [{ opacity: 1 }, { opacity: 0, offset: 0.4 }, { opacity: 0 }]);
  }
  list.classList.add("skink-rows-travelling");
  const end = () => {
    if (travelling.get(list) !== end) return;
    travelling.delete(list);
    moves.forEach(move => move.cancel());
    layer.remove();
    list.classList.remove("skink-rows-travelling");
    window.removeEventListener("pointerdown", end, true);
    window.removeEventListener("resize", end);
  };
  travelling.set(list, end);
  // The copies don't change, so what a press does, or where a new size puts
  // the rows, would be out of sight until they've gone.
  window.addEventListener("pointerdown", end, true);
  window.addEventListener("resize", end);
  void Promise.allSettled(moves.map(move => move.finished)).then(end);
}

/** Keeps the line being read where it is while a conversation's words wrap
 * anew. One at its end stays at its end by itself (shell.css). */
function lineStays(scroll: HTMLElement | null): () => void {
  if (!scroll || Math.abs(scroll.scrollTop) < 1) return () => {};
  const { top } = scroll.getBoundingClientRect();
  // The first letter in sight: a paragraph can be longer than the view.
  const line = document.createRange();
  // What's above the view is passed over whole, however long the conversation.
  const walk = document.createTreeWalker(scroll, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, part => {
    if (!(part instanceof Element)) return NodeFilter.FILTER_ACCEPT;
    const box = part.getBoundingClientRect();
    return box.height > 0 && box.bottom <= top + 1 ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
  });
  let found = false;
  while (!found && walk.nextNode()) {
    const text = walk.currentNode as Text;
    if (!text.length) continue;
    line.selectNodeContents(text);
    if (line.getBoundingClientRect().bottom <= top + 1) continue;
    let from = 0, to = text.length - 1;
    while (from < to) {
      const middle = (from + to) >> 1;
      line.setStart(text, middle);
      line.setEnd(text, middle + 1);
      if (line.getBoundingClientRect().top >= top) to = middle;
      else from = middle + 1;
    }
    line.setStart(text, from);
    line.setEnd(text, from + 1);
    found = line.getBoundingClientRect().height > 0;
  }
  if (!found) return () => {};
  const was = line.getBoundingClientRect().top;
  return () => {
    scroll.scrollTop += line.getBoundingClientRect().top - was;
  };
}

let columnsMoving: Animation[] = [];

/** A page opening beside a conversation that had the space to itself, or
 * closing: the list, the address box and the reply go to their new places, and
 * the words and the page fade in. Call it before the change, and what it
 * returns after. In a narrow window only one of them is ever in sight. */
export function columnsTravel(): () => void {
  if (matchMedia("(max-width: 899px)").matches) return () => {};
  const at = (id: string) => document.querySelector<HTMLElement>(`[data-testid=${id}]`);
  const stay = lineStays(at("transcript"));
  if (still()) return stay;
  const list = at("list");
  const rows = list && snapshotRows(list);
  const boxes = [at("add"), at("composer")].filter(box => box !== null).map(box => {
    const { left, bottom, width } = box.getBoundingClientRect();
    return { box, left, bottom, width, start: getComputedStyle(box).paddingInlineStart };
  });
  return () => {
    // One that was still on its way goes on from where it was drawn.
    columnsMoving.forEach(move => move.cancel());
    stay();
    columnsMoving = boxes.map(({ box, left, bottom, width, start }) => {
      const to = box.getBoundingClientRect();
      return box.animate([
        { width: `${width}px`, translate: `${left - to.left}px ${bottom - to.bottom}px`, paddingInlineStart: start },
        { width: `${to.width}px`, translate: "0 0", paddingInlineStart: getComputedStyle(box).paddingInlineStart },
      ], MOVE);
    });
    for (const part of [at("transcript"), document.getElementById("panes")]) part?.animate([{ opacity: 0 }, { opacity: 1 }], MOVE);
    if (list && rows) rowsTravel(list, rows);
  };
}
