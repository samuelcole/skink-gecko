/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/** Calls back on Cmd-W (Ctrl-W elsewhere), before a page beside the list or
 * macOS's menu bar gets it. Returns what stops listening. */
export function onCloseKey(close: () => void): () => void {
  const mac = navigator.platform.startsWith("Mac");
  function onKeyDown(event: KeyboardEvent) {
    const accel = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    if (!accel || event.isComposing || event.shiftKey || event.altKey || event.key.toLowerCase() !== "w") return;
    event.preventDefault();
    event.stopPropagation();
    // Held down, it would finish the task and then close the window too.
    if (!event.repeat) close();
  }
  window.addEventListener("keydown", onKeyDown, true);
  return () => window.removeEventListener("keydown", onKeyDown, true);
}
