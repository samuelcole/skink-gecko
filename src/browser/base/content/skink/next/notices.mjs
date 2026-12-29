/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The new UI's notices: a short line over the bottom of the page, for the
// result of something the person did there (a download, a page that crashed).
// A line belongs to a task and waits until that task is on show. It goes
// after 8 seconds in sight without a break; one about a failure stays until
// it's dismissed.

const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");

const SECONDS = 8;
// Keep room for a timed line even when nobody dismisses a failure.
const MOST = 3;
const MAX_FAILURES = MOST - 1;

function html(name, text = "") {
  const element = document.createElementNS("http://www.w3.org/1999/xhtml", name);
  element.textContent = text;
  return element;
}

/**
 * @param {object} shell
 * @param {() => ?string} shell.viewing the task on show, or null for none
 * @param {() => void} shell.focusPage where the keyboard goes when the line it was in leaves
 * @param {(page: ?BrowsingContext) => ?Element} shell.paneOf the pane a page is in, or was in when it closed
 */
export function createNotices({ viewing, focusPage, paneOf }) {
  const area = html("div");
  area.id = "notices";
  area.setAttribute("role", "status");
  document.documentElement.append(area);

  let notices = []; // oldest first
  // Tasks that are gone from the window. Their lines show wherever the person is.
  const closed = new Set();
  const here = n => n.task === undefined || n.task === viewing() || (closed.has(n.task) && !n.onlyThere);

  // A site picks its file names, so one can't reorder the words around it.
  const wordsFor = n => [html("bdi", n.name), ` ${n.text}${n.more ? ` Then ${n.more} more failed.` : ""}`];

  function lineFor(n) {
    const line = html("div");
    line.className = "notice";
    const words = html("span");
    words.append(...wordsFor(n));
    line.append(words);
    if (n.failed) {
      const button = html("button", "Dismiss");
      button.setAttribute("aria-label", `Dismiss: ${n.name}`);
      button.addEventListener("mousedown", e => e.preventDefault()); // a click leaves the keyboard where it was
      button.addEventListener("click", () => leave(n));
      line.append(button);
    }
    return line;
  }

  function leave(n) {
    notices = notices.filter(other => other !== n);
    clearTimeout(n.timer);
    const { line } = n;
    if (line) {
      if (line.contains(document.activeElement)) {
        focusPage();
      }
      line.toggleAttribute("leaving", true);
      Promise.allSettled(line.getAnimations().map(a => a.finished)).then(() => line.remove());
    }
    update();
  }

  function update(inFront = Services.focus.activeWindow === window) {
    // Closed tasks can bring their own failures alongside this task's.
    let failures = 0;
    const showing = notices.filter(n => here(n) && (!n.failed || ++failures <= MAX_FAILURES)).slice(0, MOST);
    for (const n of notices) {
      // Out of sight, its time stops, and starts again in full.
      if (!inFront || !showing.includes(n)) {
        clearTimeout(n.timer);
        n.timer = null;
      }
      if (n.line && !showing.includes(n)) {
        n.line.remove();
        n.line = null;
      }
    }
    for (const n of showing) {
      if (!n.line) {
        n.line = lineFor(n);
        area.append(n.line);
      }
      if (!n.failed && !n.timer && inFront) {
        n.timer = setTimeout(() => leave(n), SECONDS * 1000);
      }
    }
  }
  window.addEventListener("activate", () => update(true));
  window.addEventListener("deactivate", () => update(false));

  /** onlyThere: it's about what's on show with its task, so it's never shown anywhere else. */
  function add({ task, name, text, failed = false, onlyThere = false }) {
    const own = notices.filter(n => n.task === task);
    // One that can be taken back never counts others, or is counted with them.
    const failures = own.filter(n => n.failed && !n.onlyThere);
    if (failed && !onlyThere && failures.length >= MAX_FAILURES) {
      const last = failures.at(-1);
      last.more = (last.more ?? 0) + 1;
      last.line?.querySelector("span").replaceChildren(...wordsFor(last));
      return;
    }
    if (own.length >= MOST) {
      const old = own.find(n => !n.failed);
      if (old) {
        leave(old);
      }
    }
    notices.push({ task, name, text, failed, onlyThere });
    update();
  }

  // Downloads save to the person's download folder, where Firefox would open its downloads panel.
  const pages = new WeakMap(); // each unfinished download's page
  let before; // the downloads already there when the window opened
  // A download may have no browser we can identify. Keep every page until it stops.
  const active = new Set();
  let watching = false;
  const view = {
    onDownloadRemoved(d) { active.delete(d); },
    onDownloadAdded(d) {
      if (!d.stopped) active.add(d);
      if (before.has(d)) {
        return;
      }
      pages.set(d, paneOf(BrowsingContext.get(d.source.browsingContextId)?.top));
      this.onDownloadChanged(d);
    },
    onDownloadChanged(d) {
      if (d.stopped) active.delete(d);
      else active.add(d);
      if (!d.stopped || !pages.has(d)) {
        return;
      }
      const task = pages.get(d)?.skinkTask;
      pages.delete(d);
      const name = PathUtils.filename(d.target.path);
      if (d.succeeded) {
        add({ task, name, text: `downloaded to ${PathUtils.filename(PathUtils.parent(d.target.path))}.` });
      } else if (d.canceled) {
        add({ task, name, text: "was canceled." });
      } else {
        add({ task, name, text: "didn’t download.", failed: true });
      }
    },
  };
  Downloads.getList(Downloads.ALL).then(async list => {
    before = new Set(await list.getAll());
    const ready = list.addView(view);
    window.addEventListener("unload", () => list.removeView(view), { once: true });
    await ready;
    watching = true;
  });

  return {
    add,
    /** Takes back a line that's no longer true. */
    withdraw(task, name) {
      for (const n of notices.filter(n => n.task === task && n.name === name)) leave(n);
    },
    downloadsIdle: () => watching && !active.size,
    /** Lines from the pages beside the list become the task's own, as those pages do. */
    adopt(from, task) {
      for (const n of notices) {
        if (n.task === from) n.task = task;
      }
      update();
    },
    open(task) {
      closed.delete(task);
      update();
    },
    close(task) {
      closed.add(task);
      update();
    },
  };
}
