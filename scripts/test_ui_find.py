"""Rendered check for find in page in the new UI (skink.ui.next).

Same app, helpers and arguments as test_ui_next.py; needs no model:

- test_find_words_in_the_page: Command-F from the page, the count, the next and
  the last match, no match, Escape. Nothing moves.
- test_find_from_the_box_and_on_a_phone: Command-F while typing to Skink keeps
  what was typed, and the bar fits a phone's width.
- test_find_belongs_to_its_page: another page closes it and is what's searched
  next, and a page that goes somewhere else keeps it. Closing a page leaves the
  keyboard with someone typing to Skink. A slash in the page is quick find.
- test_a_page_with_its_own_find: that page gets Command-F. With no page, the
  key does nothing.
"""

import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from marionette_driver.marionette import Marionette

from test_ui_next import MAC, UINext, executable, take_option

ACCEL = "Meta" if MAC else "Control"
BIRDS = b"""<!doctype html><title>birds</title><style>body{font:16px sans-serif;margin:16px}div{height:1500px}</style>
    <p>One heron at the pond.</p><div></div><p id=second>Another heron, far below.</p><div></div><p>The last heron.</p>"""
FISH = b"<!doctype html><title>fish</title><p>One trout, and a heron after it.</p>"
OWN = b"""<!doctype html><title>own</title><p>One heron.</p><script>
    addEventListener("keydown", e => { if (e.key === "f" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); document.title = "mine"; } });
    </script>"""


