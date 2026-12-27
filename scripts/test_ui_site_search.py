"""Rendered check that Skink can use a site's own search (webpane_open's search).

Same app, helpers and arguments as test_ui_next.py; needs no model. Every site is
made up and served from this computer.

- test_searches: a form marked as a search is used, with the words as they were
  given, whatever the language, the encoding, or whether it's on show.
- test_the_page_on_show_is_searched_as_it_is: it isn't opened a second time.
- test_a_site_that_moved: only the site that was asked about gets the words.
- test_off: as it ships, nothing of this is there.
- test_left_alone: anything else is opened as it is, and gets no words.
- test_nothing_is_typed: the page's own scripts see no typing, click or submit.
- test_a_false_mark: a form that only says it's a search gets the words as an
  address on its own site, and nothing is sent there as a form.
- test_when_it_fails: an error, another site, or an address on this computer:
  the site's page comes back, and the model is told.
"""

import json
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

from test_ui_next import SCRIPTED_AGENT, UINext, executable, take_option

WORDS = "Zürich lamp & 3% off"
BOX = "<input type=search name=q>"


def form(inner=BOX, attrs="action=/search"):
    return f"<form {attrs}>{inner}<button>Go</button></form>"


# name: (page, what the site is asked for, in full)
SEARCHES = {
    "plain": (form(), [["q", WORDS]]),
    "role": (form("<input name=q>", "action=/search role=search"), [["q", WORDS]]),
    "element": ("<search>" + form("<input name=q>") + "</search>", [["q", WORDS]]),
    "hidden": (form(attrs="action=/search style=display:none"), [["q", WORDS]]),
    "twice": (form(attrs="action=/search style=display:none") + form(), [["q", WORDS]]),
    "fields": (form(BOX + "<input type=hidden name=in value='all books'><input type=checkbox name=old value=1><input type=checkbox name=new value=1 checked>"
                    "<select name=kind><option value=a>A<option value=b selected>B</select><button name=go value=yes>Find</button><button name=lucky value=1>Lucky</button>"),
               [["q", WORDS], ["in", "all books"], ["new", "1"], ["kind", "b"], ["go", "yes"]]),
    "german": (form("<input type=search name=suchbegriff>", "action=/suche/"), [["suchbegriff", WORDS]]),
    "encoded": (form(), [["q", WORDS]]),
    "query": (form(attrs="action='/search?old=1#top'"), [["q", WORDS]]),
    "tab": (form(attrs="action=/search target=_blank"), [["q", WORDS]]),
    "late": ("<div id=d></div><script>setTimeout(() => d.innerHTML = `" + form() + "`, 600)</script>", [["q", WORDS]]),
    "first": (form(BOX + "<select name=kind><option disabled>Kind<option value=a>A<option value=b>B</select>"), [["q", WORDS], ["kind", "a"]]),
    "newsletter": (form() + form("<input name=address>", "action=/join"), [["q", WORDS]]),
    "signin": (form() + "<form action=/in method=post><input name=user><input type=password name=p></form>", [["q", WORDS]]),
}
ALONE = {
    "none": "",
    "unmarked": form("<input name=address placeholder='Your address'>", "action=/join"),
    "post": form(attrs="action=/search method=post"),
    "elsewhere": form(attrs="action=http://other.example.org/search"),
    "script": form(attrs="action='javascript:void(0)'"),
    "two": form() + form("<input type=search name=place>", "action=/stores"),
    # The same address and box, for different things.
    "collections": form(BOX + "<input type=hidden name=in value=books>") + form(BOX + "<input type=hidden name=in value=journals>"),
    # A choice that isn't the page's own preset can be the person's.
    "chosen": form(BOX + "<select name=size><option value=s selected>S<option value=m>M</select>") + "<script>document.querySelector('select').value = 'm'</script>",
    "ticked": form(BOX + "<input type=checkbox name=mine value=1>") + "<script>document.querySelector('[type=checkbox]').checked = true</script>",
    "unticked": form(BOX + "<input type=checkbox name=all value=1 checked>") + "<script>document.querySelector('[type=checkbox]').checked = false</script>",
    "dated": form(BOX + "<input type=date name=born>") + "<script>document.querySelector('[type=date]').value = '1980-02-03'</script>",
    "country": form(BOX + "<select name=c autocomplete=country><option value=ch selected>CH<option value=de>DE</select>"),
    "password": form(BOX + "<input type=password name=p>"),
    "message": form(BOX + "<textarea name=message></textarea>"),
    "email": form(BOX + "<input type=email name=mail>"),
    "card": form("<input type=search name=q autocomplete=cc-number>"),
    "off": form("<input type=search name=q disabled>"),
    "noform": "<input type=search placeholder=Search>",
    "moved": form(BOX + "<button formaction=/other>Other</button>").replace("<button>Go</button>", ""),
    "long": form(BOX + f"<input type=hidden name=x value={'x' * 3000}>"),
}
WATCHED = """<script>for (const type of ["input", "beforeinput", "change", "keydown", "click", "focus", "submit", "formdata"])
  addEventListener(type, () => fetch("/saw/" + type), true);</script>""" + form()
