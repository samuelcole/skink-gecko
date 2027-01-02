/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* The starting box rising to become the address box (DESIGN.md, "Motion").
   Only drawing: the real box is already in its new place, so typing, focus and
   clicks never wait for it. */

export const MOVE = { duration: 300, easing: "cubic-bezier(.3,.7,.2,1)" };

export const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

const ROOT = document.documentElement;

interface Piece {
  text: string;
  rect: DOMRect;
}

/** Each word of a text and where it's drawn. A word that's broken over two
 * lines, here or in `like`, is in letters. */
function wordsIn(node: Node, like?: Node): Piece[] {
  const range = document.createRange();
  const text = node.textContent ?? "";
  const rects = (of: Node, from: number, to: number) => {
    range.setStart(of, from);
    range.setEnd(of, to);
    return [...range.getClientRects()].filter(({ width }) => width > 0);
  };
  const found: Piece[] = [];
  for (const { 0: word, index } of text.matchAll(/\S+/g)) {
    const whole = [node, ...(like ? [like] : [])].every(of => rects(of, index, index + word.length).length === 1);
    let at = index;
    for (const part of whole ? [word] : word) {
      const rect = rects(node, at, at + part.length)[0];
      if (rect) found.push({ text: part, rect });
      at += part.length;
    }
  }
  return found;
}

/** Where the box is, and how it looks. Taken before the change; `go` is called
 * after it. The empty box goes to its new place, and the words that were in it
 * go to `asked`, the first line of the conversation. They're drawn only once,
 * and at full strength, all the way. */
