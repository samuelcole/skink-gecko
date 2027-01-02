"""Rendered check for results that come late in the new UI (skink.ui.next).

Same app, helpers and arguments as test_ui_next.py; needs no model. In each
check a stand-in holds one answer back until the check lets it go, so the
order of events is the check's own and never a matter of timing:

- test_a_page_coming_back_leaves_the_keyboard_where_it_went: Skink covers a
  page that had the keyboard while the next one loads. If nobody takes the
  keyboard meanwhile, the page has it back. If the person clicks into the
  reply box meanwhile, the box keeps it.
- test_a_picture_that_comes_after_the_wait_is_let_go: the picture of a page,
  taken to stand in for it, comes after Skink has stopped waiting for it. It
  is released, and nothing is kept.
- test_a_picture_of_a_page_that_moved_on_is_thrown_away: the picture comes once
  the pane is on another page. It isn't kept for that page.
- test_an_old_memory_status_does_not_replace_a_newer_one: the answer to an
  earlier Try again comes after memory has started. The window goes on
  saying that memory works, and the agent isn't started again.
"""

import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from marionette_driver.keys import Keys
from marionette_driver.marionette import Marionette

from test_ui_next import SCRIPTED_AGENT, UINext, executable, take_option

# Skink's memory starts when the window asks this agent for it.
ANCHOR = '    elif method == "skink/preferences":'
MEMORY_AGENT = SCRIPTED_AGENT.replace(ANCHOR, '    elif method == "_skink/memory": out(id=m["id"], result={})\n' + ANCHOR, 1)
assert MEMORY_AGENT != SCRIPTED_AGENT, "the scripted agent no longer has the line this one is added before"

# Who has the keyboard: the page on show, one of Skink's own boxes, or nobody.
KEYBOARD = """
    const keyboard = () => {
      const el = document.activeElement;
      if (el === window.skinkPaneHost.selected()) return "page";
      return [null, document.body, document.documentElement].includes(el) ? "nobody" : el.dataset?.testid || el.localName;
    };
"""


