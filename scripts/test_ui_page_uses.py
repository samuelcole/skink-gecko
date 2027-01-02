"""Rendered check for what Skink keeps about the person's last use of each task's page, in the new UI (skink.ui.next).

Same app, stand-in agent, pages and arguments as test_ui_page_changes.py;
needs no model. Skink keeps, for each task, when the person last clicked,
typed or scrolled in its pages, and the page's address: it leaves a page
alone while the person is using it. Each check reads what is kept
(SkinkAgent.uses) and records it beside its screenshot, as <name>.json.

- test_a_use_moves_with_its_page: a page opened by its address is clicked,
  then gets its first words. What was kept about it is the new task's.
- test_closing_the_window: what is kept about the window's own tasks goes
  with the window, and nothing else does. One of the two was clicked before
  its task had a conversation. The app has one window at a time,
  so another window's use is made as SkinkAgent is told of any: with
  userInput(), for a page in the hidden window, which stays open. Mac only:
  elsewhere the app quits with its last window, and all it kept with it.
"""

import json
import sys
import unittest
from pathlib import Path

from marionette_driver.keys import Keys
from marionette_driver.marionette import Marionette

from test_ui_next import MAC, executable, take_option
from test_ui_page_changes import UIPageChanges

# What is kept, by task: how the page was used, its address, when, when it was last more than a scroll,
# and whether it was in this window (`here`).
KEPT = """
    const {SkinkAgent} = ChromeUtils.importESModule("resource:///actors/SkinkAgent.sys.mjs");
    const kept = shell => Object.fromEntries([...SkinkAgent.uses].map(([task, use]) => [String(task),
      {input: use.input, url: use.url, at: use.at, pressed: use.pressed ?? null, here: use.window === shell}]));
"""


class UIPageUses(UIPageChanges):
    def kept(self, m: Marionette) -> dict:
        return m.execute_script(KEPT + "return kept(window);")

    def test_a_use_moves_with_its_page(self):
        m, site = self.start()
        self.real_type(m, "[data-testid=add-input]", site + "/shop" + Keys.ENTER)
        self.arrived(m, site + "/shop")
        self.click_page(m, "#press")
        self.wait(lambda: self.kept(m), "the click to be kept")
        before = self.kept(m)
        self.record.append({"stage": "a page opened by its address, then clicked", "kept": before})
        self.assertEqual([(use["input"], use["url"], use["here"]) for use in before.values()], [("click", site + "/shop", True)])
        self.assertEqual([use["pressed"] for use in before.values()], [use["at"] for use in before.values()], "a click, not a scroll")

        self.real_type(m, "[data-testid=composer-input]", "say hello" + Keys.ENTER)
        task = self.session_of("say hello")
        self.idle(m)
        self.assertNotIn(task, before, "the page had no conversation when it was clicked")
        after = self.kept(m)
        self.record.append({"stage": "its first words", "task": task, "kept": after})
        self.assertEqual(after, {task: next(iter(before.values()))}, "the same use, now the new task's")

    @unittest.skipUnless(MAC, "elsewhere the app quits with its last window")
    def test_closing_the_window(self):
        m, site = self.start(last_look=False)
        # The first task's page is clicked before it has a conversation, so what is kept about it has moved once.
        self.real_type(m, "[data-testid=add-input]", site + "/shop" + Keys.ENTER)
        self.arrived(m, site + "/shop")
        self.click_page(m, "#press")
        self.wait(lambda: self.kept(m), "the click in the first task's page to be kept")
        self.real_type(m, "[data-testid=composer-input]", "say hello" + Keys.ENTER)
        first = self.session_of("say hello")
        self.idle(m)
        moved = self.kept(m)
        self.assertEqual(list(moved), [first], "kept as the first task's")
        self.assertEqual((moved[first]["here"], moved[first]["pressed"]), (True, moved[first]["at"]), "still this window's, and a click")
        second = self.open_task(m, site + "/notes")
        self.click_page(m, "#press")
        self.wait(lambda: second in self.kept(m), "the click in the second task's page to be kept")
        # A scroll in a page of a window that stays open.
        m.execute_script(KEPT + """
            SkinkAgent.userInput({skinkTask: "elsewhere", skinkHeld: null, currentURI: Services.io.newURI(arguments[0]),
                                  documentGlobal: Services.appShell.hiddenDOMWindow}, "wheel");
        """, script_args=[site + "/elsewhere"])
        before = self.kept(m)
        self.record.append({"stage": "two tasks, each page clicked, and a scroll in another window", "kept": before})
        used = lambda kept: {task: (use["input"], use["url"]) for task, use in kept.items()}
        elsewhere = {"elsewhere": ("scroll", site)}
        self.assertEqual(used(before), {first: ("click", site + "/shop"), second: ("click", site + "/notes"), **elsewhere})
        self.assertEqual({task: use["here"] for task, use in before.items()}, {first: True, second: True, "elsewhere": False})
        self.assertEqual(before[first], moved[first], "the first task's is as it was when it moved")
        self.screenshot(m, self._testMethodName + "-before")

        # From the hidden window, so that the script outlives the window it closes.
        left = self.data_root / "kept-after.json"
        m.execute_script(KEPT + """
            const hidden = Services.appShell.hiddenDOMWindow, old = window, [file] = arguments;
            hidden.setTimeout(() => {
              old.close();
              const waiting = hidden.setInterval(() => {
                if (!old.closed) return;
                hidden.clearInterval(waiting);
                // After anything the closing window still had to do.
                hidden.setTimeout(() => hidden.IOUtils.writeJSON(file, kept(old)), 1000);
              }, 100);
            }, 0);
        """, script_args=[str(left)])
        self.wait(lambda: self.heard("ended"), "the window's agent to be stopped", timeout=30)
        self.wait(left.exists, "what is kept once the window has closed", timeout=30)
        after = json.loads(left.read_text())
        self.record.append({"stage": "the window closes", "kept": after})
        self.assertEqual(used(after), elsewhere, "only the other window's use is kept")
        self.assertEqual(after, {"elsewhere": before["elsewhere"]}, "and it is as it was")


def load_tests(loader, tests, pattern):
    """Only this file's checks, not the ones it builds on."""
    return unittest.TestSuite(UIPageUses(name) for name in loader.getTestCaseNames(UIPageUses) if name in UIPageUses.__dict__)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(f"usage: {sys.argv[0]} <path to packaged app> [--output DIR] [unittest args...]")
    UIPageUses.app_src = Path(sys.argv[1])
    if not executable(UIPageUses.app_src).is_file():
        sys.exit("expected a packaged Skink Gecko.app, or the Linux app folder")
    output, rest = take_option(sys.argv[2:], "--output")
    UIPageUses.output = Path(output) if output else Path(__file__).resolve().parents[1] / "dist/e2e-results"
    UIPageUses.output.mkdir(exist_ok=True, parents=True)
    unittest.main(argv=["test_ui_page_uses", *rest], verbosity=2)
