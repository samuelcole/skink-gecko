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