class UILateResults(UINext):
    def serve(self, pages: dict) -> str:
        """Pages by path. One given as (start, rest) sends its start, and its
        rest once self.rest[path] is set: until then it's still loading."""
        self.rest = rest = {path: threading.Event() for path, body in pages.items() if isinstance(body, tuple)}
        for event in rest.values():
            self.addCleanup(event.set)

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                body = pages.get(self.path)
                start, end = body if isinstance(body, tuple) else (body or b"", b"")
                self.send_response(200 if body else 404)
                self.send_header("Content-Type", "text/html")
                self.send_header("Content-Length", str(len(start) + len(end)))
                self.end_headers()
                self.wfile.write(start)
                self.wfile.flush()
                if end:
                    rest[self.path].wait(120)
                    self.wfile.write(end)

        server = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Handler))
        server.daemon_threads = True
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        return f"http://127.0.0.1:{server.server_port}"

    def arrived(self, m: Marionette, url: str) -> None:
        """The page on show is this one, it has loaded, and nothing covers it."""
        self.wait(lambda: m.execute_script("""
            const b = window.skinkPaneHost.selected();
            return b?.currentURI.spec === arguments[0] && !b.webProgress.isLoadingDocument && !!b.contentTitle && !b.skinkCovered;
        """, script_args=[url]), url)

    def keyboard(self, m: Marionette) -> str:
        return m.execute_script(KEYBOARD + "return keyboard();")

    def type_keys(self, m: Marionette, text: str) -> None:
        """Real keys, to whatever has the keyboard."""
        m.execute_script("""
            const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
            if (!tip.beginInputTransactionForTests(window)) throw new Error("no keyboard");
            for (const key of arguments[0]) {
              const event = new KeyboardEvent("", {key, keyCode: key.toUpperCase().charCodeAt(0)});
              tip.keydown(event);
              tip.keyup(event);
            }
        """, script_args=[text])

    # The keyboard, when a covered page comes back.

    def hold_painted(self, m: Marionette) -> None:
        """From now on a page's word that it has painted reaches Skink only
        after let_paint(). Skink uncovers a page it opens once the page says
        so. The page is asked all the same, so what comes back is really there."""
        m.execute_script("""
            const {SkinkPageParent} = ChromeUtils.importESModule("resource:///actors/SkinkPageParent.sys.mjs");
            const ask = Object.getPrototypeOf(SkinkPageParent.prototype).sendQuery;
            const late = window.skinkLate = {asked: 0, painted: Promise.withResolvers()};
            SkinkPageParent.prototype.sendQuery = function (name, data) {
              if (name !== "Skink:Painted") return ask.call(this, name, data);
              late.asked++;
              const said = ask.call(this, name, data);
              said.catch(() => {});
              return late.painted.promise.then(() => said);
            };
        """)

    def covered_with_the_keyboard_owed(self, m: Marionette) -> None:
        self.wait(lambda: m.execute_script("""
            const b = window.skinkPaneHost.selected();
            return b.skinkCovered && b.skinkHadKeys && window.skinkLate.asked > 0;
        """), "the page to be covered while it had the keyboard, and asked whether it has painted")

    def let_paint(self, m: Marionette) -> dict:
        """The page says it has painted. Returns how things were just before:
        a check that got here too late must not pass."""
        return m.execute_script(KEYBOARD + """
            const b = window.skinkPaneHost.selected();
            const was = {covered: b.skinkCovered, owed: b.skinkHadKeys, keyboard: keyboard()};
            window.skinkLate.painted.resolve();
            return was;
        """)

    def open_over_a_page_with_the_keyboard(self, m: Marionette, url: str) -> None:
        """The person has asked for `url`, and Skink opens it over a page that has the keyboard."""
        for name in ("go", "held"):
            (self.data_root / name).unlink(missing_ok=True)
        self.real_type(m, "[data-testid=composer-input]", "later " + url + Keys.ENTER)
        self.wait(lambda: (self.data_root / "held").exists(), "the agent to have the message")
        # Not a click: a page the person has used since their message is theirs, and Skink leaves it alone.
        m.execute_script("window.skinkPaneHost.focus(String(window.skinkPaneHost.selected().browserId))")
        self.assertEqual(self.keyboard(m), "page")
        self.hold_painted(m)
        (self.data_root / "go").touch()
        self.covered_with_the_keyboard_owed(m)

    def answered(self, m: Marionette, path: str, url: str) -> None:
        self.rest[path].set()
        self.wait(lambda: m.execute_script(
            "return document.querySelector('[data-testid=task-status]')?.dataset.status") == "idle", "the answer", timeout=30)
        self.arrived(m, url)

    def test_a_page_coming_back_leaves_the_keyboard_where_it_went(self):
        page = lambda name: (f"<!doctype html><title>{name}</title><h1>Page {name}</h1>".encode(), b"<p>The rest of it.</p>")
        site = self.serve({"/one": b"<!doctype html><title>one</title><h1>Page one</h1>", "/two": page("two"), "/three": page("three")})
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        self.run_item(m, "open " + site + "/one")
        self.arrived(m, site + "/one")
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=composer-input]')"), "the reply box")

        # Nobody takes the keyboard meanwhile: the page has it back.
        self.open_over_a_page_with_the_keyboard(m, site + "/two")
        was = self.let_paint(m)
        self.assertEqual(was, {"covered": True, "owed": True, "keyboard": "nobody"})
        self.wait(lambda: not m.execute_script("return window.skinkPaneHost.selected().skinkCovered"), "the page to come back")
        self.assertEqual(self.keyboard(m), "page", "nobody else had the keyboard, so the page has it back")
        self.answered(m, "/two", site + "/two")

        # The person clicks into the reply box meanwhile: it keeps the keyboard.
        self.open_over_a_page_with_the_keyboard(m, site + "/three")
        self.real_click(m, "[data-testid=composer-input]")
        self.assertEqual(self.keyboard(m), "composer-input")
        self.screenshot(m, self._testMethodName + "-covered")
        was = self.let_paint(m)
        self.assertEqual(was, {"covered": True, "owed": True, "keyboard": "composer-input"})
        self.wait(lambda: not m.execute_script("return window.skinkPaneHost.selected().skinkCovered"), "the page to come back")
        self.assertEqual(self.keyboard(m), "composer-input", "the page that came back took the keyboard from the reply box")
        self.type_keys(m, "kept")
        self.assertEqual(m.execute_script("return document.querySelector('[data-testid=composer-input]').value"), "kept")
        self.screenshot(m, self._testMethodName + "-back")
        self.answered(m, "/three", site + "/three")
        self.assertEqual(m.execute_script("return document.querySelector('[data-testid=composer-input]').value"), "kept")

    # The picture of a page.

    def ask_for_a_picture(self, m: Marionette) -> dict:
        """Skink takes a picture of the page on show, as it does before it
        opens another there. The picture is really taken, and kept from Skink
        until give_picture(). Skink's wait for it, a second long, doesn't end
        until stop_waiting()."""
        asked = m.execute_async_script("""
            const done = arguments[0];
            const b = window.skinkPaneHost.selected(), page = b.browsingContext.currentWindowGlobal;
            const draw = page.skinkRealSnapshot ??= page.drawSnapshot;
            const timeout = window.skinkRealTimeout ??= window.setTimeout;
            const late = window.skinkLate = {page, asked: 0, waits: [], bitmap: null, done: false, give: Promise.withResolvers()};
            page.drawSnapshot = function (...how) {
              late.asked++;
              late.taken = draw.apply(page, how).then(bitmap => {
                late.bitmap = bitmap;
                late.size = [bitmap.width, bitmap.height];
              });
              late.next = true; // the wait is the next thing Skink starts
              return late.give.promise;
            };
            window.setTimeout = function (run, ms, ...more) {
              if (!late.next || ms !== 1000) return timeout.call(window, run, ms, ...more);
              late.next = false;
              late.waits.push(run);
              return 0;
            };
            window.skinkPaneHost.picture(b).then(() => {
              late.done = true;
            });
            if (!late.taken) return done({error: "Skink asked for no picture"});
            late.taken.then(() => done({asked: late.asked, waits: late.waits.length, done: late.done, size: late.size}),
                            error => done({error: String(error)}));
        """)
        self.assertEqual({**asked, "size": None}, {"asked": 1, "waits": 1, "done": False, "size": None}, asked)
        self.assertGreater(min(asked["size"]), 0, "a real picture of the page")
        return asked

    PICTURE = """
        const picture = () => {
          const b = window.skinkPaneHost.selected(), late = window.skinkLate, kept = b.skinkPicture;
          return {done: late.done, bitmap: [late.bitmap.width, late.bitmap.height],
                  kept: kept ? [kept.localName, kept.width, kept.height] : null, of: b.skinkPictureOf?.spec ?? null};
        };
    """

    def picture(self, m: Marionette) -> dict:
        return m.execute_script(self.PICTURE + "return picture();")

    def stop_waiting(self, m: Marionette) -> None:
        """Skink's second is up."""
        m.execute_script("window.skinkLate.waits.shift()()")

    def give_picture(self, m: Marionette) -> dict:
        """The picture comes. Returns how things are once Skink has been told,
        before anything else happens."""
        return m.execute_async_script(self.PICTURE + """
            const late = window.skinkLate, done = arguments[0];
            late.give.resolve(late.bitmap);
            late.give.promise.then(() => done(picture()));
        """)

    def picture_done(self, m: Marionette) -> None:
        self.wait(lambda: m.execute_script("return window.skinkLate.done"), "Skink to be done with the picture")

    def a_picture_in_time_is_kept(self, m: Marionette, url: str) -> None:
        """Otherwise "nothing is kept" would say nothing."""
        size = self.ask_for_a_picture(m)["size"]
        self.give_picture(m)
        self.picture_done(m)
        self.assertEqual(self.picture(m), {"done": True, "bitmap": [0, 0], "kept": ["canvas", *size], "of": url})
        self.stop_waiting(m)
        self.assertEqual(self.picture(m), {"done": True, "bitmap": [0, 0], "kept": ["canvas", *size], "of": url})

    def start_on_a_page(self) -> tuple:
        site = self.serve({name: f"<!doctype html><title>{name}</title><h1>Page {name}</h1>".encode() for name in ("/a", "/b")})
        m = self.run_app(ui_next=True, url=site + "/a")
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=add-input]')"), "the list")
        self.arrived(m, site + "/a")
        return m, site

    def test_a_picture_that_comes_after_the_wait_is_let_go(self):
        m, site = self.start_on_a_page()
        size = self.ask_for_a_picture(m)["size"]
        self.stop_waiting(m)
        self.picture_done(m)
        self.assertEqual(self.picture(m), {"done": True, "bitmap": size, "kept": None, "of": None},
                         "Skink goes on without a picture, and the one still to come is nobody's yet")
        self.assertEqual(self.give_picture(m), {"done": True, "bitmap": [0, 0], "kept": None, "of": None},
                         "a picture that came too late was left held, or was kept")
        self.a_picture_in_time_is_kept(m, site + "/a")

    def test_a_picture_of_a_page_that_moved_on_is_thrown_away(self):
        m, site = self.start_on_a_page()
        self.ask_for_a_picture(m)
        m.execute_script("""window.skinkPaneHost.selected().fixupAndLoadURIString(arguments[0],
            {triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({})})""", script_args=[site + "/b"])
        self.arrived(m, site + "/b")
        self.assertTrue(m.execute_script(
            "return window.skinkPaneHost.selected().browsingContext.currentWindowGlobal !== window.skinkLate.page"), "another document")
        self.assertFalse(self.picture(m)["done"], "Skink is still waiting for the picture")
        self.give_picture(m)
        self.picture_done(m)
        self.assertEqual(self.picture(m), {"done": True, "bitmap": [0, 0], "kept": None, "of": None},
                         "the picture of the page before was kept for this one")
        self.stop_waiting(m)
        self.a_picture_in_time_is_kept(m, site + "/b")

    # Memory's status.

    def hold_flag_reads(self, m: Marionette, flag: Path) -> None:
        """What the disk says about memory's own switch reaches the window
        only once let_flag_reads() is called. It is read at once all the
        same, so a held answer is the one the disk gave then."""
        m.execute_script("""
            const system = Cu.getGlobalForObject(ChromeUtils.importESModule("resource:///actors/SkinkUIHost.sys.mjs").connect);
            if (system === window || typeof system.IOUtils?.readUTF8 !== "function") throw new Error("not the modules' own IOUtils");
            const [flag] = arguments, read = system.IOUtils.readUTF8;
            const late = window.skinkLate = {holding: true, held: [], gate: Promise.withResolvers()};
            system.IOUtils.readUTF8 = function (path, ...how) {
              const answer = read.call(system.IOUtils, path, ...how);
              if (!late.holding || path !== flag) return answer;
              answer.catch(() => {});
              const later = late.gate.promise.then(() => answer);
              late.held.push(later.then(() => "read", () => "unreadable"));
              return later;
            };
        """, script_args=[str(flag)])

    def let_flag_reads(self, m: Marionette) -> list:
        return m.execute_async_script("""
            const late = window.skinkLate, done = arguments[0];
            late.gate.resolve();
            Promise.all(late.held).then(done);
        """)

    def memory_bar(self, m: Marionette):
        """The kind of bar about memory that's on show, if any: "failed" comes with Try again."""
        return m.execute_script("""
            const bars = [...document.querySelectorAll("[data-testid=loading][data-kind]")].filter(el => el.getClientRects().length);
            return bars.map(bar => bar.dataset.kind);
        """)

    def test_an_old_memory_status_does_not_replace_a_newer_one(self):
        # The agent starts without memory: the switch it reads can't be read.
        flag = "service/native/memory-enabled"
        m = self.run_app(ui_next=True, agent=MEMORY_AGENT, memory="stand-in", files={flag + "/keep": 1})
        self.addCleanup(self.screenshot, m, self._testMethodName)
        flag = self.data_root / flag
        self.wait_agent_ready(m)
        self.wait_memory(m, "failed", 30)
        self.assertEqual(self.memory_bar(m), ["failed"])
        self.screenshot(m, self._testMethodName + "-failed")

        # Try again. The disk's answer, still no, is on its way.
        self.hold_flag_reads(m, flag)
        self.real_click(m, "[data-testid=memory-retry]")
        self.wait(lambda: m.execute_script("return window.skinkLate.held.length"), "the first try to read the switch")
        self.assertEqual(self.memory_line(m)[0], "failed")
        self.assertEqual(self.memory_bar(m), ["failed"])

        # The disk is put right, and Try again once more. This time memory starts, in a new agent.
        (flag / "keep").unlink()
        flag.rmdir()
        held = m.execute_script("window.skinkLate.holding = false; return window.skinkLate.held.length")
        before = self.agents()
        self.assertTrue(before)
        self.real_click(m, "[data-testid=memory-retry]")
        self.wait(lambda: self.agents() and not set(self.agents()) & set(before), "a new agent, with memory", timeout=30)
        self.wait_memory(m, "installed", 30)
        self.assertEqual(flag.read_text(), "1\n")
        started = self.agents()
        self.screenshot(m, self._testMethodName + "-started")

        # Now the first try's answer comes. Then the window is used, so that
        # it has had every chance to show it.
        self.assertEqual(self.let_flag_reads(m), ["unreadable"] * held)
        self.real_type(m, "[data-testid=add-input]", "still here")
        self.wait(lambda: m.execute_script("return document.querySelector('[data-testid=add-input]').value") == "still here", "the window to go on")
        self.assertEqual(self.memory_line(m)[0], "installed", "an old answer replaced a newer one")
        self.assertEqual(self.memory_bar(m), [])
        self.assertEqual(self.agents(), started, "nothing starts again")
        self.screenshot(m, self._testMethodName + "-after")


def load_tests(loader, tests, pattern):
    """Only this file's checks, not the ones UINext has."""
    return unittest.TestSuite(UILateResults(name) for name in loader.getTestCaseNames(UILateResults) if name in UILateResults.__dict__)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(f"usage: {sys.argv[0]} <path to packaged app> [--output DIR] [unittest args...]")
    UILateResults.app_src = Path(sys.argv[1])
    if not executable(UILateResults.app_src).is_file():
        sys.exit("expected a packaged Skink Gecko.app, or the Linux app folder")
    output, rest = take_option(sys.argv[2:], "--output")
    UILateResults.output = Path(output) if output else Path(__file__).resolve().parents[1] / "dist/e2e-results"
    UILateResults.output.mkdir(exist_ok=True, parents=True)
    unittest.main(argv=["test_ui_late_results", *rest], verbosity=2)
