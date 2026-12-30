"""Rendered check for learning where a site's search is (skink.ui.siteGuides).

Same app, helpers and arguments as test_ui_pages.py; needs no model, but needs
SKINK_SCRIPTED_AGENT (skink-agent's memory-agent test build). The shops are one
https server on this machine, under made-up names:

- test_a_search_by_hand_is_learned: a real search leaves its address and none of
  its words with the agent, in its files or in a log. Forms that aren't a
  search, a page that searches by itself, a page that fails and a site on a home
  network leave nothing.
- test_a_search_skink_makes_teaches_the_same: typed and sent by Skink. Words in
  two boxes teach nothing.
- test_a_private_window_teaches_nothing
- test_off_it_watches_nothing: with the setting off.
- test_turned_off_it_stops_on_open_pages_too
"""

import json
import os
import re
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock
from urllib.parse import parse_qs, quote_plus, urlsplit

from test_ui_next import Keys, executable, take_option
from test_ui_pages import UIPages

WORDS = "Quillfeather lanterns"
PARTS = ("quillfeather", "lantern")
BOX = '<input id=box name={name} style="display:block;margin:20px;width:260px">'


def form(name="q", action="/search", method="get", more="", box=BOX):
    return f'<form action="{action}" method={method}>{box.format(name=name)}{more}<button id=go>Go</button></form>'


# A site for each case: its first page, and what should be known of its search.
SITES = {
    # Like the bookshop: only watching where it lands shows the address.
    "post": (form("search", "/", "post"), "/search?q={words}"),
    "get": (form("query", "/catalog/search"), "/catalog/search?query={words}"),
    "enter": (form("s", "/"), "/?s={words}"),
    "script": (form() + """<script>document.forms[0].onsubmit = e => { e.preventDefault();
        history.pushState(null, "", "/find?q=" + encodeURIComponent(document.forms[0].q.value)); document.title = "answer"; }</script>""",
        "/find?q={words}"),
    # With words in both boxes there's no telling which was the search.
    "two": (form(more="<input id=town name=town>"), "/search?q={words}"),
    # A shop that sells cards isn't asking for one.
    "cards": (form("cards", "/search"), "/search?cards={words}"),
    "account": (form("q", "/ana-lee/search"), None),
    "words-in-path": (form("q", "/tag"), None),
    "word-in-name": (form("lanterns"), None),
    # The page names its box after the first letters typed there.
    "renamed": (form() + """<script>document.forms[0].addEventListener("submit", () => { const box = document.querySelector("#box");
        box.name = box.value.slice(0, 5); }, true)</script>""", None),
    "sign-in": (form("q", "/search", more="<input type=password name=p>"), None),
    # "Show password" makes it a plain text box, with a name that says nothing.
    "revealed": (form(box='<input id=box name={name} type=password><button type=button id=show>Show</button>') +
        "<script>document.querySelector('#show').onclick = () => { document.querySelector('#box').type = 'text'; }</script>", None),
    "email": (form(), None),
    "number": (form(), None),
    "card": (form("q", "/search", more="<input name=n autocomplete=cc-number>"), None),
    "address": (form("q", "/search", box='<input id=box name={name} autocomplete=street-address>'), None),
    # A sign-in that asks for the name first.
    "name-first": (form("username", "/"), None),
    "with-number": (form(more="<input id=age name=age type=number>"), None),
    # The page stops the first search, and then more is filled in.
    "stopped": (form(more="<input id=town name=town>") + "<script>document.forms[0].addEventListener('submit', e => e.preventDefault(), {once: true})</script>", None),
    # The agent would take this address, so only its failing rules it out.
    "failed": (form("q", "/find"), None),
    "elsewhere": (form("q", "https://post.example/search"), None),
    "home": (form("q", "/search"), None),
    # The person clicks, and later the page submits by itself.
    "by-itself": (form() + f"""<script>onclick = () => setTimeout(() => {{ document.forms[0].q.value = "{WORDS}";
        document.forms[0].requestSubmit(); }}, 1500)</script>""", None),
    # Its answer comes up in the page itself, so only being in a frame rules it out.
    "framed": (f"<iframe id=frame width=400 height=200 srcdoc='{form().replace('<form', '<form target=_top')}'></iframe>", None),
}