export function boxTravels(box: HTMLElement, words: string, asked: () => HTMLElement | null): { go(): void } {
  if (still()) return { go() {} };
  const size = ({ left, top, width, height }: DOMRect) => ({ left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
  const looks = () => {
    const { backgroundColor, boxShadow, borderRadius } = getComputedStyle(box);
    return { ...size(box.getBoundingClientRect()), backgroundColor, boxShadow, borderRadius };
  };
  const from = looks();
  const field = box.querySelector("textarea")!;
  const at = field.getBoundingClientRect();
  const type = getComputedStyle(field);
  const { fontFamily, fontStyle, fontWeight, letterSpacing } = type;
  const fontSize = parseFloat(type.fontSize);
  const lineHeight = parseFloat(type.lineHeight);
  const scrolled = field.scrollTop;
  const seen = field.parentElement!.getBoundingClientRect();
  const layer = (name: string) => {
    const made = document.createElement("div");
    made.className = name;
    made.setAttribute("aria-hidden", "true");
    return made;
  };
  return {
    go() {
      const moves: Animation[] = [];
      const copy = layer("skink-travel");
      // It still has the keyboard, which goes to the reply next.
      const to = { ...looks(), boxShadow: `inset 0 0 0 1px ${getComputedStyle(ROOT).getPropertyValue("--line")}` };
      // It's out of sight in a narrow window, so there it just goes.
      const stays = box.checkVisibility();
      Object.assign(copy.style, from);
      box.after(copy);
      moves.push(copy.animate(stays ? [from, to] : [{ opacity: 1 }, { opacity: 0 }], { ...MOVE, fill: "both" }));
      if (stays) {
        // The copy is its ground until it's there. What's in it comes last.
        const bare = { backgroundColor: "transparent", boxShadow: "none" };
        box.animate([{ ...bare, opacity: 0 }, { ...bare, opacity: 0, offset: 0.5 }, { ...bare, opacity: 1 }], MOVE);
      }
      const line = asked();
      const text = line?.firstChild;
      if (words && line && text && line.checkVisibility()) {
        const drawn = layer("skink-travel skink-travel-words");
        drawn.textContent = words;
        Object.assign(drawn.style, {
          left: `${at.left}px`, top: `${at.top - scrolled}px`, width: `${at.width}px`,
          fontFamily, fontStyle, fontWeight, letterSpacing, fontSize: `${fontSize}px`, lineHeight: `${lineHeight}px`,
        });
        copy.after(drawn);
        // Each word goes to its own place, so none is drawn twice, even when
        // the lines break at other words there.
        const was = wordsIn(drawn.firstChild!, text);
        const now = wordsIn(text, drawn.firstChild!);
        if (was.length !== now.length || was.length > 300) drawn.remove();
        else {
          Object.assign(drawn.style, { left: "0", top: "0", width: "auto" });
          drawn.replaceChildren(...was.map(({ text: word, rect }, k) => {
            const { left, top, width, height } = now[k]!.rect;
            const span = document.createElement("span");
            span.textContent = word;
            Object.assign(span.style, { left: `${rect.left}px`, top: `${rect.top}px`, lineHeight: `${rect.height}px` });
            const hidden = rect.bottom <= seen.top + 1 || rect.top >= seen.bottom - 1;
            // One that ends up on another line would cross the others, so it's
            // away while they pass.
            const line = (pieces: Piece[]) => Math.round((pieces[k]!.rect.top - pieces[0]!.rect.top) / pieces[0]!.rect.height);
            const crosses = line(was) !== line(now);
            const way = `translate(${left - rect.left}px, ${top - rect.top}px) scale(${width / rect.width}, ${height / rect.height})`;
            moves.push(span.animate([{ transform: "none" }, { transform: way }], { ...MOVE, fill: "both" }));
            if (hidden) moves.push(span.animate([{ opacity: 0 }, { opacity: 1 }], { ...MOVE, fill: "both" }));
            else if (crosses) moves.push(span.animate([{ opacity: 1 }, { opacity: 0, offset: 0.12 }, { opacity: 0, offset: 0.7 }, { opacity: 1 }], { ...MOVE, easing: "linear", fill: "both" }));
            return span;
          }));
          ROOT.toggleAttribute("data-asking-travels", true);
        }
      }
      const end = () => {
        moves.forEach(move => move.cancel());
        box.parentElement?.querySelectorAll(".skink-travel").forEach(made => made.remove());
        ROOT.toggleAttribute("data-asking-travels", false);
        window.removeEventListener("resize", end);
      };
      window.addEventListener("resize", end);
      boxEnds = end;
      void Promise.allSettled(moves.map(move => move.finished)).then(() => boxEnds === end && end());
    },
  };
}

// Ends the box's move where it's going, for one that starts before it's there.
let boxEnds = () => {};

/** The box coming back to the middle, from wherever it was. */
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
 * A list that's out of sight, before or now, just changes. `arrives` is a row
 * that's new with this change. */
export function rowsTravel(list: HTMLElement, before: Map<string, RowSnap>, arrives?: string): void {
  travelling.get(list)?.();
  // It was never seen where it was: it comes in where it's going.
  if (arrives) before.delete(arrives);
  if (still() || (!before.size && !arrives)) return;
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
      // The others are still on their way past its place at first.
      put(a, [{ opacity: 0 }, { opacity: 0, offset: 0.95 }, { opacity: 1 }]);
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
function lineStays(scroll: HTMLElement | null): () => boolean {
  if (!scroll || Math.abs(scroll.scrollTop) < 1) return () => false;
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
  if (!found) return () => false;
  const was = line.getBoundingClientRect().top;
  return () => {
    // A streaming reply can replace a text node's value and collapse the
    // saved letter to the beginning of its paragraph.
    if (line.collapsed || !scroll.contains(line.startContainer)) return false;
    scroll.scrollTop += line.getBoundingClientRect().top - was;
    return true;
  };
}

let columnsMoving: Animation[] = [];
let lineHolding: AbortController | undefined;

/** The change of columns can wrap the download bar on a later frame. The
 * transcript already anchors ordinary bar changes; here it is also rewrapping,
 * so keep using the same line anchor until the two moves finish. */
function holdLineThroughBar(stay: () => boolean, scroll: HTMLElement | null) {
  const root = document.documentElement;
  if (!scroll || !root.style.getPropertyValue("--loading-room")) return;
  const hold = lineHolding = new AbortController();
  for (const event of ["pointerdown", "wheel", "keydown", "resize"]) {
    window.addEventListener(event, () => hold.abort(), { capture: true, signal: hold.signal });
  }
  const size = () => getComputedStyle(root).getPropertyValue("--loading-room");
  const until = performance.now() + (still() ? 0 : MOVE.duration);
  let room = size(), frames = 0;
  const follow = (time: number) => {
    if (hold.signal.aborted || !scroll.isConnected) return hold.abort();
    const now = size();
    if (room !== now && !stay()) return hold.abort();
    room = now;
    const moving = root.getAnimations().some(animation => animation.playState === "running" &&
      animation instanceof CSSTransition && animation.transitionProperty === "--loading-room");
    if (++frames < 2 || time < until || moving) requestAnimationFrame(follow);
    else hold.abort();
  };
  requestAnimationFrame(follow);
}

/** A page opening beside a conversation that had the space to itself, or
 * closing: the list, the address box and the reply go to their new places, and
 * the words and the page fade in. Call it before the change, and what it
 * returns after. In a narrow window only one of them is ever in sight. */
export function columnsTravel(pageButton = false): () => void {
  if (matchMedia("(max-width: 899px)").matches) return () => {};
  const at = (id: string) => document.querySelector<HTMLElement>(`[data-testid=${id}]`);
  const words = at("transcript");
  const stay = lineStays(words);
  const holdLine = () => {
    lineHolding?.abort();
    if (stay()) holdLineThroughBar(stay, words);
  };
  if (still()) return holdLine;
  const list = at("list");
  const rows = list && snapshotRows(list);
  const page = document.getElementById("panes");
  const wordsBefore = words?.getBoundingClientRect();
  const boxes = [at("add"), at("composer")].filter(box => box !== null).map(box => {
    const { left, bottom, width } = box.getBoundingClientRect();
    return { box, left, bottom, width, start: getComputedStyle(box).paddingInlineStart };
  });
  return () => {
    boxEnds();
    // One that was still on its way goes on from where it was drawn.
    columnsMoving.forEach(move => move.cancel());
    holdLine();
    const options = pageButton ? { ...MOVE, id: "skink-edge-travel" } : MOVE;
    columnsMoving = boxes.map(({ box, left, bottom, width, start }) => {
      const to = box.getBoundingClientRect();
      // A side that was hidden doesn't have a position to come from.
      if (pageButton && !width) return box.animate([{ opacity: 0 }, { opacity: 1 }], options);
      return box.animate([
        { width: `${width}px`, translate: `${left - to.left}px ${bottom - to.bottom}px`, paddingInlineStart: start },
        { width: `${to.width}px`, translate: "0 0", paddingInlineStart: getComputedStyle(box).paddingInlineStart },
      ], options);
    });
    if (pageButton) {
      if (words) {
        const frames = wordsBefore?.width ? [
          { translate: `${wordsBefore.left - words.getBoundingClientRect().left}px 0` }, { translate: "0 0" },
        ] : [{ opacity: 0 }, { opacity: 1 }];
        columnsMoving.push(words.animate(frames, options));
      }
      if (page && !document.documentElement.hasAttribute("page-aside")) {
        columnsMoving.push(page.animate([
          { clipPath: "inset(0 100% 0 0 round 10px 10px 0 0)" }, { clipPath: "inset(0 0 0 0 round 10px 10px 0 0)" },
        ], options));
      }
    } else {
      for (const part of [words, page]) part?.animate([{ opacity: 0 }, { opacity: 1 }], MOVE);
    }
    if (list && rows) rowsTravel(list, rows);
  };
}