FALSE = {
    "join": form("<input type=search name=address>", "action=/join"),
    "say": form("<input type=search name=message>", "action=/post-a-message"),
}
FAILS = {"broken": form(attrs="action=/broken"), "gone": form(attrs="action=/gone"),
         "sent-away": form(attrs="action=/away"), "sent-home": form(attrs="action=/home")}
# A front page that sends its visitors on: where to.
MOVES = {"oldshop": "http://newshop.example.org/", "bare": "http://www.example.com/"}
PAGES = {"newshop": form(), "www": form(), **{name: page for name, (page, _) in SEARCHES.items()}, **ALONE, "watched": WATCHED, **FALSE, **FAILS}


class UISiteSearch(UINext):
    def open_sites(self, on=True):
        self.asked = asked = []
        self.fronts = fronts = []

        class Sites(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                url = urlsplit(self.path)
                name = (url.hostname or "local").split(".")[0]
                code = "iso-8859-1" if name == "encoded" else "utf-8"
                front = url.path == "/" and not url.query
                if front:
                    fronts.append(name)
                if not front and url.path != "/favicon.ico":
                    asked.append([self.command, name, url.path, [list(p) for p in parse_qsl(url.query, keep_blank_values=True, encoding=code)]])
                if front and name in MOVES:
                    self.send_response(302)
                    self.send_header("Location", MOVES[name])
                    self.end_headers()
                    return
                if url.path in ("/away", "/home"):
                    self.send_response(302)
                    self.send_header("Location", "http://other.example.org/search" if url.path == "/away" else f"http://127.0.0.1:{self.server.server_port}/secret")
                    self.end_headers()
                    return
                body = f"<!doctype html><title>{'front' if front else 'answer'}</title><h1>{name}</h1>{PAGES.get(name, '') if front else 'Two results'}".encode(code)
                self.send_response({"/broken": 500, "/gone": 404}.get(url.path, 200))
                self.send_header("Content-Type", f"text/html; charset={code}")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_POST(self):
                self.rfile.read(int(self.headers.get("Content-Length", 0)))
                self.do_GET()

        server = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Sites))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT, extra_prefs={
            "network.proxy.type": 1, "network.proxy.http": "127.0.0.1", "network.proxy.http_port": server.server_port,
            "dom.security.https_first": False, **({} if on is None else {"skink.ui.siteSearch": on})})
        self.addCleanup(self.screenshot, m, self._testMethodName)
        (self.data_root / "go").touch()
        self.wait_agent_ready(m)
        return m

    def ask(self, m, *calls):
        used = self.data_root / "used"
        used.unlink(missing_ok=True)
        self.asked.clear()
        self.run_item(m, "use " + json.dumps(calls))
        self.wait(lambda: used.exists() and used.read_text().count("\n") == len(calls), "the calls", timeout=60)
        return [json.loads(line) for line in used.read_text().splitlines()]

    @staticmethod
    def look(name, words=WORDS):
        return ["webpane_open", {"url": f"http://{name}.example.com/", "search": words}]

    def showing(self, m):
        return m.execute_script("return window.skinkPaneHost.selected()?.currentURI.spec ?? null")

    def test_searches(self):
        m = self.open_sites()
        for name, (_, sent) in SEARCHES.items():
            with self.subTest(name):
                opened, read = self.ask(m, self.look(name), ["webpane_read", {}])
                path = "/suche/" if name == "german" else "/search"
                self.assertEqual(self.asked, [["GET", name, path, sent]], opened)
                self.assertFalse(opened["failed"], opened)
                told = json.loads(opened["text"])
                self.assertTrue(told["url"].startswith(f"http://{name}.example.com{path}?"), told)
                self.assertIn("the site's own search led", told["note"])
                self.assertIn("Two results", read["text"])

    def test_left_alone(self):
        m = self.open_sites()
        for name in ALONE:
            with self.subTest(name):
                opened, read = self.ask(m, self.look(name), ["webpane_read", {}])
                self.assertEqual(self.asked, [], "nothing but the page itself is asked for")
                self.assertFalse(opened["failed"], opened)
                told = json.loads(opened["text"])
                self.assertEqual(told["url"], f"http://{name}.example.com/")
                self.assertIn("Not searched", told["note"])
                self.assertIn(f"URL: http://{name}.example.com/", read["text"])
        # Words to look for, never a passage.
        self.assertIn("Not searched", self.ask(m, self.look("plain", "lamp " * 41))[0]["text"])
        self.assertEqual(self.asked, [])
        # Nothing to look for is an ordinary visit.
        for words in ("", "  ", 4, None):
            opened = self.ask(m, self.look("plain", words))[0]
            self.assertEqual([self.asked, list(json.loads(opened["text"]))], [[], ["url", "title"]], opened)

    def test_the_page_on_show_is_searched_as_it_is(self):
        """Opening it again lost its place, and with no search to use the model
        gave up. Now it's told to follow the links, on the page it has."""
        m = self.open_sites()
        for name in ("noform", "plain"):
            with self.subTest(name):
                self.fronts.clear()
                # In one task: another would have a page of its own.
                opened = self.ask(m, ["webpane_open", {"url": f"http://{name}.example.com/"}], self.look(name))[1]
                self.assertEqual(self.fronts, [name], "the front page was opened again")
                told = json.loads(opened["text"])
                if name == "noform":
                    self.assertEqual(told["url"], "http://noform.example.com/")
                    self.assertIn("links", told["note"])
                else:
                    self.assertEqual(self.asked, [["GET", name, "/search", SEARCHES[name][1]]])
        # Without search it's a visit like any other.
        self.fronts.clear()
        self.ask(m, *[["webpane_open", {"url": "http://noform.example.com/"}]] * 2)
        self.assertEqual(self.fronts, ["noform"] * 2)

    def test_a_site_that_moved(self):
        """The person may have been asked about one site: only that one gets the
        words. A visit without words goes where the site sends it, as ever."""
        m = self.open_sites()
        opened = self.ask(m, self.look("oldshop"))[0]
        self.assertEqual(self.asked, [], opened)
        self.assertFalse(opened["failed"], opened)
        told = json.loads(opened["text"])
        self.assertEqual(told["url"], "http://newshop.example.org/")
        self.assertIn("Not searched", told["note"])
        # Another name of the same site is still that site.
        opened = self.ask(m, self.look("bare"))[0]
        self.assertEqual(self.asked, [["GET", "www", "/search", [["q", WORDS]]]], opened)
        # And where a search may not lead, an ordinary visit still can.
        opened = self.ask(m, ["webpane_open", {"url": "http://sent-away.example.com/away"}])[0]
        self.assertFalse(opened["failed"], opened)
        self.assertEqual(json.loads(opened["text"])["url"], "http://other.example.org/search")

    def test_off(self):
        """As it ships: no words are offered to the model, or used if it gives some."""
        m = self.open_sites(on=None)
        opened = self.ask(m, self.look("plain"))[0]
        self.assertEqual([self.asked, list(json.loads(opened["text"]))], [[], ["url", "title"]], opened)
        offered = """
            const {baseTools} = ChromeUtils.importESModule("resource:///actors/SkinkUIHost.sys.mjs");
            const {description, inputSchema} = baseTools().find(tool => tool.name === "webpane_open");
            return [Object.keys(inputSchema.properties), description.includes("search")];"""
        self.assertEqual(m.execute_script(offered), [["url"], False])
        m.execute_script("Services.prefs.setBoolPref('skink.ui.siteSearch', true)")
        self.assertEqual(m.execute_script(offered), [["url", "search"], True])

    def test_nothing_is_typed(self):
        m = self.open_sites()
        opened = self.ask(m, self.look("watched"))[0]
        self.assertEqual(self.asked, [["GET", "watched", "/search", [["q", WORDS]]]], opened)
        # The page does see a person's click, so it would have told of Skink's.
        self.ask(m, ["webpane_open", {"url": "http://watched.example.com/"}])
        m.execute_script("""
            const {x, y, width, height} = window.skinkPaneHost.selected().getBoundingClientRect();
            for (const type of ["mousedown", "mouseup"])
              window.synthesizeMouseEvent(type, x + width / 2, y + height / 2, {button: 0, clickCount: 1}, {});
        """)
        self.wait(lambda: ["GET", "watched", "/saw/click", []] in self.asked, "the page to see the click")

    def test_a_false_mark(self):
        m = self.open_sites()
        for name, path, key in (("join", "/join", "address"), ("say", "/post-a-message", "message")):
            with self.subTest(name):
                opened = self.ask(m, self.look(name))[0]
                self.assertEqual(self.asked, [["GET", name, path, [[key, WORDS]]]], opened)
                self.assertIn("Check that it shows results", opened["text"])

    def test_when_it_fails(self):
        m = self.open_sites()
        for name in FAILS:
            with self.subTest(name):
                opened, again = self.ask(m, self.look(name), ["webpane_open", {"url": f"http://{name}.example.com/"}])
                self.assertEqual([opened["failed"], again["failed"]], [True, False], [opened, again])
                self.assertIn("without search", opened["text"])
                self.assertNotIn("other", opened["text"])
                self.assertEqual({site for _, site, _, _ in self.asked}, {name}, "nowhere else is even asked")
                self.assertEqual(self.showing(m), f"http://{name}.example.com/")


def load_tests(loader, tests, pattern):
    """Only this file's own checks, not the ones UINext brings along."""
    return unittest.TestSuite(UISiteSearch(name) for name in loader.getTestCaseNames(UISiteSearch) if name in UISiteSearch.__dict__)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(f"usage: {sys.argv[0]} <path to packaged app> [--output DIR] [unittest args...]")
    UISiteSearch.app_src = Path(sys.argv[1])
    if not executable(UISiteSearch.app_src).is_file():
        sys.exit("expected a packaged Skink Gecko.app, or the Linux app folder")
    output, rest = take_option(sys.argv[2:], "--output")
    UISiteSearch.output = Path(output) if output else Path(__file__).resolve().parents[1] / "dist/e2e-results"
    UISiteSearch.output.mkdir(exist_ok=True, parents=True)
    unittest.main(argv=["test_ui_site_search", *rest], verbosity=2)
