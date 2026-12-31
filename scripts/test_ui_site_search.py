"""Rendered check that Skink can use a site's own search (webpane_open's search).

Same app, helpers and arguments as test_ui_next.py; needs no model. Every site is
made up and served from this computer.

- test_searches: a form marked as a search is used, with the words as they were
  given, whatever the language, the encoding, or whether it's on show.
- test_the_page_on_show_is_searched_as_it_is: it isn't opened a second time.
- test_a_site_that_moved: only the site that was asked about gets the words.
- test_the_rule_ends_with_the_search: after it, pages go where they like again.
- test_a_link_in_results_still_loading: the person goes on from them undisturbed.
- test_off: switched off, nothing of this is there.
- test_as_it_ships: with no setting changed, it's on, and suggesting a site is off.
- test_as_it_ships_with_the_real_agent: the packaged agent and the real local model
  search a site the person names, without a question. Needs --model.
- test_left_alone: anything else is opened as it is, and gets no words.
- test_nothing_is_typed: the page's own scripts see no typing, click or submit.
- test_a_false_mark: a form that only says it's a search gets the words as an
  address on its own site, and nothing is sent there as a form.
- test_when_it_fails: an error, another site, or an address on this computer:
  the site's page comes back, and the model is told.
- test_a_bot_check_in_the_results: the agent is told what page is on show, so it
  can leave the check to the person.
- test_switched_during_a_task: the model is offered search only while it's on.
- test_switched_with_several_tasks: so is every open task's.
- test_two_tasks_search_at_once: using one task's results leaves the other's
  search alone.
- test_stopped_before_it_opens: Stop never opens the page again.
- test_taken_before_the_search: the model is told that the page is the person's.
- test_a_remembered_site: "What should I make next?" leads to a site the person
  told Skink of in another chat, and to a search there for what someone wants.
  The real local model and memory service: needs --model, SKINK_MEMORY_ARCHIVE_NEXT
  and an app with an agent that does this. Skipped without them.
"""

import json
import os
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

from test_ui_next import MAC, SCRIPTED_AGENT, UINext, executable, take_option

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
    "asleep": form(BOX + "<input disabled autocomplete=email>"),
    "asleep-email": form(BOX + "<input type=email disabled>"),
    "password": form(BOX + "<input type=password name=p>"),
    "message": form(BOX + "<textarea name=message></textarea>"),
    "email": form(BOX + "<input type=email name=mail>"),
    "card": form("<input type=search name=q autocomplete=cc-number>"),
    "off": form("<input type=search name=q disabled>"),
    # Marked as a search, and it signs people in or takes their address.
    "login": "<search>" + form("<label>Username<input name=username></label>", "action=/login").replace("Go<", "Sign in<") + "</search>",
    "letter": "<search>" + form("<label>Your email<input name=to></label>", "action=/join") + "</search>",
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
# The page signs in to one part of its site. Asked for a password in another, the
# browser answers with the same one, and nobody sees a question.
SIGNED_IN = """<div id=d></div><script>const ask = new XMLHttpRequest(); ask.open("GET", "/members/", true, "ada", "pass");
  ask.onload = () => { d.innerHTML = `""" + form(attrs="action=/guarded") + """`; }; ask.send()</script>"""
FAILS = {"broken": form(attrs="action=/broken"), "gone": form(attrs="action=/gone"),
         "checked": form(attrs="action=/checked"), "guarded": SIGNED_IN, "sent-away": form(attrs="action=/away"), "sent-home": form(attrs="action=/home")}
# Results that go to another site by themselves, to a page that fails there.
MOVES_ON = "<script>location.replace('http://other.example.org/broken')</script>"
GOES_BACK = "<script>addEventListener('load', () => setTimeout(() => history.go(-2), 100))</script>"
# A front page that sends its visitors on: where to.
MOVES = {"oldshop": "http://newshop.example.org/", "bare": "http://www.example.com/"}
# The front page goes elsewhere by itself, but only once the test says so.
LEAVES = form(attrs="action=/away") + """<script>setInterval(async () => {
  if (await (await fetch("/leave")).text() === "yes") location.href = "http://other.example.org/"; }, 200)</script>"""