class Shops(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def answer(self, status, body="", **headers):
        body = f"<!doctype html><title>{'answer' if self.path != '/' else 'front'}</title>{body}".encode()
        self.send_response(status)
        for name, value in {"Content-Type": "text/html", "Content-Length": len(body), **headers}.items():
            self.send_header(name, str(value))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path == "/tag":
            words = parse_qs(url.query)["q"][0]
            self.answer(302, Location=f"/tag/{words.split()[0]}?q={quote_plus(words)}")
        elif self.headers["Host"].startswith("failed.") and url.path == "/find":
            self.answer(500, "Something went wrong")
        elif self.path == "/":
            self.answer(200, SITES[self.headers["Host"].split(".")[0]][0])
        else:
            self.answer(200, "Two results")

    def do_POST(self):
        words = parse_qs(self.rfile.read(int(self.headers["Content-Length"])).decode())["search"][0]
        self.answer(303, Location="/search?q=" + words.replace(" ", "%20"))


class UISearches(UIPages):
    def shop_prefs(self):
        scratch = Path(self.enterContext(tempfile.TemporaryDirectory()))
        subprocess.run(["/usr/bin/openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=shop.example",
                        "-keyout", scratch / "key", "-out", scratch / "cert"], check=True, capture_output=True)
        server = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Shops))
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(scratch / "cert", scratch / "key")
        server.socket = context.wrap_socket(server.socket, server_side=True)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        self.internet = f"127.0.0.1:{server.server_port}"
        return {
            "network.dns.localDomains": ",".join(f"{name}.example" for name in SITES),
            "network.socket.forcePort": f"443={server.server_port}",
            "network.lna.address_space.public.override": self.internet,
        }

    def open_shops(self, on=True):
        scratch = Path(self.enterContext(tempfile.TemporaryDirectory()))
        # Everything the window sends the agent is kept, to be searched.
        tap = scratch / "agent"
        self.sent = scratch / "sent"
        tap.write_text(f'#!/bin/sh\ntee -a "{self.sent}" | "{Path(os.environ["SKINK_SCRIPTED_AGENT"]).resolve()}" "$@"\n')
        tap.chmod(0o755)
        self.enterContext(mock.patch.dict(os.environ, SKINK_SCRIPTED_AGENT=str(tap)))
        m = self.run_app(ui_next=True, scripted_model=True, extra_prefs={
            "skink.ui.siteGuides": on, **self.shop_prefs(),
        })
        self.running = True
        self.addCleanup(lambda: self.running and self.screenshot(m, self._testMethodName))
        m.execute_script("""Cc["@mozilla.org/security/certoverride;1"].getService(Ci.nsICertOverrideService)
            .setDisableAllSecurityChecksAndLetAttackersInterceptMyData(true)""")
        self.wait_agent_ready(m)
        return m

    def title(self, m):
        return m.execute_script("const b = window.skinkPaneHost.selected(); return b?.webProgress.isLoadingDocument ? '' : b?.contentTitle")

    def visit(self, m, name):
        # One page at a time: another opens behind the one on show.
        m.execute_script("""
            const host = window.skinkPaneHost;
            for (const {tab} of host.list()) host.close(tab);
            host.open(arguments[0], {window: true});
        """, script_args=[f"https://{name}.example/"])
        self.wait(lambda: self.title(m) == "front" and m.execute_script("return window.skinkPaneHost.selected().currentURI.host") == f"{name}.example",
                  f"the front page of {name}")

    def in_page(self, m, selector, what):
        """Something about an element of the page on show, or of the frame in it."""
        tab = m.execute_script("return String(window.skinkPaneHost.selected().browserId)")
        return self.ui_in_pane(m, tab, """
            const frame = document.querySelector("#frame"), at = frame?.getBoundingClientRect();
            const box = (frame?.contentDocument ?? document).querySelector(arguments[0]), r = box.getBoundingClientRect();
            const [x, y] = frame ? [at.x + frame.clientLeft, at.y + frame.clientTop] : [0, 0];
            return """ + what, selector)

    def value(self, m, selector):
        return self.in_page(m, selector, "box.value")

    def click_page(self, m, selector):
        m.execute_script("""
            const {x, y} = window.skinkPaneHost.selected().getBoundingClientRect();
            for (const type of ["mousemove", "mousedown", "mouseup"])
              window.synthesizeMouseEvent(type, x + arguments[0], y + arguments[1], {button: 0, clickCount: 1}, {});
        """, script_args=self.in_page(m, selector, "[x + r.x + r.width / 2, y + r.y + r.height / 2]"))

    def search(self, m, name):
        self.visit(m, name)
        if name == "by-itself":
            self.click_page(m, "#box")
        else:
            self.click_page(m, "#box")
            words = {"email": "reader@example.org", "number": "81726354"}.get(name, WORDS)
            self.press(m, *words)
            self.wait(lambda: self.value(m, "#box") == words, f"the words in {name}'s box")
            if name == "revealed":
                self.click_page(m, "#show")
                self.wait(lambda: self.in_page(m, "#box", "box.type") == "text", "the password to be shown")
            if name == "stopped":
                self.click_page(m, "#go")
                time.sleep(0.5)
            for box, more in {"with-number": [("#age", "42")], "stopped": [("#town", "Oslo")]}.get(name, []):
                self.click_page(m, box)
                self.press(m, *more)
                self.wait(lambda: self.value(m, box) == more, f"{more} in {name}'s other box")
            if name == "enter":
                self.press(m, "Enter")
            else:
                self.click_page(m, "#go")
        self.wait(lambda: self.title(m) == "answer", f"the answer from {name}")

    def guides(self):
        found = {}
        for path in (self.data_root / "service/native/site-guides").glob("*.json"):
            searches = json.loads(path.read_text())["searches"]
            found[re.fullmatch(r"https-(.+)\.example", path.stem)[1]] = [f"{s['path']}?{s['key']}={{words}}" for s in searches]
        return found

    def holding(self, words):
        """The files under this test's own folder that hold one of the words,
        in their name or inside."""
        held = []
        for path in [*self.root.rglob("*"), self.sent, self.output / f"{self._testMethodName}.log"]:
            if path.is_file() and not path.is_symlink() and "/Contents/" not in str(path):
                data = path.name.lower().encode() + b"\n" + path.read_bytes().lower()
                if any(word.encode(code) in data for word in words for code in ("utf-8", "utf-16-le")):
                    held.append(str(path.relative_to(self.root)) if path.is_relative_to(self.root) else path.name)
        return held

    def check_notes(self):
        """Check that the scan sees the saved path but not our test words."""
        notes = "service/native/site-guides/"
        in_notes = lambda *words: [path for path in self.holding(words) if "/" + notes in "/" + path]
        self.assertTrue(in_notes("catalog"), "this check can't see the notes")
        self.assertEqual(in_notes(*PARTS), [], "a typed word is in the notes")

    def test_a_search_by_hand_is_learned(self):
        m = self.open_shops()
        for name, (_, known) in SITES.items():
            with self.subTest(name):
                if name == "home":
                    m.execute_script("Services.prefs.clearUserPref('network.lna.address_space.public.override')")
                    m.execute_script("Services.obs.notifyObservers(null, 'net:prune-all-connections')")
                self.search(m, name)
                if name == "home":
                    m.execute_script("Services.prefs.setStringPref('network.lna.address_space.public.override', arguments[0])", script_args=[self.internet])
                    m.execute_script("Services.obs.notifyObservers(null, 'net:prune-all-connections')")
                if known:
                    self.wait(lambda: name in self.guides(), f"{name}'s search to be kept")
                    self.assertEqual(self.guides()[name], [known])
                else:
                    time.sleep(1.5)
                    self.assertNotIn(name, self.guides())
        # Each looks on its own, so one failure doesn't hide another's answer.
        with self.subTest("the notes"):
            self.check_notes()
        with self.subTest("which searches"):
            self.assertEqual(set(self.guides()), {name for name, (_, known) in SITES.items() if known})
        with self.subTest("what the agent was told"):
            requests = [json.loads(line) for line in self.sent.read_text().splitlines()]
            told = [r["params"] for r in requests if r.get("method") == "skink/site-guides"]
            print("told:", json.dumps(told))
            self.assertTrue(told and all(set(t) == {"action", "site", "path", "key"} for t in told))
            # What the window sends, whatever the agent would then refuse. The
            # words "ana-lee" weren't typed, so only the agent can tell.
            self.assertEqual({t["site"][8:-8] for t in told}, {name for name, (_, known) in SITES.items() if known} | {"account"})
        self.screenshot(m, self._testMethodName)
        self.quit_app(m)
        self.running = False
        with self.subTest("every other file"):
            held = self.holding(PARTS)
            print("typed words are in:", held)
            self.assertTrue(any(name.endswith("sent") for name in self.holding(["skink/site-guides"])), "this check can't see what was sent")
            self.assertTrue(any("places.sqlite" in path for path in held), "Firefox's history has them, so this check should see them")
            # Firefox's own record of where the person went, in their own profile.
            for path in held:
                self.assertRegex(path, r"^profile/(places\.sqlite|favicons\.sqlite|formhistory\.sqlite|sessionstore|cache2/|\.?startupCache|SiteSecurityServiceState)", path)

    def test_a_private_window_teaches_nothing(self):
        self.check_private_search(self.open_shops())

    def check_private_search(self, m):
        told = m.execute_async_script("""
            const done = arguments[0];
            (async () => {
              const {learnSearches} = ChromeUtils.importESModule("resource:///actors/SkinkSearchParent.sys.mjs");
              const told = {};
              for (const kind of ["ordinary", "private"]) {
                const win = Services.ww.openWindow(null, "chrome://browser/content/blanktab.html", "_blank",
                  "chrome,remote,fission,width=700,height=500" + (kind === "private" ? ",private" : ",non-private"), null);
                await new Promise(r => win.addEventListener("load", r, {once: true}));
                told[kind] = {isPrivate: win.browsingContext.usePrivateBrowsing, searches: []};
                learnSearches(win, search => told[kind].searches.push(search));
                const b = win.document.createXULElement("browser");
                for (const [k, v] of Object.entries({type: "content", remote: "true", maychangeremoteness: "true", messagemanagergroup: "browsers"}))
                  b.setAttribute(k, v);
                b.style = "position:fixed;inset:0;width:600px;height:400px";
                win.document.documentElement.append(b);
                const loaded = async title => {
                  for (let i = 0; i < 100 && (b.contentTitle !== title || b.webProgress.isLoadingDocument); i++) await new Promise(r => setTimeout(r, 100));
                  if (b.contentTitle !== title) throw new Error(kind + " never showed " + title);
                };
                b.loadURI(Services.io.newURI("https://get.example/"), {triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({})});
                await loaded("front");
                const page = b.browsingContext.currentWindowGlobal.getActor("SkinkPage");
                const receivePage = page.receiveMessage;
                told[kind].observed = false;
                page.receiveMessage = function(message) {
                  if (message.name === "Skink:Observed") told[kind].observed = true;
                  return receivePage.call(this, message);
                };
                await page.sendQuery("Skink:Observe", {enabled: true, episode: "fixture", visits: true});
                const actor = b.browsingContext.currentWindowGlobal.getActor("SkinkSearch");
                const receive = actor.receiveMessage;
                told[kind].submits = 0;
                actor.receiveMessage = function(message) {
                  if (message.name === "SkinkSearch:Submitted") told[kind].submits++;
                  return receive.call(this, message);
                };
                const run = code => b.browsingContext.currentWindowGlobal.getActor("MarionetteCommands")
                  .executeScript(code, [], {sandboxName: "s", newSandbox: true, timeout: 5000});
                await run("document.querySelector('#box').value = 'Quillfeather lanterns'");
                const [x, y] = await run("const r = document.querySelector('#go').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]");
                for (const type of ["mousemove", "mousedown", "mouseup"])
                  win.synthesizeMouseEvent(type, x, y, {button: 0, clickCount: 1}, {});
                await loaded("answer");
                await new Promise(r => setTimeout(r, 1500));
                win.close();
              }
              return told;
            })().then(value => done(value), error => done(String(error)));
        """, script_timeout=60000)
        self.assertEqual(told, {
            "ordinary": {"isPrivate": False, "observed": True, "submits": 1, "searches": [{"site": "https://get.example", "path": "/catalog/search", "key": "query"}]},
            "private": {"isPrivate": True, "observed": False, "submits": 0, "searches": []},
        })

    def test_a_search_skink_makes_teaches_the_same(self):
        """Skink types into the box and presses the button, or Return."""
        m = self.open_shops()
        # Skink's own clicks open nothing on this computer, where these made-up
        # names lead. So its look-up answers as it would for a public shop.
        m.execute_script("""
            const {SkinkAgent} = ChromeUtils.importESModule("resource:///actors/SkinkAgent.sys.mjs");
            SkinkAgent.localAddresses.resolvesHere = async () => false;""")
        idle = lambda: m.execute_script("return document.querySelector('[data-testid=task-status]')?.dataset.status") == "idle"
        turns = lambda: m.execute_script("return document.querySelectorAll('[data-testid=turn]').length")
        asked = lambda: m.execute_script("return document.querySelector('[data-testid=permission-allow]')?.disabled === false")

        def send(words, name, **arguments):
            before = turns()
            text = f"{words} CALL " + json.dumps([dict(name="pages__" + name, arguments=arguments)])
            if before:
                self.real_type(m, "[data-testid=composer-input]", text + Keys.ENTER)
            else:
                self.run_item(m, text)
            self.wait(lambda: asked() or (turns() > before and idle()), "a question or the end", timeout=30)
            for _ in range(5):
                if not asked():
                    break
                self.real_click(m, "[data-testid=permission-allow]")
                time.sleep(1)
                self.wait(lambda: asked() or idle(), "the next question or the end", timeout=30)
            self.assertTrue(idle())

        def boxes():
            outline = m.execute_async_script("""
                const done = arguments[0];
                window.skinkPaneHost.selected().browsingContext.currentWindowGlobal.getActor("SkinkPage").sendQuery("Skink:Outline", {}).then(done, e => done({outline: String(e)}));
            """)["outline"]
            return re.findall(r"textbox.*\[ref=(e\d+)\]", outline), re.search(r'button "Go".*\[ref=(e\d+)\]', outline)[1]

        step = lambda ref, do, **more: dict(ref=ref, do=do, why="You asked for it", happens="It searches", effect="none", **more)
        for name in ("get", "enter", "two"):
            with self.subTest(name):
                send("Open it.", "webpane_open", url=f"https://{name}.example/")
                self.wait(lambda: self.title(m) == "front" and m.execute_script("return window.skinkPaneHost.selected().currentURI.host") == f"{name}.example", f"{name}'s page")
                typed, go = boxes()
                last = step(typed[0], "press", key="Enter") if name == "enter" else step(go, "click")
                send("Search it.", "webpane_act", actions=[*(step(ref, "type", text=WORDS) for ref in typed), last])
                self.screenshot(m, f"{self._testMethodName}-{name}")
                self.wait(lambda: self.title(m) == "answer", f"the answer from {name}")
                if name == "two":
                    time.sleep(1.5)
                    self.assertNotIn(name, self.guides())
                else:
                    self.wait(lambda: name in self.guides(), f"{name}'s search to be kept")
                    self.assertEqual(self.guides()[name], [SITES[name][1]])
        self.check_notes() if "get" in self.guides() else self.fail("nothing was kept")

    def test_off_it_watches_nothing(self):
        m = self.open_shops(on=False)
        self.search(m, "get")
        time.sleep(1.5)
        self.assertEqual(self.guides(), {})
        self.assertNotIn("skink/site-guides", self.sent.read_text())
        self.assertFalse(m.execute_script("""
            try { return !!window.skinkPaneHost.selected().browsingContext.currentWindowGlobal.getActor("SkinkSearch"); } catch { return false; }"""))

    def test_turned_off_it_stops_on_open_pages_too(self):
        m = self.open_shops()
        # A page that answers in place, so the same one is searched twice.
        told = lambda: self.sent.read_text().count("skink/site-guides")
        self.search(m, "script")
        self.wait(lambda: "script" in self.guides(), "the first search to be kept")
        self.click_page(m, "#go")
        self.wait(lambda: told() == 2, "the second search to be told, while it's on")
        m.execute_script("Services.prefs.setBoolPref('skink.ui.siteGuides', false)")
        self.click_page(m, "#go")
        time.sleep(1.5)
        self.assertEqual(told(), 2)


def load_tests(loader, tests, pattern):
    """Only this file's own checks, not the ones UIPages brings along."""
    return unittest.TestSuite(UISearches(name) for name in loader.getTestCaseNames(UISearches) if name in UISearches.__dict__)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(f"usage: {sys.argv[0]} <path to packaged app> [--output DIR] [unittest args...]")
    UISearches.app_src = Path(sys.argv[1])
    if not executable(UISearches.app_src).is_file():
        sys.exit("expected a packaged Skink Gecko.app, or the Linux app folder")
    output, rest = take_option(sys.argv[2:], "--output")
    UISearches.output = Path(output) if output else Path(__file__).resolve().parents[1] / "dist/e2e-results"
    UISearches.output.mkdir(exist_ok=True, parents=True)
    unittest.main(argv=["test_ui_searches", *rest], verbosity=2)
