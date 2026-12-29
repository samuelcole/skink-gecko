"""Rendered check for remembering the sites the person visits (skink.ui.visits).

Same app, helpers and arguments as test_ui_searches.py, with the same made-up
https sites on this machine. SKINK_SCRIPTED_AGENT is skink-agent's memory-agent
test build, with skink/visits.

- test_a_visit_is_remembered: after half a minute in front, with when it was.
  Not a page left sooner, nor one Skink opened, until the person uses it. Then
  told to the local model, when it's asked about.
- test_clearing_the_history_clears_them: one page, then all of it. The site is
  in no file of the agent's afterwards.
- test_a_private_window_leaves_nothing
- test_off_it_watches_nothing
- test_without_memory_it_watches_nothing: while the window says that nothing is
  being remembered.
"""

import json
import sys
import time
import unittest
from pathlib import Path
from unittest import mock

from test_ui_next import executable, take_option
from test_ui_searches import UISearches

STAY = 30


class UIVisits(UISearches):
    def open_sites(self, on=True, memory="stand-in"):
        self.enterContext(mock.patch.object(type(self), "run_app", self.with_visits(on, memory)))
        m = self.open_shops(on=False)
        if memory:
            # A page opened before memory works is no visit, and the stand-in answers at once.
            self.wait(lambda: '"action":"connect"' in self.sent.read_text(), "memory to start")
            time.sleep(2)
        return m

    def with_visits(self, on, memory):
        run_app = UISearches.run_app
        def run(test, *args, extra_prefs, **more):
            return run_app(test, *args, memory=memory, extra_prefs={**extra_prefs, "skink.ui.visits": on}, **more)
        return run

    @property
    def native(self):
        return self.data_root / "service/native"

    def kept(self):
        try:
            return {v["site"].removeprefix("https://").removesuffix(".example"): v["at"]
                    for v in json.loads((self.native / "visits.json").read_text())["visits"]}
        except FileNotFoundError:
            return {}

    def asked(self, action):
        return sum(f'"action":"{action}"' in line for line in self.sent.read_text().splitlines() if "skink/visits" in line)

    def test_a_visit_is_remembered(self):
        m = self.open_sites()
        # Compared with the history as the agent starts, before any visit.
        self.wait(lambda: self.asked("remove") == 1, "the first comparison with the history")
        self.visit(m, "enter")
        time.sleep(STAY / 3)
        came = time.time() * 1000
        self.visit(m, "get")
        time.sleep(STAY / 2)
        self.assertEqual(self.kept(), {})
        self.wait(lambda: self.kept(), "the visit to be kept", timeout=STAY)
        self.assertEqual(set(self.kept()), {"get"})
        self.assertLess(abs(self.kept()["get"] - came), 5000)

        # As if Skink had opened it.
        self.visit(m, "post")
        m.execute_script("""ChromeUtils.importESModule("resource:///actors/SkinkAgent.sys.mjs")
            .SkinkAgent.localAddresses.acting(window.skinkPaneHost.selected())""")
        time.sleep(STAY + 12)
        self.assertEqual(set(self.kept()), {"get"})
        self.click_page(m, "#box")
        self.wait(lambda: "post" in self.kept(), "a page of Skink's that the person used")
        self.assertEqual(set(self.kept()), {"get", "post"})
        self.assertEqual(self.asked("visit"), 2)  # each told of once

        self.run_item(m, "Which sites FROM BEFORE do I read? SHOW")
        said = lambda: m.execute_script("return document.querySelector('[data-testid=turn]')?.textContent ?? ''")
        self.wait(lambda: "days_visited" in said(), "the local model to be told", timeout=30)
        self.assertIn("https://get.example", said())
        self.assertNotIn("enter.example", said())

    def test_clearing_the_history_clears_them(self):
        m = self.open_sites()
        for name in ("get", "post"):
            self.visit(m, name)
            self.wait(lambda: name in self.kept(), f"the visit to {name}", timeout=STAY + 20)
        clear = lambda what: m.execute_async_script(f"""
            const done = arguments[0];
            const {{PlacesUtils}} = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
            PlacesUtils.history.{what}.then(() => done(true), e => done(String(e)));""")
        self.assertIs(clear('remove("https://get.example/")'), True)
        self.wait(lambda: "get" not in self.kept(), "one page's visit to go")
        self.assertEqual(set(self.kept()), {"post"})
        # The page is still open. It isn't kept again for being there.
        self.assertIs(clear("clear()"), True)
        self.wait(lambda: not self.kept(), "every visit to go")
        time.sleep(STAY + 12)
        self.assertEqual(self.kept(), {})
        held = [str(p) for p in self.native.rglob("*") if p.is_file()
                and any(site in p.read_bytes() for site in (b"get.example", b"post.example"))]
        self.assertEqual(held, [])

    def test_a_private_window_leaves_nothing(self):
        m = self.open_sites()
        opened = m.execute_async_script("""
            const done = arguments[0];
            (async () => {
              const {rememberVisits} = ChromeUtils.importESModule("resource:///actors/SkinkSearchParent.sys.mjs");
              const asked = {}, windows = [];
              for (const kind of ["ordinary", "private"]) {
                const win = Services.ww.openWindow(null, "chrome://browser/content/blanktab.html", "_blank",
                  "chrome,remote,fission,width=700,height=500" + (kind === "private" ? ",private" : ",non-private"), null);
                await new Promise(r => win.addEventListener("load", r, {once: true}));
                const b = win.document.createXULElement("browser");
                for (const [k, v] of Object.entries({type: "content", remote: "true", maychangeremoteness: "true", messagemanagergroup: "browsers"}))
                  b.setAttribute(k, v);
                b.style = "position:fixed;inset:0;width:600px;height:400px";
                win.document.documentElement.append(b);
                b.docShellIsActive = true;
                b.loadURI(Services.io.newURI("https://get.example/"), {triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({})});
                asked[kind] = [];
                win.skinkPaneHost = {selected: () => b};
                rememberVisits(win, {watching: () => 1, ask: async params => {
                  asked[kind].push(params.action);
                  return {visits: [], kept: true};
                }});
                windows.push(win);
              }
              window.visitCheck = {asked, windows};
              return windows.map(win => win.browsingContext.usePrivateBrowsing);
            })().then(value => done(value), error => done(String(error)));
        """)
        self.assertEqual(opened, [False, True])
        time.sleep(STAY + 15)
        asked = m.execute_script("""
            const {asked, windows} = window.visitCheck;
            const pages = windows.map(win => win.skinkPaneHost.selected().contentTitle);
            for (const win of windows) win.close();
            return {...asked, pages};""")
        self.assertEqual(asked.pop("pages"), ["front", "front"])
        self.assertEqual(asked, {"ordinary": ["visit", "list", "remove"], "private": []})

    def test_a_page_from_before_memory_worked(self):
        """It stays on show once memory works, but they opened it before."""
        self.too_early(noticed=True)

    def test_a_page_from_before_memory_came_back(self):
        """The window didn't notice that memory was away. The agent did, and says no."""
        self.too_early(noticed=False)

    def too_early(self, noticed):
        m = self.open_sites()
        self.assertIs(m.execute_async_script("""
            const done = arguments[1];
            const noticed = arguments[0];
            (async () => {
              const {rememberVisits} = ChromeUtils.importESModule("resource:///actors/SkinkSearchParent.sys.mjs");
              const win = Services.ww.openWindow(null, "chrome://browser/content/blanktab.html", "_blank", "chrome,remote,fission,width=700,height=500,non-private", null);
              await new Promise(r => win.addEventListener("load", r, {once: true}));
              const b = win.document.createXULElement("browser");
              for (const [k, v] of Object.entries({type: "content", remote: "true", maychangeremoteness: "true", messagemanagergroup: "browsers"}))
                b.setAttribute(k, v);
              b.style = "position:fixed;inset:0;width:600px;height:400px";
              win.document.documentElement.append(b);
              b.docShellIsActive = true;
              // Null while the page is away, as when the window is minimized.
              win.skinkPaneHost = {selected: () => check.away ? null : b};
              const check = window.visitCheck = {win, on: noticed ? 0 : 1, since: Infinity, told: [], refused: 0,
                open: url => b.loadURI(Services.io.newURI(url), {triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({})})};
              rememberVisits(win, {watching: () => check.on, ask: async params => {
                if (params.action !== "visit") return {visits: []};
                const kept = params.at >= check.since;
                if (kept) check.told.push(params.site);
                else check.refused++;
                return {kept};
              }});
              check.open("https://get.example/");
              return true;
            })().then(done, error => done(String(error)));""", script_args=[noticed]), True)
        self.wait(lambda: m.execute_script("return window.visitCheck.win.skinkPaneHost.selected().contentTitle") == "front", "the page to open")
        time.sleep(6)
        m.execute_script("const check = window.visitCheck; check.since = Date.now(); check.on ||= check.since")
        time.sleep(STAY + 15)
        # Asked about once, not every few seconds.
        self.assertEqual(m.execute_script("return [window.visitCheck.told, window.visitCheck.refused]"), [[], 0 if noticed else 1])
        # Nor again once the page has been away and is back.
        m.execute_script("window.visitCheck.away = true")
        time.sleep(8)
        m.execute_script("window.visitCheck.away = false")
        time.sleep(STAY + 15)
        self.assertEqual(m.execute_script("return [window.visitCheck.told, window.visitCheck.refused]"), [[], 0 if noticed else 1])
        # Another page of that site, opened since, is one.
        m.execute_script("window.visitCheck.open('https://get.example/?more')")
        self.wait(lambda: m.execute_script("return window.visitCheck.told.length"), "a page opened since", timeout=STAY + 20)
        self.assertEqual(m.execute_script("const {win, told} = window.visitCheck; win.close(); return told"), ["https://get.example"])

    def test_off_it_watches_nothing(self):
        m = self.open_sites(on=False)
        self.visit(m, "get")
        time.sleep(STAY + 12)
        self.assertEqual(self.asked("visit"), 0)
        self.assertFalse((self.native / "visits.json").exists())

    def test_without_memory_it_watches_nothing(self):
        m = self.open_sites(memory=None)
        self.visit(m, "get")
        time.sleep(STAY + 12)
        self.assertIn("Nothing is being remembered", m.execute_script("return document.documentElement.textContent"))
        self.assertEqual(self.asked("visit"), 0)
        self.assertFalse((self.native / "visits.json").exists())


def load_tests(loader, tests, pattern):
    """Only this file's own checks."""
    return unittest.TestSuite(UIVisits(name) for name in loader.getTestCaseNames(UIVisits) if name in UIVisits.__dict__)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(f"usage: {sys.argv[0]} <path to packaged app> [--output DIR] [unittest args...]")
    UIVisits.app_src = Path(sys.argv[1])
    if not executable(UIVisits.app_src).is_file():
        sys.exit("expected a packaged Skink Gecko.app, or the Linux app folder")
    output, rest = take_option(sys.argv[2:], "--output")
    UIVisits.output = Path(output) if output else Path(__file__).resolve().parents[1] / "dist/e2e-results"
    UIVisits.output.mkdir(exist_ok=True, parents=True)
    unittest.main(argv=["test_ui_visits", *rest], verbosity=2)
