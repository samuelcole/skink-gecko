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

/** The box back in the open space: it's there at once, and seen as it fades in. */
export function boxArrives(box: HTMLElement): void {
  if (!still()) box.animate([{ opacity: 0 }, { opacity: 1 }], MOVE);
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