class UIFind(UINext):
    def serve(self) -> str:
        pages = {"/birds": BIRDS, "/fish": FISH, "/own": OWN}

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                body = pages.get(self.path)
                self.send_response(200 if body else 404)
                self.send_header("Content-Type", "text/html")
                self.send_header("Content-Length", str(len(body or b"")))
                self.end_headers()
                self.wfile.write(body or b"")

        server = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Handler))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        return f"http://127.0.0.1:{server.server_port}"

    def start(self, url: str = None) -> Marionette:
        m = self.run_app(ui_next=True, url=url)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=composer-input]')"), "the list")
        if url:
            self.arrived(m, url)
        return m

    def arrived(self, m: Marionette, url: str) -> None:
        """The page on show is this one, and it has loaded."""
        self.wait(lambda: m.execute_script("""
            const b = window.skinkPaneHost.selected();
            return b?.currentURI.spec === arguments[0] && !b.webProgress.isLoadingDocument && !!b.contentTitle;
        """, script_args=[url]), url)

    def tab(self, m: Marionette) -> str:
        return m.execute_script("return String(window.skinkPaneHost.selected().browserId)")

    def in_page(self, m: Marionette, code: str):
        return self.ui_in_pane(m, self.tab(m), code)

    def click_page(self, m: Marionette) -> None:
        m.execute_script("""
            const {x, y} = window.skinkPaneHost.selected().getBoundingClientRect();
            for (const type of ["mousemove", "mousedown", "mouseup"])
              window.synthesizeMouseEvent(type, x + 200, y + 120, {button: 0, clickCount: 1}, {});
        """)
        self.wait(lambda: m.execute_script("return document.activeElement === window.skinkPaneHost.selected()")
                  and self.in_page(m, "return document.hasFocus()"), "the keyboard in the page")

    def press(self, m: Marionette, key: str, *held: str) -> None:
        """A real key, to whatever has the keyboard."""
        m.execute_script("""
            const [key, held] = arguments;
            const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
            if (!tip.beginInputTransactionForTests(window)) throw new Error("no keyboard");
            const codes = {Enter: 13, Escape: 27, Shift: 16, Control: 17, Meta: 224};
            const event = k => new KeyboardEvent("", {key: k, keyCode: codes[k] ?? k.toUpperCase().charCodeAt(0)});
            for (const k of held) tip.keydown(event(k));
            tip.keydown(event(key));
            tip.keyup(event(key));
            for (const k of held.reverse()) tip.keyup(event(k));
        """, script_args=[key, list(held)])

    def type(self, m: Marionette, text: str) -> None:
        for letter in text:
            self.press(m, letter)

    def bar(self, m: Marionette):
        """The find bar as a person sees it, or None while it isn't there."""
        return m.execute_script("""
            const bar = document.querySelector("findbar");
            if (!bar || getComputedStyle(bar).visibility !== "visible") return null;
            const box = el => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; };
            const seen = el => el.getClientRects().length && getComputedStyle(el).visibility === "visible" && el.getBoundingClientRect().width > 0;
            const field = bar.querySelector("input");
            const words = [...bar.querySelectorAll("label, description")].filter(seen);
            return {
              box: box(bar), page: box(document.getElementById("panes")), window: innerWidth,
              typing: document.activeElement === field, value: field.value,
              says: words.map(el => el.value || el.textContent).filter(Boolean).join(" "),
              parts: [field, ...words, ...bar.querySelectorAll("toolbarbutton")].filter(seen).map(box),
              options: [...bar.querySelectorAll("checkbox")].filter(seen).length,
            };
        """)

    def open_bar(self, m: Marionette) -> dict:
        self.press(m, "f", ACCEL)
        self.wait(lambda: (self.bar(m) or {}).get("typing"), "the find bar, ready to type in")
        return self.bar(m)

    def says(self, m: Marionette, words: str) -> None:
        self.wait(lambda: (self.bar(m) or {}).get("says") == words, f"{words!r}, not {self.bar(m)}")

    def closed(self, m: Marionette) -> None:
        self.wait(lambda: self.bar(m) is None, "the find bar to close")

    def fits(self, bar: dict, left: float) -> None:
        """Every part is inside the bar, and the bar is right of `left`."""
        x, y, right, bottom = bar["box"]
        self.assertGreaterEqual(x, left)
        self.assertLessEqual(right, bar["window"])
        field = bar["parts"][0]
        self.assertGreater(field[2] - field[0], 130, "room to read what's typed")
        for part in bar["parts"]:
            self.assertTrue(part[0] >= x and part[1] >= y and part[2] <= right and part[3] <= bottom, (part, bar["box"]))

    def test_find_words_in_the_page(self):
        m = self.start(self.serve() + "/birds")
        place = "return [innerWidth, innerHeight, document.querySelector('p').getBoundingClientRect().top]"
        self.click_page(m)
        before = self.in_page(m, place)
        bar = self.open_bar(m)
        self.assertEqual(self.in_page(m, place), before, "the page moved")
        self.fits(bar, bar["page"][0])
        self.assertEqual(bar["options"], 0)
        self.assertLess(bar["box"][1] - bar["page"][1], 20, "at the top of the page")
        self.assertLess(bar["page"][2] - bar["box"][2], 20, "at its right")

        self.type(m, "heron")
        self.says(m, "1 of 3 matches")
        self.assertEqual(self.in_page(m, "return getSelection().toString()"), "heron")
        self.press(m, "Enter")
        self.says(m, "2 of 3 matches")
        self.wait(lambda: self.in_page(m, """
            const r = document.getElementById("second").getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight;"""),
            "the second match in view")
        self.screenshot(m, "find")
        self.press(m, "g", ACCEL)
        self.says(m, "3 of 3 matches")
        self.press(m, "G", ACCEL, "Shift")
        self.says(m, "2 of 3 matches")
        self.press(m, "Enter", "Shift")
        self.says(m, "1 of 3 matches")
        # Would turn on "highlight all", which has no switch here.
        self.press(m, "Enter", ACCEL)
        self.assertFalse(m.execute_script("return Services.prefs.getBoolPref('findbar.highlightAll')"))
        self.type(m, "zzz")
        self.says(m, "Phrase not found")
        self.fits(self.bar(m), bar["page"][0])
        self.press(m, "Escape")
        self.closed(m)
        self.wait(lambda: self.in_page(m, "return document.hasFocus()"), "the keyboard back in the page")

    def test_find_from_the_box_and_on_a_phone(self):
        m = self.start(self.serve() + "/birds")
        self.real_type(m, "[data-testid=composer-input]", "half a thought")
        self.open_bar(m)
        self.type(m, "heron")
        self.says(m, "1 of 3 matches")
        self.assertEqual(m.execute_script("return document.querySelector('[data-testid=composer-input]').value"), "half a thought")
        m.execute_script("window.resizeTo(390, 800)")
        self.wait(lambda: self.bar(m)["window"] <= 390, "a phone's width")
        self.fits(self.bar(m), 0)
        self.type(m, "zzz")
        self.says(m, "Phrase not found")
        self.fits(self.bar(m), 0)

    def test_find_belongs_to_its_page(self):
        site = self.serve()
        m = self.start(site + "/birds")
        self.click_page(m)
        self.open_bar(m)
        self.type(m, "heron")
        self.says(m, "1 of 3 matches")

        m.execute_script("window.skinkPaneHost.open(arguments[0], {window: true})", script_args=[site + "/fish"])
        self.arrived(m, site + "/fish")
        self.closed(m)
        self.wait(lambda: self.in_page(m, "return document.hasFocus()"), "the keyboard in the new page, not the one left")
        self.assertEqual(self.open_bar(m)["says"], "", "the count was the other page's")
        self.type(m, "heron")
        self.says(m, "1 of 1 match")
        self.assertEqual(self.in_page(m, "return getSelection().toString()"), "heron")

        # It goes to another site, in another process.
        elsewhere = site.replace("127.0.0.1", "localhost") + "/birds"
        m.execute_script("""window.skinkPaneHost.selected().fixupAndLoadURIString(arguments[0],
            {triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({})})""", script_args=[elsewhere])
        self.arrived(m, elsewhere)
        self.says(m, "")
        self.assertEqual([self.bar(m)["typing"], self.bar(m)["value"]], [True, "heron"])
        self.press(m, "Enter")
        self.says(m, "1 of 3 matches")

        # Closing the page takes the bar with it, and the first page is searched again.
        m.execute_script("window.skinkPaneHost.close(arguments[0])", script_args=[self.tab(m)])
        self.arrived(m, site + "/birds")
        self.closed(m)
        self.wait(lambda: self.in_page(m, "return document.hasFocus()"), "the keyboard in the first page")
        self.open_bar(m)
        self.type(m, "last heron")
        self.says(m, "1 of 1 match")

        # A page that closes, its bar open, doesn't take the keyboard from the person's own typing.
        m.execute_script("window.skinkPaneHost.open(arguments[0], {window: true})", script_args=[site + "/fish"])
        self.arrived(m, site + "/fish")
        self.open_bar(m)
        self.real_type(m, "[data-testid=composer-input]", "half")
        self.assertIsNotNone(self.bar(m), "the bar stays while the person types to Skink")
        m.execute_script("window.skinkPaneHost.close(arguments[0])", script_args=[self.tab(m)])
        self.arrived(m, site + "/birds")
        self.assertEqual(m.execute_script("return document.activeElement?.dataset.testid"), "composer-input")
        self.closed(m)

        # Firefox's quick find: a slash in the page.
        self.click_page(m)
        self.press(m, "/")
        self.wait(lambda: (self.bar(m) or {}).get("typing"), "quick find")
        self.type(m, "last")
        self.wait(lambda: self.in_page(m, "return getSelection().toString()").lower() == "last", "the word found")
        self.press(m, "Escape")
        self.closed(m)

        m.execute_script("window.skinkPaneHost.close(arguments[0])", script_args=[self.tab(m)])
        self.closed(m)

    def test_a_page_with_its_own_find(self):
        site = self.serve()
        m = self.start()
        self.press(m, "f", ACCEL)
        self.assertIsNone(self.bar(m), "nothing to find in")
        m.execute_script("window.skinkPaneHost.open(arguments[0], {window: true})", script_args=[site + "/own"])
        self.arrived(m, site + "/own")
        self.click_page(m)
        self.press(m, "f", ACCEL)
        self.wait(lambda: self.in_page(m, "return document.title") == "mine", "the page's own find")
        self.assertIsNone(self.bar(m))
        # Asked for by its other key, find still works there.
        self.press(m, "g", ACCEL)
        self.wait(lambda: (self.bar(m) or {}).get("typing"), "the find bar")


def load_tests(loader, tests, pattern):
    """Only this file's checks, not the ones UINext has."""
    return unittest.TestSuite(UIFind(name) for name in loader.getTestCaseNames(UIFind) if name in UIFind.__dict__)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(f"usage: {sys.argv[0]} <path to packaged app> [--output DIR] [unittest args...]")
    UIFind.app_src = Path(sys.argv[1])
    if not executable(UIFind.app_src).is_file():
        sys.exit("expected a packaged Skink Gecko.app, or the Linux app folder")
    output, rest = take_option(sys.argv[2:], "--output")
    UIFind.output = Path(output) if output else Path(__file__).resolve().parents[1] / "dist/e2e-results"
    UIFind.output.mkdir(exist_ok=True, parents=True)
    unittest.main(argv=["test_ui_find", *rest], verbosity=2)
