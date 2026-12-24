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

/* The list's own rows, both ways: opening a task (the middle to the left
   column) and back, a row arriving or leaving (the memory line, a
   suggestion), or one just moving. Only drawing: the real rows are already
   where they end up, so focus and a click never wait for any of this. */

/** A row the list eases: `data-row` names it, stable across the change. */
const ROW_SELECTOR = "[data-row]";

export interface RowSnap {
  rect: DOMRect;
  clone: HTMLElement;
  font: number;
}

/** The place and look of every row now on screen (not scrolled out of the
 * part of `list` that actually shows), keyed by its own `data-row`. Read
 * this before a change, and again after, for rowsTravel(). */
export function snapshotRows(list: HTMLElement): Map<string, RowSnap> {
  const map = new Map<string, RowSnap>();
  const rows = list.querySelectorAll<HTMLElement>(ROW_SELECTOR);
  if (!rows.length) return map;
  const clip = scrollClip(rows[0]!).getBoundingClientRect();
  for (const row of rows) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom <= clip.top + 1 || rect.top >= clip.bottom - 1) continue; // not shown right now
    const key = row.dataset.row;
    if (!key) continue;
    const clone = row.cloneNode(true) as HTMLElement;
    clone.removeAttribute("id");
    clone.querySelectorAll("[id]").forEach(el => el.removeAttribute("id"));
    map.set(key, { rect, clone, font: parseFloat(getComputedStyle(row).fontSize) || 16 });
  }
  return map;
}

/** The nearest ancestor that actually clips/scrolls `el` — `.skink-rows`
 * when nothing is open, `.skink-list` itself once something is, whichever
 * is true when this runs. */
function scrollClip(el: HTMLElement): HTMLElement {
  let p = el.parentElement;
  while (p) {
    if (getComputedStyle(p).overflowY !== "visible") return p;
    p = p.parentElement;
  }
  return document.documentElement;
}

const rowTravels = new WeakMap<HTMLElement, { anims: Animation[]; layer: HTMLElement }>();

/** Stops a rowsTravel() already running on this list, leaving no copies and
 * the real rows shown at once: an interruption (another change arriving
 * before the first eased in) must never pile up or get stuck. */
export function stopRowsTravel(list: HTMLElement): void {
  const prior = rowTravels.get(list);
  if (!prior) return;
  rowTravels.delete(list);
  prior.anims.forEach(a => a.cancel());
  prior.layer.remove();
  list.classList.remove("skink-rows-travelling");
}

/** Eases every row from where `before` has it to where it is now: a plain
 * move if its look didn't change, grown or shrunk and cross-faded if it
 * crossed from the middle look to the column look or back (or the memory
 * row's own in open vs. unfilled look), a fade in place for one that
 * arrived or left. `before` is a snapshotRows() taken before the change;
 * this reads `list` for where things are now. Under Reduce Motion, or with
 * nothing to compare (the very first paint), it does nothing: already
 * instant. */
export function rowsTravel(list: HTMLElement, before: Map<string, RowSnap>): void {
  stopRowsTravel(list);
  if (still() || before.size === 0) return;
  const after = snapshotRows(list);
  let changed = after.size !== before.size;
  if (!changed) {
    for (const [key, a] of after) {
      const b = before.get(key);
      if (!b || b.font !== a.font || b.rect.left !== a.rect.left || b.rect.top !== a.rect.top || b.rect.width !== a.rect.width || b.rect.height !== a.rect.height) {
        changed = true;
        break;
      }
    }
  }
  if (!changed) return;
  const layer = document.createElement("div");
  layer.className = "skink-rows-travel";
  layer.setAttribute("aria-hidden", "true");
  document.body.append(layer);
  const anims: Animation[] = [];
  const put = (snap: RowSnap): HTMLElement => {
    const el = snap.clone;
    el.classList.add("skink-row-ghost");
    Object.assign(el.style, {
      position: "fixed", margin: "0", left: `${snap.rect.left}px`, top: `${snap.rect.top}px`,
      width: `${snap.rect.width}px`, height: `${snap.rect.height}px`,
    });
    layer.append(el);
    return el;
  };
  for (const [key, a] of after) {
    const b = before.get(key);
    const el = put(a);
    if (!b) {
      anims.push(el.animate([{ opacity: 0 }, { opacity: 1 }], { ...MOVE, fill: "both" }));
      continue;
    }
    const dx = b.rect.left - a.rect.left, dy = b.rect.top - a.rect.top;
    if (b.font === a.font) {
      anims.push(el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { ...MOVE, fill: "both" }));
      continue;
    }
    // Crossed from one look to the other: grows or shrinks into its new
    // place, fading in over the first half, while a copy of the old one
    // does the reverse, fading out over the first third — the same row
    // seen fading from one look into the other, not swapped at once.
    const scale = b.font / a.font;
    anims.push(el.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${scale})` }, { transform: "none" }], { ...MOVE, fill: "both" }));
    anims.push(el.animate([{ opacity: 0 }, { opacity: 1, offset: 0.5 }, { opacity: 1 }], { ...MOVE, fill: "both" }));
    const old = put(b);
    anims.push(old.animate([{ transform: "none" }, { transform: `translate(${-dx}px, ${-dy}px) scale(${1 / scale})` }], { ...MOVE, fill: "both" }));
    anims.push(old.animate([{ opacity: 1 }, { opacity: 0, offset: 0.3 }, { opacity: 0 }], { ...MOVE, fill: "both" }));
  }
  for (const [key, b] of before) {
    if (after.has(key)) continue;
    const el = put(b);
    anims.push(el.animate([{ opacity: 1 }, { opacity: 0, offset: 0.4 }, { opacity: 0 }], { ...MOVE, fill: "both" }));
  }
  list.classList.add("skink-rows-travelling");
  rowTravels.set(list, { anims, layer });
  Promise.allSettled(anims.map(a => a.finished)).then(() => {
    if (rowTravels.get(list)?.layer !== layer) return; // superseded already
    rowTravels.delete(list);
    layer.remove();
    list.classList.remove("skink-rows-travelling");
  });
}
