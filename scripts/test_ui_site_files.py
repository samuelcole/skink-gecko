"""Rendered check for reading the guide a site publishes (skink.ui.siteLearning).

Same app, helpers and arguments as test_ui_searches.py. Needs
SKINK_SCRIPTED_AGENT, skink-agent's memory-agent test build, from a commit that
asks for "skink/site_file". The sites are one https server on this machine,
under made-up names:

- test_a_sites_own_guide_reaches_the_ai: the words arrive, and the request has
  no cookie and no referrer. A redirect, an app's HTML answer, a missing file,
  one over 1 MB and one that never ends give nothing. A site whose name leads
  to this computer, or a request for another site than the open one, is never
  sent.
- test_a_private_window_asks_for_nothing
- test_off_it_asks_for_nothing
- test_only_the_agent_gets_a_pages_own_menus: beside an opened, read or outlined
  page, signed in or not. Not a menu in its header, or any of it in a private
  window or with learning off.
- test_two_sites_at_once: two online tasks read, save and reuse their own guides.
- test_signed_in_or_not_it_learns_the_same: a word the person only said stays in
  the first part of an address, and one in the site's menus in a later part too.
- test_a_page_that_moves_on_is_not_asked_for_the_last_ones_links
- test_turning_it_off_counts_from_the_next_message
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
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_ui_next import Errands, executable, take_option  # noqa: E402
from test_ui_pages import UIPages  # noqa: E402

GUIDE = "# Lantern library\n\nOpening hours are on the page called Quillfeather.\n\n- [Hours](/hours.md)\n"
WORD = "Quillfeather"
MENUS = """<!doctype html><title>{title}</title><header><nav>Greetings Hollis</nav></header>
<nav>Home <a href="/openings">Openings</a> Marlowe</nav><div role="banner"><div role="navigation">Hello Hollis</div></div>
<div role="banner "><nav>Welcome Hollis</nav></div><div role="none BANNER"><nav>Dear Hollis</nav></div>
<div role="navigation">Catalogue</div><p>Open until eight."""
SITES = ("plain", "moved", "page", "missing", "big", "slow", "home")
MOVERS = ("leaving", "away", "short", "menus", "member", "orchard", "harbour")
ROUTES = {"orchard": "harvest", "harbour": "sailing"}


class Sites(BaseHTTPRequestHandler):
    asked = []
    guided = threading.Event()  # "leaving" has given its guide

    def log_message(self, *args):
        pass

    def answer(self, status, body="", kind="text/plain; charset=utf-8", **headers):
        body = body.encode()
        self.send_response(status)
        for name, value in {"Content-Type": kind, "Content-Length": len(body), **headers}.items():
            self.send_header(name, str(value))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        name = self.headers["Host"].split(".")[0]
        self.asked.append((name, self.path, {k.lower(): v for k, v in self.headers.items()}))
        if name in ROUTES:
            if self.path == "/llms.txt":
                return self.answer(200, GUIDE.replace(WORD, name + "Guide"))
            return self.answer(200, f'<!doctype html><title>{name}</title><p>{name}Page</p>'
                               '<input type="password" value="HiddenApricot">', 'text/html')
        if name == "leaving" and self.path == "/":
            return self.answer(200, "<!doctype html><title>front</title><p>Welcome to leaving.<script>"
                               "fetch('/wait').then(() => { location.href = 'https://away.example/'; })</script>", "text/html")
        if self.path.startswith("/held"):
            self.guided.wait(60)
            return self.answer(200, "<!doctype html><title>Held</title><p>Open until nine.", "text/html")
        if name in ("menus", "member") and "." not in self.path:
            return self.answer(200, MENUS.format(title="Page"), "text/html",
                               **({"Set-Cookie": "session_id=abc; Secure; HttpOnly; Path=/"} if name == "member" else {}))
        if name == "short":
            return self.answer(302, Location="https://plain.example/hours")
        if self.path == "/wait":
            self.guided.wait(20)
            return self.answer(200, "now")
        if self.path == "/hours":
            return self.answer(200, "<!doctype html><title>Hours</title><p>Open until eight.", "text/html")
        if self.path == "/hours.md":
            return self.answer(200, "Until eight.")
        if self.path == "/":
            return self.answer(200, f"<!doctype html><title>front</title><p>Welcome to {name}.", "text/html",
                               **{"Set-Cookie": "visitor=seen; Secure; Path=/"})
        if self.path == "/real.txt":
            return self.answer(200, GUIDE)
        if self.path != "/llms.txt" or name == "missing":
            return self.answer(404, GUIDE)
        if name == "moved":
            return self.answer(302, GUIDE, Location="/real.txt")
        if name == "page":
            return self.answer(200, "<!doctype html>" + GUIDE, "text/html")
        if name == "big":
            return self.answer(200, GUIDE + "x" * (1024 * 1024))
        if name == "slow":
            self.send_response(200)
            self.send_header("Content-Type", "text/plain")
            self.end_headers()
            try:
                for _ in range(40):
                    self.wfile.write(GUIDE.encode())
                    self.wfile.flush()
                    time.sleep(0.5)
            except OSError:
                pass  # the window gave up, as it should
            self.close_connection = True
            return None
        self.answer(200, GUIDE)
        if name == "leaving":
            self.guided.set()
        return None


class Visits(Errands):
    """Hold each task after its last page, before it can save anything."""
    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"])).decode()
        messages = json.loads(body)["messages"]
        server = self.server
        if "You decide whether a message a person typed" in body:
            return self.stream({"content": json.dumps({"keep": True, "facts": [], "secrets": []})})
        if "Answer with one word" in body:
            return self.stream({"content": "no"})
        if "second time these steps worked" in body:
            server.notes.append(body)
            return self.stream({"content": "Topic: Branches\nThe timetable lists every branch."})
        # Other task titles can occur in the surrounding context. Route only
        # by the current message, never the first matching words in the body.
        asked = max(i for i, message in enumerate(messages) if message["role"] == "user")
        task = str(messages[asked]["content"]).split("\n\n[Skink's note")[0]
        name = max(ROUTES, key=lambda site: task.rfind(f"visit {site}"))
        assert f"visit {name}" in task
        server.seen[name].append(body)
        n = sum(message["role"] == "tool" for message in messages[asked:])
        print("visit", name, "tool results", n, flush=True)
        route = ["home", "catalogue", ROUTES[name]]
        if n < len(route):
            args = {"url": f"https://{name}.example/{route[n]}"}
            call = {"name": "pages__webpane_open", "arguments": json.dumps(args)}
            return self.stream({"tool_calls": [dict(index=0, id=f"open-{n}", type="function", function=call)]})
        server.ready[name].set()
        server.release[name].wait(90)
        try:
            self.stream({"content": f"Finished {name}."})
        except (BrokenPipeError, ConnectionResetError):
            pass  # Stop or closing the task ended this request.


class UISiteFiles(UIPages):
    def start(self, on=True, several=False, authors=False, shot=True, online=False):
        scratch = Path(self.enterContext(tempfile.TemporaryDirectory()))
        subprocess.run(["/usr/bin/openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=plain.example",
                        "-keyout", scratch / "key", "-out", scratch / "cert"], check=True, capture_output=True)
        server = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Sites))
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(scratch / "cert", scratch / "key")
        server.socket = context.wrap_socket(server.socket, server_side=True)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        self.internet = f"127.0.0.1:{server.server_port}"
        Sites.asked = []
        m = self.run_app(ui_next=True, scripted_model=not online, memory="stand-in",
                         agent=self.real_agent() if online else None, extra_prefs={
            # A real agent override must not try the harness's dummy model
            # before restart() selects the loopback gateway.
            **({"skink.agent.model": ""} if online else {}),
            "skink.ui.siteLearning": on,
            "skink.tasks.several": several,
            "skink.ui.siteAuthoring": authors,
            "network.dns.localDomains": ",".join(f"{name}.example" for name in SITES + MOVERS),
            "network.socket.forcePort": f"443={server.server_port}",
            "network.lna.address_space.public.override": self.internet,
        })
        if shot:
            self.addCleanup(self.screenshot, m, self._testMethodName)
        if not online:
            self.local_sites(m)
            self.wait_agent_ready(m)
        return m

    def local_sites(self, m):
        # Skink's own opening goes nowhere on this computer, where these made-up
        # names lead. So its look-up answers as it would for a public site.
        m.execute_script("""
            Cc["@mozilla.org/security/certoverride;1"].getService(Ci.nsICertOverrideService)
              .setDisableAllSecurityChecksAndLetAttackersInterceptMyData(true);
            const {SkinkAgent} = ChromeUtils.importESModule("resource:///actors/SkinkAgent.sys.mjs");
            SkinkAgent.localAddresses.resolvesHere = async ({URI}) => URI.host === "home.example";""")

    def open_site(self, m, name):
        """What the AI is given when it opens the site: its last tool result."""
        url = f"https://{name}.example/"
        self.run_item(m, f"TELL me about {url} CALL " + json.dumps([dict(name="pages__webpane_open", arguments=dict(url=url))]))
        self.wait(lambda: m.execute_script("""
            return document.querySelector('[data-testid=task-status]')?.dataset.status === "idle" &&
              document.querySelector('[data-testid=conversation]')?.innerText.includes(`Opened ${arguments[0]}.example`)
        """, script_args=[name]), f"the answer about {name}", timeout=30)
        return m.execute_script("return document.querySelector('[data-testid=conversation]').innerText")

    def files(self, name):
        return [(path, headers) for site, path, headers in Sites.asked if site == name and path not in ("/", "/favicon.ico")]

    def test_a_sites_own_guide_reaches_the_ai(self):
        m = self.start()
        for name in SITES:
            with self.subTest(name):
                if name == "home":
                    m.execute_script("Services.prefs.clearUserPref('network.lna.address_space.public.override')")
                    m.execute_script("Services.obs.notifyObservers(null, 'net:prune-all-connections')")
                began = time.monotonic()
                told = self.open_site(m, name)
                self.screenshot(m, f"{self._testMethodName}-{name}")
                asked = self.files(name)
                print(name, [path for path, _ in asked], f"{time.monotonic() - began:.1f} s", WORD in told)
                self.assertEqual(WORD in told, name == "plain", told)
                if name == "home":
                    self.assertEqual(asked, [], "sent to this computer")
                    continue
                self.assertEqual([path for path, _ in asked], ["/llms.txt"], "asked once, and nowhere else")
                headers = asked[0][1]
                self.assertFalse({"cookie", "referer", "authorization", "origin"} & headers.keys(), headers)
        # The control: this site does get its cookie back from the page itself.
        m.execute_script("window.skinkPaneHost.open('https://plain.example/', {window: true})")
        self.wait(lambda: any(site == "plain" and path == "/" and "visitor=seen" in headers.get("cookie", "")
                              for site, path, headers in Sites.asked), "the cookie on an ordinary visit")

    def go_private(self, m):
        before = set(m.chrome_window_handles)
        m.execute_script("""Services.ww.openWindow(null, document.documentURI, "_blank",
            "chrome,remote,fission,private,width=1200,height=800", null)""")
        self.wait(lambda: set(m.chrome_window_handles) - before, "a private window")
        # One agent at a time can have this data folder: close the first
        # window, then let the private one start its own.
        private = next(iter(set(m.chrome_window_handles) - before))
        m.close_chrome_window()
        m.switch_to_window(private)
        self.wait(lambda: m.chrome_window_handles == [private], "the first window to close")
        time.sleep(3)
        m.execute_script("window.location.reload()")
        time.sleep(1)
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=add-input]')"), "its task box")
        self.assertIs(m.execute_script("return window.browsingContext.usePrivateBrowsing"), True)
        self.wait_agent_ready(m)

    def test_a_private_window_asks_for_nothing(self):
        m = self.start()
        self.go_private(m)
        self.assertNotIn(WORD, self.open_site(m, "plain"))
        self.assertEqual(self.files("plain"), [])

    def test_a_page_that_moves_on_is_not_asked_for_the_last_ones_links(self):
        Sites.guided.clear()
        m = self.start()
        call = lambda name, **args: dict(name=f"pages__webpane_{name}", arguments=args)
        self.run_item(m, "TELL me about https://leaving.example/ CALL " + json.dumps(
            [call("open", url="https://leaving.example/"), call("read"), call("snapshot"), call("point", text="Welcome to away."),
             call("guide_read", link="/hours.md")]))
        idle = lambda: m.execute_script("return document.querySelector('[data-testid=task-status]')?.dataset.status === 'idle'")
        self.wait(lambda: any(site == "away" for site, _, _ in Sites.asked) and idle(), "the page to move", timeout=40)
        time.sleep(4)
        self.wait(idle, "the task to end", timeout=40)
        print(m.execute_script("return document.querySelector('[data-testid=conversation]').innerText")[-300:])
        asked = [(site, path) for site, path, _ in Sites.asked if path.endswith((".md", ".txt"))]
        print(asked)
        self.assertEqual(asked, [("leaving", "/llms.txt")])

    def test_turning_it_off_counts_from_the_next_message(self):
        m = self.start()
        def told():
            # By an address that leads there: the scripted AI can't read a
            # message that has the notes at its end.
            self.run_item(m, "TELL me about it CALL " + json.dumps(
                [dict(name="pages__webpane_open", arguments=dict(url="https://short.example/"))]))
            self.wait(lambda: m.execute_script("""
                return document.querySelector('[data-testid=task-status]')?.dataset.status === "idle" &&
                  document.querySelector('[data-testid=conversation]')?.innerText.includes("Opened short.example")"""), "the answer", timeout=30)
            return m.execute_script("return document.querySelector('[data-testid=conversation]').innerText")
        notes = "saved notes on how https://plain.example works"
        told()
        self.assertIn(notes, told(), "the control: it learned the page")
        m.execute_script("Services.prefs.setBoolPref('skink.ui.siteLearning', false)")
        off = told()
        self.assertNotIn(notes, off)
        self.assertNotIn(WORD, off)

    def results(self, m, name):
        """What the page server answers when a page is opened, read and outlined."""
        m.execute_script("""
            const {SkinkPagesServer} = ChromeUtils.importESModule("resource:///actors/SkinkPagesServer.sys.mjs");
            const bind = SkinkPagesServer.bindRegistry;
            window.testBindings = [];
            SkinkPagesServer.bindRegistry = function (...args) {
              const bound = bind.apply(this, args);
              window.testBindings.push([bound.url, bound.token]);
              return bound;
            };""")
        self.open_site(m, "plain")
        url, token = m.execute_script("return window.testBindings.at(-1)")
        client = urllib.request.build_opener(urllib.request.ProxyHandler({}))

        def ask(method, **params):
            request = urllib.request.Request(url, json.dumps(dict(jsonrpc="2.0", id=method, method=method, params=params)).encode(),
                                             {"Content-Type": "application/json", "Authorization": "Bearer " + token})
            with client.open(request, timeout=40) as reply:
                return json.load(reply)["result"]

        ask("tools/list")
        # The app answers on its main thread, which Marionette isn't holding here.
        told = [ask("tools/call", name=tool, arguments=args) for tool, args in (
            ("webpane_open", dict(url=f"https://{name}.example/openings")), ("webpane_read", {}), ("webpane_snapshot", {}))]
        # And what it answers the agent that asks for the open site's guide.
        self.guide = ask("skink/site_file", origin=f"https://{name}.example", path="/llms.txt").get("text")
        return told

    def menus(self, results):
        for result in results:
            self.assertFalse(result["isError"], result)
        return [result.get("_meta", {}).get("skink", {}).get("navigation") for result in results]

    def test_only_the_agent_gets_a_pages_own_menus(self):
        m = self.start()
        for name in ("menus", "member"): # signed out, and signed in
            with self.subTest(name):
                self.assertEqual(self.menus(self.results(m, name)), ["Home Openings Marlowe\nCatalogue"] * 3)
                self.assertEqual(self.guide, GUIDE)
        with self.subTest("turned off"):
            m.execute_script("Services.prefs.setBoolPref('skink.ui.siteLearning', false)")
            self.assertEqual(self.menus(self.results(m, "menus")), [None] * 3)

    def visits(self):
        server = self.stand_in(Visits)
        server.seen = {name: [] for name in ROUTES}
        server.notes = []
        server.ready = {name: threading.Event() for name in ROUTES}
        server.release = {name: threading.Event() for name in ROUTES}
        for event in server.release.values():
            self.addCleanup(event.set)
        m = self.start(several=True, authors=True, shot=False, online=True)
        self.sign_in(m, server, "first-key")  # must differ from the model name, fixture
        self.choose_in_old_ui(m, server)
        m = self.restart(m)
        self.local_sites(m)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        return m, server

    def test_two_sites_at_once(self):
        m, server = self.visits()
        for name in ROUTES:
            self.run_item(m, f"visit {name}")
            self.wait(server.ready[name].is_set, f"{name} waiting after its pages", timeout=45)
        self.assertFalse(self.learned())
        self.screenshot(m, "both-visits")
        for name in ROUTES:
            self.assertTrue(any(name + "Guide" in body for body in server.seen[name]),
                            f"{name}: guide absent; requests {[path for path, _ in self.files(name)]}")
            server.release[name].set()
        self.wait(lambda: self.learned() == sorted(ROUTES), "both guides saved", timeout=30)
        for name, end in ROUTES.items():
            raw = next(self.root.rglob(f"https-{name}.example.json")).read_text()
            sections = json.loads(raw)["guide"]["sections"]
            self.assertEqual({s["url"] for s in sections}, {"/home", "/catalogue", "/" + end})
            self.assertNotIn("HiddenApricot", raw)
            other = next(site for site in ROUTES if site != name)
            self.assertNotIn(other, raw)
            self.assertNotIn(other + "Guide", ''.join(server.seen[name]))
            self.assertNotIn("HiddenApricot", ''.join(server.seen[name]))
        # Repeat the steps. Both tasks have overlapped, so even the last
        # one to finish has to leave the question for a later solo visit.
        for name in ROUTES:
            server.release[name].clear()
            server.ready[name].clear()
            server.seen[name].clear()
            self.run_item(m, f"again visit {name}")
            self.wait(server.ready[name].is_set, f"return to {name}", timeout=45)
            shown = ''.join(server.seen[name])
            self.assertTrue(f"saved notes on how https://{name}.example works" in shown, name)
            other = next(site for site in ROUTES if site != name)
            self.assertNotIn(f"https://{other}.example", shown)
        server.release["orchard"].set()
        self.wait(lambda: any(row["name"] == "again visit orchard" and row["status"] == "Ready"
                              for row in self.rows(m)), "first answer")
        self.assertFalse(server.notes)
        server.release["harbour"].set()
        def runs(name):
            file = next(self.root.rglob(f"https-{name}.example.json"))
            return max((w["x-skink"]["runs"] for w in json.loads(file.read_text())["guide"]["workflows"]), default=0)
        self.wait(lambda: all(runs(name) == 2 for name in ROUTES), "both repeated routes saved", timeout=20)
        self.assertFalse(server.notes)
        self.run_item(m, "alone visit harbour")
        self.wait(lambda: server.notes, "an idle question", timeout=20)
        self.assertEqual(len(server.notes), 1)
        self.assertIn("alone visit harbour", server.notes[0])
        # The writer continues the same conversation. Earlier task titles may
        # occur in recall already sent for the answer, but nowhere else.
        answer = json.loads(server.seen["harbour"][-1])
        writer = json.loads(server.notes[0])
        self.assertEqual(writer["model"], answer["model"])
        messages = writer["messages"]
        self.assertEqual(messages[:-2], answer["messages"])
        self.assertEqual(messages[-2], {"role": "assistant", "content": "Finished harbour."})
        self.assertEqual(messages[-1]["role"], "user")
        self.assertIn("second time these steps worked", messages[-1]["content"])
        (question,) = [msg for msg in messages[:-2] if msg["role"] == "user"]
        recall, _, task = question["content"].rpartition("\n\n")
        self.assertEqual(task, "alone visit harbour")
        if recall:
            header, *lines = recall.splitlines()
            self.assertTrue(header.startswith("Recalled memories from earlier chats,"))
            for i, line in enumerate(lines):
                if "orchard" in line.lower():
                    fact = json.loads(line)
                    self.assertIn(fact.pop("content"), ("visit orchard", "again visit orchard"))
                    self.assertEqual(fact["provenance"]["source"], "user_turn")
                    lines[i] = json.dumps(fact)
            question["content"] = "\n".join([header, *lines, "", task])
        self.assertNotIn("orchard", json.dumps(writer).lower())
        saved = next(self.root.rglob("https-harbour.example.json"))
        self.assertNotIn("orchard", saved.read_text().lower())
        self.clear(m, "history")
        self.wait(lambda: not self.learned(), "history clearing both sites")

    def test_stop_or_close_leaves_the_other_site_alone(self):
        m, server = self.visits()
        self.run_item(m, "visit orchard")
        self.wait(server.ready["orchard"].is_set, "first task held", timeout=45)
        for button in ("item-stop", "item-check"):
            server.ready["harbour"].clear()
            title = f"{button} visit harbour"
            self.run_item(m, title)
            self.wait(server.ready["harbour"].is_set, title, timeout=45)
            m.execute_script("""
                const [title, button] = arguments;
                [...document.querySelectorAll('[data-testid=item]')]
                  .find(row => row.querySelector('[data-testid=item-open]')?.textContent === title)
                  .querySelector(`[data-testid=${button}]`).click();
            """, script_args=[title, button])
            self.point_away(m)
            row = lambda: next((r for r in self.rows(m) if r['name'] == title), None)
            if button == "item-stop":
                self.wait(lambda: row()["status"] == "Stopped.", "Stop")
            else:
                self.wait(lambda: row() is None, "task closed")
        server.release["harbour"].set()
        server.release["orchard"].set()
        self.wait(lambda: "orchard" in self.learned(), "unstopped visit saved", timeout=30)
        self.assertEqual(self.learned(), ["orchard"])

    def test_private_with_several_tasks(self):
        m = self.start(several=True)
        self.go_private(m)
        self.assertNotIn(WORD, self.open_site(m, "plain"))
        self.assertFalse(self.files("plain"))
        self.assertFalse(self.learned())

    def test_no_menus_when_learning_was_never_on(self):
        self.assertEqual(self.menus(self.results(self.start(on=False), "menus")), [None] * 3)

    def test_no_menus_in_a_private_window(self):
        m = self.start()
        self.go_private(m)
        self.assertEqual(self.menus(self.results(m, "menus")), [None] * 3)

    def test_signed_in_or_not_it_learns_the_same(self):
        m = self.start()
        call = lambda tool, **args: dict(name=f"pages__webpane_{tool}", arguments=args)
        for name in ("menus", "member"):
            for path in ("/hollis", "/list/openings", "/list/hollis"):
                self.run_item(m, f"TELL me about Hollis and openings at https://{name}.example{path} CALL " + json.dumps(
                    [call("open", url=f"https://{name}.example{path}"), call("read")]))
            addresses = lambda: sorted(section.get("url") or section["urlPattern"]
                for file in self.root.rglob(f"https-{name}.example.json") for section in json.loads(file.read_text())["guide"]["sections"])
            self.wait(lambda: len(addresses()) == 3, f"what it learned of {name}", timeout=40)
            self.assertEqual(addresses(), ["/hollis", "/list/openings", "/list/{name}"], name)

    def learned(self):
        """The sites with a saved guide, by the names of their files."""
        return sorted(file.name.removeprefix("https-").split(".")[0] for file in self.root.rglob("https-*.example.json"))

    def learn(self, m, *names):
        for name in names:
            self.run_item(m, f"TELL me about https://{name}.example/hours CALL " + json.dumps([
                dict(name="pages__webpane_open", arguments=dict(url=f"https://{name}.example/hours")),
                dict(name="pages__webpane_read", arguments={})]))
            self.wait(lambda: name in self.learned(), f"what it learned of {name}", timeout=40)

    def clear(self, m, how, *args):
        self.assertTrue(m.execute_async_script("""
            const [how, name, done] = arguments, flags = Ci.nsIClearDataService;
            const principal = () => Services.scriptSecurityManager.createContentPrincipalFromOrigin(`https://${name}.example`);
            const {PlacesUtils} = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
            const told = {onDataDeleted: failed => done(!failed)};
            ({
              site: () => Services.clearData.deleteDataFromSite(`${name}.example`, {}, true, flags.CLEAR_COOKIES_AND_SITE_DATA, told),
              itself: () => Services.clearData.deleteDataFromPrincipal(principal(), true, flags.CLEAR_COOKIES_AND_SITE_DATA, told),
              all: () => Services.clearData.deleteData(flags.CLEAR_COOKIES_AND_SITE_DATA, told),
              visit: () => PlacesUtils.history.insert({url: `https://${name}.example/hours`, visits: [{date: new Date()}]}).then(() => done(true)),
              page: () => PlacesUtils.history.remove(`https://${name}.example/hours`).then(done),
              history: () => PlacesUtils.history.clear().then(() => done(true)),
            })[how]();""", script_args=[how, *(args or [None])]), how)

    def test_clearing_a_site_removes_what_it_learned(self):
        m = self.start()
        self.learn(m, "menus", "member", "plain")
        self.clear(m, "itself", "menus")  # as a site does at sign-out
        self.clear(m, "visit", "plain")
        self.clear(m, "visit", "member")
        self.clear(m, "site", "menus")
        self.wait(lambda: self.learned() == ["member", "plain"], "only that site to go", timeout=15)
        self.clear(m, "page", "plain")
        self.wait(lambda: self.learned() == ["member"], "the site with no history left to go", timeout=15)
        self.wait(lambda: not m.execute_script("return Services.prefs.getBoolPref('skink.ui.siteGuides.cleared', false)"), "nothing left to clear")

    def waiting_to_clear(self, m):
        return m.execute_script("return Services.prefs.getBoolPref('skink.ui.siteGuides.cleared', false)")

    def test_clearing_a_site_reaches_a_task_still_there(self):
        """Nothing is saved for the site yet, so no list names it. The same
        task on another site, with nothing cleared, does save what it learned."""
        self.addCleanup(Sites.guided.set)
        m = self.start()
        call = lambda tool, **args: dict(name=f"pages__webpane_{tool}", arguments=args)
        for name in ("member", "menus"):
            Sites.guided.clear()
            self.run_item(m, f"TELL me about https://{name}.example/hours and https://plain.example/held-{name} CALL " + json.dumps([
                call("open", url=f"https://{name}.example/hours"), call("read"),
                call("open", url=f"https://plain.example/held-{name}"), call("read")]))
            self.wait(lambda: any(path == f"/held-{name}" for _, path, _ in Sites.asked), "the task to be held", timeout=30)
            self.assertNotIn(name, self.learned())
            if name == "menus":
                # From history: clearing its data would also stop the page still opening.
                self.clear(m, "visit", name)
                self.clear(m, "page", name)
                time.sleep(2)
                self.wait(lambda: not self.waiting_to_clear(m), "the clearing to finish")
            self.assertFalse(Sites.guided.is_set())
            Sites.guided.set()
            if name == "member":
                self.wait(lambda: name in self.learned(), "what it learned with nothing cleared", timeout=40)
        self.wait(lambda: m.execute_script("return document.querySelector('[data-testid=task-status]')?.dataset.status === 'idle'"),
                  "the task to end", timeout=40)
        said = m.execute_script("return document.querySelector('[data-testid=conversation]').innerText")
        self.assertIn("Open until nine.", said)  # a task that failed would learn nothing anyway
        time.sleep(5)
        self.assertIn("member", self.learned())
        self.assertNotIn("menus", self.learned())

    def test_clearing_a_site_removes_a_damaged_file(self):
        m = self.start()
        self.learn(m, "menus", "plain")
        file = next(self.root.rglob("https-menus.example.json"))
        file.write_text("damaged")
        self.clear(m, "site", "menus")
        self.wait(lambda: self.learned() == ["plain"], "the damaged file to go", timeout=15)

    def test_clearing_beside_several_tasks(self):
        """Clear earlier visits while one task works and another waits for
        this Mac's AI. Both go on."""
        self.addCleanup(Sites.guided.set)
        Sites.guided.clear()
        m = self.start(several=True)
        folder = self.data_root / "service/native/site-guides"
        folder.mkdir(parents=True, exist_ok=True)
        for name in ("member", "menus", "plain"):
            (folder / f"https-{name}.example.json").write_text(json.dumps({"version": 1, "site": f"https://{name}.example",
                "searches": [dict(path="/search", key="q", misses=0, checkedForOthers=True)]}))
        held = ("/held-one", "/held-two")
        for path in held:
            url = f"https://plain.example{path}"
            self.run_item(m, f"TELL me about {url} CALL " + json.dumps([
                dict(name="pages__webpane_open", arguments=dict(url=url)), dict(name="pages__webpane_read", arguments={})]))
        asked = lambda: [path for _, path, _ in Sites.asked if path in held]
        self.wait(lambda: asked() == ["/held-one"], "the first task to be at work", timeout=30)
        self.wait(lambda: "Waiting for this Mac’s AI" in [row["status"] for row in self.rows(m)], "the second to wait", timeout=30)
        self.clear(m, "site", "menus")
        self.wait(lambda: self.learned() == ["member", "plain"], "only that site to go", timeout=5)
        self.clear(m, "visit", "member")
        self.clear(m, "history")
        self.wait(lambda: self.learned() == [], "everything to go", timeout=5)
        self.wait(lambda: not self.waiting_to_clear(m), "nothing left to clear")
        self.assertEqual(asked(), ["/held-one"], "the first was still at work, and the second still waiting")
        Sites.guided.set()
        self.wait(lambda: m.execute_script("return document.querySelector('[data-testid=conversation]')?.innerText.includes('Open until nine.')"),
                  "the second to finish, after the first", timeout=40)

    def test_a_removed_page_waits_from_the_start(self):
        """Quitting before Firefox has answered whether other visits are left
        doesn't lose the clearing."""
        m = self.start()
        self.learn(m, "plain")
        self.clear(m, "visit", "plain")
        m.execute_async_script("""
            const {PlacesUtils} = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
            PlacesUtils.history.insert({url: "https://plain.example/other", visits: [{date: new Date()}]}).then(() => arguments[0]())""")
        waits = lambda path: m.execute_async_script("""
            const [url, done] = arguments;
            const {PlacesUtils} = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
            const heard = () => {
              PlacesUtils.observers.removeListener(["page-removed"], heard);
              done(Services.prefs.getBoolPref("skink.ui.siteGuides.cleared", false));
            };
            PlacesUtils.observers.addListener(["page-removed"], heard); // after Skink's own
            PlacesUtils.history.remove(url);""", script_args=[f"https://plain.example{path}"])
        self.assertTrue(waits("/other"))
        self.wait(lambda: not self.waiting_to_clear(m), "nothing left to clear")
        self.assertEqual(self.learned(), ["plain"], "there's another visit left")
        # The page the task opened, and any other visit to the site.
        self.assertTrue(waits("/hours"))
        self.wait(lambda: self.learned() == [], "the site with no history left to go", timeout=15)

    def test_a_site_clearing_itself_removes_nothing(self):
        m = self.start()
        self.learn(m, "menus")
        self.clear(m, "itself", "menus")
        time.sleep(3)
        self.assertEqual(self.learned(), ["menus"])

    def test_clearing_everything_removes_all_it_learned(self):
        m = self.start()
        for how in ("all", "history"):
            with self.subTest(how):
                self.learn(m, "menus", "plain")
                if how == "history":
                    self.clear(m, "visit", "plain")
                self.clear(m, how)
                self.wait(lambda: self.learned() == [], "everything to go", timeout=15)

    def test_what_was_cleared_as_it_quit_goes_at_the_next_start(self):
        m = self.start(shot=False)  # this window is gone by the end
        self.learn(m, "menus")
        self.quit_app(m)
        with open(self.root / "profile" / "prefs.js", "a") as prefs:
            prefs.write('user_pref("skink.ui.siteGuides.cleared", true);\n')
        self.assertEqual(self.learned(), ["menus"])
        m = self.run_app(ui_next=True, again=True)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        self.wait(lambda: self.learned() == [], "everything to go", timeout=15)
        self.wait(lambda: not m.execute_script("return Services.prefs.getBoolPref('skink.ui.siteGuides.cleared', false)"), "nothing left to clear")

    def test_off_it_asks_for_nothing(self):
        m = self.start(on=False)
        self.assertNotIn(WORD, self.open_site(m, "plain"))
        self.assertEqual(self.files("plain"), [])


def load_tests(loader, tests, pattern):
    """Only this file's own checks, not the ones UIPages brings along."""
    return unittest.TestSuite(UISiteFiles(name) for name in loader.getTestCaseNames(UISiteFiles) if name in UISiteFiles.__dict__)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(f"usage: {sys.argv[0]} <path to packaged app> [--output DIR] [unittest args...]")
    UISiteFiles.app_src = Path(sys.argv[1])
    if not executable(UISiteFiles.app_src).is_file():
        sys.exit("expected a packaged Skink Gecko.app, or the Linux app folder")
    output, rest = take_option(sys.argv[2:], "--output")
    UISiteFiles.output = Path(output) if output else Path(__file__).resolve().parents[1] / "dist/e2e-results"
    UISiteFiles.output.mkdir(exist_ok=True, parents=True)
    unittest.main(argv=["test_ui_site_files", *rest], verbosity=2)