PAGES = {"leaves": LEAVES, "drifts": form(attrs="action=/drifts"), "slow": form(attrs="action=/slow"), "returns": form(attrs="action=/returns"), "halfway": form(attrs="action=/halfway"), "astray": form(attrs="action=/halfway"), "newshop": form(), "www": form(), **{name: page for name, (page, _) in SEARCHES.items()}, **ALONE, "watched": WATCHED, **FALSE, **FAILS}


class UISiteSearch(UINext):
    def open_sites(self, on=True, *, model=False, **prefs):
        self.asked = asked = []
        self.fronts = fronts = []
        self.held = held = threading.Event()
        self.addCleanup(held.set)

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
                if url.path == "/leave":
                    asked.pop()
                    body = b"yes" if fronts.count("go") else b"no"
                    self.send_response(200)
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                if url.path == "/slow":
                    held.wait(40)
                if url.path == "/members/":
                    asked.pop()
                if url.path in ("/guarded", "/members/") and not self.headers.get("Authorization"):
                    self.send_response(401)
                    self.send_header("WWW-Authenticate", 'Basic realm="kept"')
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                if url.path in ("/away", "/home", "/guarded"):
                    self.send_response(302)
                    self.send_header("Location", "http://other.example.org/search" if url.path != "/home" else f"http://127.0.0.1:{self.server.server_port}/secret")
                    self.end_headers()
                    return
                body = f"<!doctype html><title>{'front' if front else 'Just a moment...' if url.path == '/checked' else 'answer'}</title><h1>{name}</h1>{PAGES.get(name, '') if front else 'Two results'}{MOVES_ON if url.path == '/drifts' else GOES_BACK if url.path == '/returns' else ''}".encode(code)
                self.send_response({"/broken": 500, "/gone": 404, "/checked": 403}.get(url.path, 200))
                self.send_header("Content-Type", f"text/html; charset={code}")
                self.send_header("Content-Length", str(len(body) + (9999 if url.path == "/halfway" else 0)))
                self.end_headers()
                if url.path == "/halfway":
                    # On show, and never done loading. All of it is a link.
                    self.wfile.write(b"<!doctype html><title>half</title><a href='" + (b"/gone" if name == "astray" else b"http://other.example.org/") + b"' style='position:fixed;inset:0'>Elsewhere</a><script>new PerformanceObserver(() => fetch('/saw/drawn')).observe({type: 'paint', buffered: true})</script>" + b" " * 4096)
                    self.wfile.flush()
                    held.wait(40)
                    return
                self.wfile.write(body)

            def do_POST(self):
                self.rfile.read(int(self.headers.get("Content-Length", 0)))
                self.do_GET()

        server = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Sites))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        app = {"model": True} if model else {"agent": SCRIPTED_AGENT}
        m = self.run_app(ui_next=True, **app, extra_prefs={
            "network.proxy.type": 1, "network.proxy.http": "127.0.0.1", "network.proxy.http_port": server.server_port,
            "dom.security.https_first": False, **({} if on is None else {"skink.ui.siteSearch": on}), **prefs})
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

    def test_the_rule_ends_with_the_search(self):
        """Only while the search opens is the page kept on the site. How that
        ends doesn't matter: a page can go where it likes again."""
        m = self.open_sites()
        ruled = lambda: m.execute_script("""
            const {SkinkAgent} = ChromeUtils.importESModule("resource:///actors/SkinkAgent.sys.mjs");
            return SkinkAgent.localAddresses.kept.has(window.skinkPaneHost.selected());""")
        with self.subTest("a stopped redirect"):
            opened = self.ask(m, self.look("leaves"))[0]
            self.assertTrue(opened["failed"], opened)
            self.assertEqual([site for _, site, _, _ in self.asked], ["leaves"])
            self.fronts.append("go")
            self.wait(lambda: self.showing(m) == "http://other.example.org/", "the page to go elsewhere by itself")
        with self.subTest("results that move on"):
            opened = self.ask(m, self.look("drifts"))[0]
            self.assertEqual({site for _, site, _, _ in self.asked}, {"drifts"}, opened)
            self.assertTrue(self.showing(m).startswith("http://drifts.example.com/"), self.showing(m))
        with self.subTest("the person presses on the page"):
            (self.data_root / "used").unlink(missing_ok=True)
            self.asked.clear()
            self.run_item(m, "use " + json.dumps([self.look("slow")]))
            self.wait(lambda: any(path == "/slow" for _, _, path, _ in self.asked), "the search to be asked for")
            self.assertTrue(ruled())
            m.execute_script("""
                const {x, y, width, height} = window.skinkPaneHost.selected().getBoundingClientRect();
                for (const type of ["mousedown", "mouseup"])
                  window.synthesizeMouseEvent(type, x + width / 2, y + height / 2, {button: 0, clickCount: 1}, {});""")
            self.wait(lambda: not ruled(), "the rule to end", timeout=3)
            self.wait((self.data_root / "used").exists, "the call to end")
        with self.subTest("results that go back to another site, which asks for nothing"):
            opened = self.ask(m, ["webpane_open", {"url": "http://other.example.org/"}], self.look("returns"))[1]
            self.assertTrue(opened["failed"], opened)
            self.assertNotIn("the user is using", opened["text"])
            self.assertNotEqual(self.showing(m), "http://other.example.org/")
        with self.subTest("Stop"):
            (self.data_root / "used").unlink(missing_ok=True)
            self.asked.clear()
            self.run_item(m, "use " + json.dumps([self.look("slow")]))
            self.wait(lambda: any(path == "/slow" for _, _, path, _ in self.asked), "the search to be asked for")
            self.assertTrue(ruled())
            (self.data_root / "stop").touch()
            self.wait((self.data_root / "used").exists, "the call to end")
            self.wait(lambda: not ruled(), "the rule to end", timeout=3)
            (self.data_root / "stop").unlink()
        with self.subTest("it never finishes loading"):
            self.ask(m, self.look("slow"))
            self.assertFalse(ruled())
        with self.subTest("an error, a newer search, and what the person does"):
            self.assertEqual(m.execute_async_script("""
                const done = arguments[0];
                (async () => {
                  const {SkinkAgent} = ChromeUtils.importESModule("resource:///actors/SkinkAgent.sys.mjs");
                  const rules = SkinkAgent.localAddresses, browser = window.skinkPaneHost.selected();
                  const site = Services.io.newURI("http://plain.example.com/"), has = () => rules.kept.has(browser), got = {};
                  await rules.keepTo(browser, site, async () => { throw new Error("no"); }).catch(e => { got.thrown = e.message; });
                  got.afterError = has();
                  const older = Promise.withResolvers(), newer = Promise.withResolvers();
                  const first = rules.keepTo(browser, site, () => older.promise), second = rules.keepTo(browser, site, () => newer.promise);
                  older.resolve(); await first; got.olderEnds = has();
                  newer.resolve(); await second; got.newerEnds = has();
                  for (const [name, act] of Object.entries({scroll: () => SkinkAgent.userInput(browser, "wheel"), address: () => SkinkAgent.userInput(browser, "address"),
                       opens: () => rules.release(browser)})) {
                    const open = Promise.withResolvers(), run = rules.keepTo(browser, site, () => open.promise);
                    act(); got[name] = has(); open.resolve(); await run;
                  }
                  return got;
                })().then(done, e => done(String(e)));"""),
                dict(thrown="no", afterError=False, olderEnds=True, newerEnds=False, scroll=True, address=False, opens=False))

    def test_a_link_in_results_still_loading(self):
        """Following it is the person's doing: they aren't taken back, and the
        model is told the page is theirs."""
        m = self.open_sites()
        (self.data_root / "used").unlink(missing_ok=True)
        self.asked.clear()
        self.run_item(m, "use " + json.dumps([self.look("halfway")]))
        self.wait(lambda: m.execute_script("return window.skinkPaneHost.selected()?.contentTitle") == "half", "the results to show")
        # Until it's drawn, a picture of the page before is in its place, and
        # a press on that reaches no page.
        self.wait(lambda: ["GET", "halfway", "/saw/drawn", []] in self.asked and m.execute_script(
            "return !window.skinkPaneHost.selected().skinkCovered"), "the results to be on show")
        m.execute_script("""
            const {x, y, width, height} = window.skinkPaneHost.selected().getBoundingClientRect();
            for (const type of ["mousedown", "mouseup"])
              window.synthesizeMouseEvent(type, x + width / 2, y + height / 2, {button: 0, clickCount: 1}, {});""")
        self.wait(lambda: self.showing(m) == "http://other.example.org/", "the page they chose", timeout=5)
        seen = []
        self.wait(lambda: seen.append(self.showing(m)) or (self.data_root / "used").exists() or seen[-1] != "http://other.example.org/", "the call to end", timeout=30)
        self.assertEqual(set(seen), {"http://other.example.org/"}, "they were taken back")
        told = json.loads((self.data_root / "used").read_text())
        time.sleep(1)
        self.assertEqual(self.showing(m), "http://other.example.org/", "they were taken back")
        self.assertIn("the user is using the page themselves", told["text"])

    def test_a_link_to_a_missing_page(self):
        """Where the person went is theirs even if the site has no such page."""
        m = self.open_sites()
        (self.data_root / "used").unlink(missing_ok=True)
        self.asked.clear()
        self.run_item(m, "use " + json.dumps([self.look("astray")]))
        self.wait(lambda: m.execute_script("return window.skinkPaneHost.selected()?.contentTitle") == "half", "the results to show")
        self.wait(lambda: ["GET", "astray", "/saw/drawn", []] in self.asked and m.execute_script(
            "return !window.skinkPaneHost.selected().skinkCovered"), "the results to be on show")
        m.execute_script("""
            const {x, y, width, height} = window.skinkPaneHost.selected().getBoundingClientRect();
            for (const type of ["mousedown", "mouseup"])
              window.synthesizeMouseEvent(type, x + width / 2, y + height / 2, {button: 0, clickCount: 1}, {});""")
        self.wait(lambda: self.showing(m) == "http://astray.example.com/gone", "the page they chose", timeout=5)
        self.wait(lambda: (self.data_root / "used").exists(), "the call to end", timeout=30)
        time.sleep(1)
        self.assertEqual(self.showing(m), "http://astray.example.com/gone", "they were taken back")
        self.assertIn("the user is using the page themselves", json.loads((self.data_root / "used").read_text())["text"])

    def test_off(self):
        """No words are offered to the model, or used if it gives some."""
        m = self.open_sites(on=False)
        opened = self.ask(m, self.look("plain"))[0]
        self.assertEqual([self.asked, list(json.loads(opened["text"]))], [[], ["url", "title"]], opened)
        offered = """
            const {baseTools} = ChromeUtils.importESModule("resource:///actors/SkinkUIHost.sys.mjs");
            const {description, inputSchema} = baseTools().find(tool => tool.name === "webpane_open");
            return [Object.keys(inputSchema.properties), description.includes("search")];"""
        self.assertEqual(m.execute_script(offered), [["url"], False])
        m.execute_script("Services.prefs.setBoolPref('skink.ui.siteSearch', true)")
        self.assertEqual(m.execute_script(offered), [["url", "search"], True])

    def test_as_it_ships(self):
        m = self.open_sites(on=None)
        self.assertEqual(m.execute_script("""
            const {baseTools} = ChromeUtils.importESModule("resource:///actors/SkinkUIHost.sys.mjs");
            return ["search" in baseTools().find(tool => tool.name === "webpane_open").inputSchema.properties,
              Services.prefs.prefHasUserValue("skink.ui.siteSearch"), Services.prefs.getBoolPref("skink.ui.siteSuggestions", false)];"""),
            [True, False, False])
        opened = self.ask(m, self.look("plain"))[0]
        self.assertEqual(self.asked, [["GET", "plain", "/search", [["q", WORDS]]]], opened)

    def test_as_it_ships_with_the_real_agent(self):
        if not self.model:
            self.skipTest("needs --model")
        m = self.open_sites(on=None, model=True)
        self.run_item(m, "Search http://plain.example.com for a yellow lamp.")
        status = lambda: m.execute_script("return document.querySelector('[data-testid=task-status]')?.dataset.status")
        asks = lambda: m.execute_script("return !!document.querySelector('[data-testid=permission-allow]')")
        self.wait(lambda: self.asked or asks(), "the site's own search", timeout=240)
        self.assertFalse(asks(), "a named site is searched without a question")
        method, site, path, sent = self.asked[0]
        self.assertEqual([method, site, path, sent[0][0]], ["GET", "plain", "/search", "q"], self.asked)
        self.assertIn("yellow lamp", sent[0][1].lower())
        self.wait(lambda: status() == "idle", "the answer", timeout=240)
        self.assertIn("/search?q=", self.showing(m))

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
                if name == "guarded":
                    self.assertEqual([path for _, _, path, _ in self.asked], ["/guarded"] * 2, "asked to sign in, and it did")
                self.assertEqual(self.showing(m), f"http://{name}.example.com/")

    def test_a_bot_check_in_the_results(self):
        m = self.open_sites()
        opened = self.ask(m, self.look("checked"))[0]
        self.assertTrue(opened["failed"], opened)
        self.assertTrue(self.showing(m).startswith("http://checked.example.com/checked?"), self.showing(m))
        self.assertTrue(opened["text"].startswith("{"), opened)
        told = json.loads(opened["text"])
        self.assertEqual([told["url"], told["title"], told["status"]], [self.showing(m), "Just a moment...", 403])
        self.assertIn("without search", told["note"])

    def test_switched_during_a_task(self):
        self.switch_it(self.open_sites(**{"skink.tasks.several": False}), 1)

    def test_switched_with_several_tasks(self):
        self.switch_it(self.open_sites(**{"skink.tasks.several": True}), 2)

    def switch_it(self, m, tasks):
        m.execute_script("""
            const {SkinkPagesServer} = ChromeUtils.importESModule("resource:///actors/SkinkPagesServer.sys.mjs");
            const bind = SkinkPagesServer.bindRegistry;
            window.offered = []; // for each task, what it was offered last
            SkinkPagesServer.bindRegistry = function (...args) {
              const made = bind.apply(this, args), {update} = made, task = window.offered.push(null) - 1;
              made.update = tools => {
                window.offered[task] = ("search" in tools.find(tool => tool.name === "webpane_open").inputSchema.properties);
                return update(tools);
              };
              return made;
            };""")
        for _ in range(tasks):
            self.ask(m, ["webpane_open", {"url": "http://plain.example.com/"}])
        offered = lambda: m.execute_script("return window.offered")
        self.assertEqual(offered(), [True] * tasks)
        for on in (False, True):
            m.execute_script("Services.prefs.setBoolPref('skink.ui.siteSearch', arguments[0])", script_args=[on])
            self.wait(lambda: offered() == [on] * tasks, f"search to be offered: {on}", timeout=5)

    def test_two_tasks_search_at_once(self):
        """The person goes on from one task's results while the other's are still
        on their way. Those arrive, and are still kept to their own site."""
        m = self.open_sites(**{"skink.tasks.several": True})
        m.execute_script("""
            const {SkinkPagesServer} = ChromeUtils.importESModule("resource:///actors/SkinkPagesServer.sys.mjs");
            const bind = SkinkPagesServer.bindRegistry;
            window.testBindings = [];
            SkinkPagesServer.bindRegistry = function (...args) {
              const bound = bind.apply(this, args);
              window.testBindings.push([bound.url, bound.token]);
              return bound;
            };""")
        for _ in range(2):
            self.ask(m, ["webpane_open", {"url": "http://plain.example.com/"}])
        self.asked.clear()
        tasks = m.execute_script("return window.testBindings")
        self.assertEqual(len(tasks), 2)
        client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        told = {}

        def search(task, name):
            # Straight to the task's own page server: the stand-in agent does one thing at a time.
            url, token = task
            for method, params in (("tools/list", {}), ("tools/call", dict(name="webpane_open", arguments=self.look(name)[1]))):
                request = urllib.request.Request(url, json.dumps(dict(jsonrpc="2.0", id=method, method=method, params=params)).encode(),
                                                 {"Content-Type": "application/json", "Authorization": "Bearer " + token})
                with client.open(request, timeout=60) as reply:
                    result = json.load(reply)["result"]
            told[name] = (result["isError"], result["content"][0]["text"])

        # The second task is the one on show.
        for task, name, path in zip(tasks, ("slow", "halfway"), ("/slow", "/saw/drawn")):
            threading.Thread(target=search, args=(task, name), daemon=True).start()
            self.wait(lambda: any(row[1:3] == [name, path] for row in self.asked), f"the results of {name}", timeout=30)
        self.wait(lambda: m.execute_script("return !window.skinkPaneHost.selected().skinkCovered"), "the results to be on show")
        self.assertEqual(told, {}, "both searches are under way")
        m.execute_script("""
            const {x, y, width, height} = window.skinkPaneHost.selected().getBoundingClientRect();
            for (const type of ["mousedown", "mouseup"])
              window.synthesizeMouseEvent(type, x + width / 2, y + height / 2, {button: 0, clickCount: 1}, {});""")
        self.wait(lambda: "halfway" in told, "the used page's search to end", timeout=30)
        self.assertIn("the user is using the page themselves", told["halfway"][1])
        self.assertEqual(self.showing(m), "http://other.example.org/", "the page they chose")
        self.assertNotIn("slow", told, "the other search still waits for its site")
        # Only the used page may leave its site.
        rules = m.execute_script("""
            const {SkinkAgent} = ChromeUtils.importESModule("resource:///actors/SkinkAgent.sys.mjs");
            return [...document.querySelectorAll("browser")].filter(b => SkinkAgent.localAddresses.kept.has(b)).map(b => b === window.skinkPaneHost.selected());""")
        self.assertEqual(rules, [False])
        self.held.set()
        self.wait(lambda: "slow" in told, "the other task's results", timeout=30)
        failed, text = told["slow"]
        self.assertFalse(failed, text)
        self.assertIn("the site's own search led", json.loads(text)["note"])
        self.assertTrue(json.loads(text)["url"].startswith("http://slow.example.com/slow?"), text)
        self.assertEqual(self.showing(m), "http://other.example.org/", "the page on show")

    def hold(self, m, message):
        """The page's answer to `message` waits until window.letGo()."""
        m.execute_script("""
            const {SkinkPageParent} = ChromeUtils.importESModule("resource:///actors/SkinkPageParent.sys.mjs");
            const {promise, resolve} = Promise.withResolvers(), wanted = arguments[0];
            window.holding = 0;
            window.letGo = () => { delete SkinkPageParent.prototype.sendQuery; resolve(); };
            SkinkPageParent.prototype.sendQuery = async function (message, data) {
              const answer = await JSWindowActorParent.prototype.sendQuery.call(this, message, data);
              if (message === wanted) {
                window.holding++;
                await promise;
              }
              return answer;
            };""", script_args=[message])

    def open_then_search(self, m, message):
        """Opens a page, then searches it, up to `message`."""
        (self.data_root / "used").unlink(missing_ok=True)
        self.asked.clear()
        self.run_item(m, "use " + json.dumps([["webpane_open", {"url": "http://plain.example.com/"}], ["turn", "hold"], self.look("plain")]))
        self.wait((self.data_root / "turn").exists, "the page to open", timeout=30)
        self.hold(m, message)
        (self.data_root / "turn").unlink()
        self.wait(lambda: m.execute_script("return window.holding"), message)

    def last_call(self):
        used = self.data_root / "used"
        self.wait(lambda: used.exists() and used.read_text().count("\n") == 3, "the call to end", timeout=30)
        return json.loads(used.read_text().splitlines()[-1])

    def test_stopped_before_it_opens(self):
        m = self.open_sites()
        self.open_then_search(m, "Skink:ResponseStatus")
        (self.data_root / "stop").touch()
        self.last_call()
        m.execute_script("window.letGo()")
        time.sleep(3)
        self.assertEqual([self.fronts, self.asked], [["plain"], []], "the page was opened again")
        self.assertEqual(self.showing(m), "http://plain.example.com/")

    def test_taken_before_the_search(self):
        m = self.open_sites()
        self.open_then_search(m, "Skink:SearchAddress")
        self.wait(lambda: m.execute_script("return !window.skinkPaneHost.selected().skinkCovered"), "the page to be on show")
        m.execute_script("""
            const {x, y, width, height} = window.skinkPaneHost.selected().getBoundingClientRect();
            for (const type of ["mousedown", "mouseup"])
              window.synthesizeMouseEvent(type, x + width / 2, y + height / 2, {button: 0, clickCount: 1}, {});""")
        self.wait(lambda: m.execute_script("""
            const {SkinkAgent} = ChromeUtils.importESModule("resource:///actors/SkinkAgent.sys.mjs");
            return SkinkAgent.uses.has(window.skinkPaneHost.selected().skinkTask);"""), "the press to be seen")
        m.execute_script("window.letGo()")
        told = self.last_call()
        self.assertIn("the user is using the page themselves", told["text"])
        self.assertTrue(told["failed"], told)
        self.assertEqual(self.asked, [], "nothing was searched")

    @unittest.skipUnless(MAC and os.environ.get("SKINK_MEMORY_ARCHIVE_NEXT"), "needs a Mac, --model and SKINK_MEMORY_ARCHIVE_NEXT")
    def test_a_remembered_site(self):
        self.require_model()
        asked = []

        class Barn(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                if self.path != "/favicon.ico":
                    asked.append(self.path)
                found = "<p>Puddle birdhouse, for wrens, two doors, 8 dollars.</p>" if "?" in self.path else form()
                body = f"<!doctype html><title>Plan Barn</title><h1>Plan Barn</h1>{found}".encode()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        subprocess.run(["/usr/bin/openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj",
                        "/CN=planbarn.example", "-keyout", folder / "key", "-out", folder / "cert"], check=True, capture_output=True)
        server = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Barn))
        secure = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        secure.load_cert_chain(folder / "cert", folder / "key")
        server.socket = secure.wrap_socket(server.socket, server_side=True)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        port = server.server_port
        m = self.run_app(ui_next=True, model=True, memory=Path(os.environ["SKINK_MEMORY_ARCHIVE_NEXT"]).resolve(strict=True), extra_prefs={
            "skink.ui.siteSearch": True, "network.dns.localDomains": "planbarn.example", "network.socket.forcePort": f"443={port}",
            "network.lna.address_space.public.override": f"127.0.0.1:{port}",
            # Nothing else is reached: nobody answers there.
            "network.proxy.type": 1, "network.proxy.http": "127.0.0.1", "network.proxy.http_port": 9,
            "network.proxy.ssl": "127.0.0.1", "network.proxy.ssl_port": 9, "network.proxy.no_proxies_on": ".example"})
        self.addCleanup(self.screenshot, m, self._testMethodName)
        # Only for this made-up site: its certificate, and that it's on this computer.
        m.execute_script("""
            Cc["@mozilla.org/security/certoverride;1"].getService(Ci.nsICertOverrideService).setDisableAllSecurityChecksAndLetAttackersInterceptMyData(true);
            const {SkinkAgent} = ChromeUtils.importESModule("resource:///actors/SkinkAgent.sys.mjs"), L = SkinkAgent.localAddresses, real = L.resolvesHere;
            L.resolvesHere = async function(channel) { return channel.URI.asciiHost.endsWith(".example") ? false : real.apply(this, arguments); };""")
        self.wait_agent_ready(m)
        self.wait_memory(m, "installed", 120)
        kept = lambda word: any(word in path.read_text(encoding="utf-8") for path in self.data_root.rglob("memory/**/canonical.json"))
        idle = lambda: m.execute_script("return document.querySelector('[data-testid=task-status]')?.dataset.status") == "idle"
        for words, word in (("My favorite woodworking plan site is planbarn.example. Reply only OK.", "planbarn"),
                            ("My friend Petra wants a yellow birdhouse with two doors. Reply only OK.", "birdhouse")):
            self.run_item(m, words)
            self.wait(lambda: kept(word), f"{word} to be remembered", 240)
            self.wait(idle, "it to end", 240)
        for path in self.data_root.rglob("memory/**/canonical.json"):
            (self.output / "what-was-remembered.json").write_text(path.read_text(encoding="utf-8"), encoding="utf-8")
        asked.clear()
        self.run_item(m, "What should I make next?")
        ready = lambda: m.execute_script("return document.querySelector('[data-testid=permission-allow]')?.disabled === false")
        self.wait(ready, "the question", 240)
        self.screenshot(m, f"{self._testMethodName}-asking")
        question = m.execute_script("return document.querySelector('[data-testid=permission-prompt]').innerText")
        self.assertIn("planbarn.example", question)
        self.assertIn("birdhouse", question.lower())
        self.assertEqual(asked, [], "nothing is sent before they say so")
        self.real_click(m, "[data-testid=permission-allow]")
        self.wait(lambda: any(path.startswith("/search?q=") and "birdhouse" in path.lower() for path in asked), "the site's own search", 60)
        self.wait(lambda: "/search?q=" in (self.showing(m) or ""), "its results beside the chat", 60)
        self.wait(idle, "the answer", 240)
        said = m.execute_script("return [...document.querySelectorAll('[data-testid=turn-text]')].at(-1)?.innerText ?? ''")
        self.assertIn("birdhouse", said.lower())


def load_tests(loader, tests, pattern):
    """Only this file's own checks, not the ones UINext brings along."""
    return unittest.TestSuite(UISiteSearch(name) for name in loader.getTestCaseNames(UISiteSearch) if name in UISiteSearch.__dict__)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(f"usage: {sys.argv[0]} <path to packaged app> [--output DIR] [--model PATH] [unittest args...]")
    UISiteSearch.app_src = Path(sys.argv[1])
    if not executable(UISiteSearch.app_src).is_file():
        sys.exit("expected a packaged Skink Gecko.app, or the Linux app folder")
    output, rest = take_option(sys.argv[2:], "--output")
    model, rest = take_option(rest, "--model")
    UISiteSearch.model = Path(model).resolve() if model else None
    UISiteSearch.output = Path(output) if output else Path(__file__).resolve().parents[1] / "dist/e2e-results"
    UISiteSearch.output.mkdir(exist_ok=True, parents=True)
    unittest.main(argv=["test_ui_site_search", *rest], verbosity=2)
