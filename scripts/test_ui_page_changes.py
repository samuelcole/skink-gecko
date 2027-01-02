"""Rendered check for what happens when the page in front changes in the new UI (skink.ui.next).

Same app, helpers and arguments as test_ui_next.py; needs no model. Each check
makes one change to the page in front of a task and records, before and
after, two things:

- what the AI is offered: the answer to its own tools/list, asked with the
  task's own address and token as the agent asks it. That is the page it is
  told is open, and that page's own tools.
- what became of a question that was open: the agent asked to press a button
  on the page, and the window either left the question with the person or
  took it back (the agent is sent session/cancel).

The agent is a stand-in that can work on several tasks at once and writes
down all it is sent. The record of each check is kept beside its screenshot,
as <name>.json.

- test_a_popup_comes_to_the_front: a page opens a pop-up, which then closes.
- test_a_task_gets_its_conversation: a page opened by its address, then the
  first words about it.
- test_a_page_crashes: the page's process dies and Skink loads it again.
- test_a_page_is_put_away_when_memory_is_short: and comes back when its task
  is opened (Mac only: the memory watcher is).
- test_a_page_is_closed_and_opened_again: in the task on show, and in one
  that isn't.
- test_switching_tasks: each task's AI is offered only its own page, and only
  while that page is the one on show.
- test_closing_the_window: and, on a Mac, opening the next one.
"""

import json
import sys
import time
import unittest
import urllib.error
import urllib.request
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from marionette_driver import errors
from marionette_driver.keys import Keys
from marionette_driver.marionette import Marionette

from test_ui_next import MAC, UINext, executable, take_option

# Works on several tasks at once, as skink-agent does. A message that starts
# "open " opens that address, one that starts "say " is answered with the
# rest, and any other asks to press a button on the page that's open. All it
# is sent goes to DATA/heard.jsonl, a line each.
PAGES_AGENT = """#!PYTHON -u
import json, os, sys, threading, urllib.request
data = "DATA"
lock = threading.Lock()
def out(**m):
    with lock: print(json.dumps({"jsonrpc": "2.0", **m}), flush=True)
def note(**what):
    with lock:
        with open(data + "/heard.jsonl", "a") as f: f.write(json.dumps(what) + "\\n")
def update(sid, u):
    said.setdefault(sid, []).append(u)
    out(method="session/update", params={"sessionId": sid, "update": u})
def task(sid, **t):
    for i in items:
        if i.get("sessionId") == sid: i["status"] = t["status"]
    out(method="_skink/task", params={"sessionId": sid, "task": {"identifier": "t", **t}})
def listed(query):
    if query is None: return [i for i in items if i["state"] != "archived"]
    return [i for i in items if i["state"] == "archived" and query.lower() in i.get("text", "").lower()]
def pages_server(sid, method, params):
    server = pages[sid]
    headers = {"Content-Type": "application/json", **{h["name"]: h["value"] for h in server["headers"]}}
    call = json.dumps({"jsonrpc": "2.0", "id": method, "method": method, "params": params}).encode()
    return json.loads(urllib.request.urlopen(urllib.request.Request(server["url"], call, headers), timeout=60).read()).get("result") or {}
def answer(sid, turn, words):
    update(sid, {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": words}})
    for i in items:
        if i.get("sessionId") == sid: i["result"] = words
    turns.pop(sid, None)
    task(sid, status="idle", stopReason="end_turn")
    out(id=turn["id"], result={"stopReason": "end_turn"})
def open_page(sid, turn, url):
    # As the real agent does: it lists the tools, then calls one. The address is in the person's own message.
    try:
        pages_server(sid, "tools/list", {})
        got = pages_server(sid, "tools/call", {"name": "webpane_open", "arguments": {"url": url}, "_meta": {"skink": {"typed": True}}})
        note(heard="opened", session=sid, failed=got.get("isError", False))
    except Exception as error:
        note(heard="opened", session=sid, failed=True, error=str(error))
    answer(sid, turn, "Opened.")
def ask(sid, turn):
    # About the page the window says is open.
    try: listed_tools = pages_server(sid, "tools/list", {})
    except Exception: listed_tools = {}
    open_page = ((listed_tools.get("_meta") or {}).get("skink") or {}).get("openPage") or {}
    site = open_page.get("host")
    turn["ask"] = "approval-" + turn["call"]
    step = {"do": "click", "page": {"role": "button", "name": "Press"}, "agent": {"effect": "none", "why": "", "guess": ""}, "browser": {"alwaysAsks": []}}
    meta = {"skink": {"ask": {"kind": "actions", "steps": [step], "browser": {"origin": "http://" + site if site else "", "from": "guide", "to": "act_with_ok"}}}}
    call = {"kind": "other", "status": "pending", "title": "pages__webpane_act", "toolCallId": turn["call"], "rawInput": {"actions": [{"do": "click"}]}}
    update(sid, {"sessionUpdate": "tool_call", **call})
    task(sid, status="waiting", waiting={"requestId": turn["ask"], "title": call["title"], "toolCallId": turn["call"]})
    note(heard="asked", session=sid, page=site, path=open_page.get("path"),
         tools=sorted(t["name"] for t in listed_tools.get("tools", []) if "_page__" in t["name"]))
    out(id=turn["ask"], method="session/request_permission", params={"sessionId": sid, "options": [
        {"kind": "allow_once", "name": "Allow once", "optionId": "allow"}, {"kind": "reject_once", "name": "Deny", "optionId": "deny"}],
        "toolCall": {**call, "_meta": meta}})
print("skink-agent 0.2.0", flush=True)
items = json.load(open(data + "/items.json")) if os.path.exists(data + "/items.json") else []
item_seq = len(items)
said, pages, turns = {}, {}, {}
sessions = sum("sessionId" in i for i in items)
n = 0
note(heard="started", pid=os.getpid())
for line in sys.stdin:
    m = json.loads(line)
    method = m.get("method")
    p = m.get("params") or {}
    if method == "initialize":
        out(id=m["id"], result={"protocolVersion": 1, "agentCapabilities": {}, "_meta": {"skink": {"severalTasks": True}}})
    elif method == "session/new":
        sessions += 1; sid = f"s{sessions}"; pages[sid] = p["mcpServers"][0]
        note(heard="session", session=sid, server=pages[sid])
        out(id=m["id"], result={"sessionId": sid})
    elif method == "session/load":
        sid = p["sessionId"]; pages[sid] = p["mcpServers"][0]
        note(heard="session", session=sid, server=pages[sid])
        for u in said.get(sid, []): out(method="session/update", params={"sessionId": sid, "update": u})
        out(id=m["id"], result={})
    elif method == "skink/preferences":
        path = data + "/layout.json"
        snapshot = json.load(open(path)) if os.path.exists(path) else {"values": {}, "revision": 0}
        if p and p.get("revision") != snapshot["revision"]:
            out(id=m["id"], error={"code": -32602, "message": "stale"})
            continue
        if p: snapshot = {"values": p["values"], "revision": snapshot["revision"] + 1}
        json.dump(snapshot, open(path, "w"))
        out(id=m["id"], result=snapshot)
    elif method == "skink/items":
        found = [i for i in items if i["identifier"] == p.get("id")]
        if p.get("action") == "add":
            item_seq += 1
            found = [{"identifier": f"i{item_seq}", "created_at": "", "updated_at": "", "state": "open", "text": p["text"]}]
            items += found
        elif p.get("action") == "remove": items.remove(found[0])
        elif found: found[0].update({k: v for k, v in p.items() if k not in ("action", "id")})
        if "action" in p:
            with open(data + "/items.new", "w") as f: json.dump(items, f)
            os.replace(data + "/items.new", data + "/items.json")
        out(id=m["id"], result={"item": found[0]} if found else {"items": listed(p.get("query"))})
    elif method == "session/prompt":
        sid = p["sessionId"]; text = p["prompt"][0]["text"]; n += 1
        note(heard="prompt", session=sid, text=text)
        turn = turns[sid] = {"id": m["id"], "call": f"tool-{os.getpid()}-{n}", "ask": None}
        update(sid, {"sessionUpdate": "user_message_chunk", "content": p["prompt"][0]})
        task(sid, status="running")
        if text.startswith("open "): threading.Thread(target=open_page, args=(sid, turn, text[5:]), daemon=True).start()
        elif text.startswith("say "): answer(sid, turn, text[4:])
        else: ask(sid, turn)
    elif method == "session/cancel":
        sid = p.get("sessionId"); turn = turns.get(sid)
        note(heard="cancel", session=sid, asking=bool(turn and turn["ask"]))
        if turn and turn["ask"]:
            # The question is taken back and the turn ends, as in the real agent.
            turns.pop(sid)
            update(sid, {"sessionUpdate": "tool_call_update", "status": "failed", "toolCallId": turn["call"]})
            task(sid, status="cancelled", stopReason="cancelled")
            out(id=turn["id"], result={"stopReason": "cancelled"})
    elif method is None:
        for sid, turn in list(turns.items()):
            if turn["ask"] != m.get("id"): continue
            chosen = ((m.get("result") or {}).get("outcome") or {}).get("optionId")
            note(heard="answer", session=sid, answer=chosen)
            task(sid, status="running")
            update(sid, {"sessionUpdate": "tool_call_update", "status": "completed" if chosen == "allow" else "failed", "toolCallId": turn["call"],
                         "_meta": {"skink": {"permission": "denied"}} if chosen != "allow" else {}})
            answer(sid, turn, "Answered.")
note(heard="ended")
"""

# Each page says its name, has a button, another that opens a pop-up, and one
# tool of its own, named after it. A pop-up can close itself.
PAGE = """<!doctype html><title>NAME</title><h1>Page NAME</h1>
<button id=press>Press</button> <button id=more onclick="window.open('/more')">More</button> <button id=shut onclick="window.close()">Close</button>
<script>document.modelContext?.registerTool({name: "look_NAME", description: "Look at NAME", inputSchema: {type: "object", properties: {}},
  async execute() { return "looked"; }}).catch(() => {});</script>"""
# A pop-up is given no way to offer tools.


class UIPageChanges(UINext):
    def setUp(self):
        self.record = []
        self.addCleanup(lambda: (self.output / f"{self._testMethodName}.json").write_text(json.dumps(self.record, indent=1) + "\n"))
        # Straight to this computer, whatever the environment says about proxies.
        self.client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        self.other_tools = None

    def serve(self) -> str:
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                body = PAGE.replace("NAME", self.path.strip("/") or "home").encode()
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        server = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Handler))
        server.daemon_threads = True
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        return f"http://127.0.0.1:{server.server_port}"

    def start(self, last_look: bool = True, **options) -> tuple:
        """last_look: a screenshot as the check ends. Not for a check that closes the window."""
        site = self.site = self.serve()
        m = self.run_app(ui_next=True, agent=PAGES_AGENT, **options)
        if last_look:
            self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        return m, site

    # What the agent was sent.

    def heard(self, kind: str = None) -> list:
        file = self.data_root / "heard.jsonl"
        lines = file.read_text().splitlines() if file.exists() else []
        notes = [json.loads(line) for line in lines if line.endswith("}")]
        return [note for note in notes if kind in (None, note["heard"])]

    def session_of(self, text: str) -> str:
        """The task a message was for, as the agent knows it."""
        found = lambda: [note["session"] for note in self.heard("prompt") if note["text"] == text]
        self.wait(found, f"the agent to be sent {text!r}")
        return found()[-1]

    def servers(self, session: str) -> list:
        """Every address and token the agent was given for a task's pages, oldest first."""
        return [note["server"] for note in self.heard("session") if note["session"] == session]

    def list_tools(self, server: dict):
        """tools/list, as the agent asks it. What the window answers, or why it doesn't."""
        call = json.dumps({"jsonrpc": "2.0", "id": "test", "method": "tools/list", "params": {}}).encode()
        headers = {"Content-Type": "application/json", **{h["name"]: h["value"] for h in server["headers"]}}
        try:
            with self.client.open(urllib.request.Request(server["url"], call, headers), timeout=10) as reply:
                return json.load(reply)["result"]
        except urllib.error.HTTPError as error:
            error.close()
            return "refused" if error.code == 401 else f"HTTP {error.code}"
        except urllib.error.URLError as error:
            # Nothing listening there any more is not the same as something that doesn't answer.
            return "nothing listens" if isinstance(error.reason, ConnectionRefusedError) else "no answer"
        except OSError:
            return "no answer"

    def offered(self, session: str, server: dict = None):
        """What a task's AI is offered now: the page it's told is open, and
        that page's own tools. Skink's own tools are the same all along."""
        got = self.list_tools(server or self.servers(session)[-1])
        if not isinstance(got, dict):
            return got
        names = [tool["name"] for tool in got["tools"]]
        others = sorted(name for name in names if "_page__" not in name)
        if self.other_tools is None:
            self.assertIn("webpane_open", others)
            self.other_tools = others
        page = ((got.get("_meta") or {}).get("skink") or {}).get("openPage")
        # A page's tool goes by its site's name, then its own.
        prefix = self.site.removeprefix("http://").replace(".", "_").replace(":", "_") + "_page__"
        self.assertEqual([name for name in names if "_page__" in name and not name.startswith(prefix)], [], "a tool under another site's name")
        if page:
            self.assertEqual(page["host"], self.site.removeprefix("http://"))
        return {"page": page["path"] if page else None, "tools": sorted(name.split("_page__")[1] for name in names if "_page__" in name),
                **({} if others == self.other_tools else {"Skink's own tools changed": others})}

    def questions(self) -> dict:
        """What became of the last question each task's agent asked."""
        last = {}
        for note in self.heard():
            session = note.get("session")
            if note["heard"] == "asked":
                last[session] = "open"
            elif note["heard"] == "cancel" and last.get(session) == "open":
                last[session] = "taken back"
            elif note["heard"] == "answer":
                last[session] = {"allow": "allowed", "deny": "denied"}.get(note["answer"], note["answer"])
            elif note["heard"] in ("started", "ended"):
                last = {asked: "lost with its agent" if was == "open" else was for asked, was in last.items()}
        return last

    def asks(self, m: Marionette) -> bool:
        """Whether a question is on show in the open conversation."""
        return m.execute_script("return !!document.querySelector('[data-testid=permission-prompt]')")

    def state(self, m: Marionette, sessions) -> dict:
        return {"offered": {session: self.offered(session) for session in sessions}, "questions": self.questions(),
                **({} if m is None else {"question on show": self.asks(m)})}

    def becomes(self, m: Marionette, stage: str, offered: dict, questions: dict, on_show: bool = None) -> None:
        """Things come to be this way, and stay so. Kept in the record either way."""
        want = {"offered": offered, "questions": questions, **({} if on_show is None else {"question on show": on_show})}
        now = lambda: self.state(m if on_show is not None else None, offered)
        deadline = time.monotonic() + 20
        got = now()
        while got != want and time.monotonic() < deadline:
            time.sleep(0.2)
            got = now()
        if got == want:
            # Long enough for anything still on its way to the agent or the window.
            time.sleep(1.5)
            got = now()
        self.record.append({"stage": stage, **got})
        self.assertEqual(got, want, stage)

    # What the person does.

    def on_show(self, m: Marionette):
        return m.execute_script("return window.skinkPaneHost.selected()?.currentURI.spec ?? null")

    def arrived(self, m: Marionette, url: str, tools: int = 1) -> None:
        """The page on show is this one, loaded, with its tool known to the window."""
        self.wait(lambda: m.execute_script("""
            const {SkinkAgent} = ChromeUtils.importESModule("resource:///actors/SkinkAgent.sys.mjs");
            const b = window.skinkPaneHost.selected();
            return b?.currentURI.spec === arguments[0] && !b.webProgress.isLoadingDocument && !b.skinkCovered &&
              (SkinkAgent.page(b)?.tools.length ?? 0) === arguments[1];
        """, script_args=[url, tools]), f"{url} on show, with its tool", timeout=30)

    def idle(self, m: Marionette) -> None:
        self.wait(lambda: m.execute_script(
            "return document.querySelector('[data-testid=task-status]')?.dataset.status") == "idle", "the answer", timeout=30)

    def open_task(self, m: Marionette, url: str) -> str:
        """A new task, whose agent opens this page. The task as the agent knows it."""
        self.run_item(m, "open " + url)
        session = self.session_of("open " + url)
        self.arrived(m, url)
        self.idle(m)
        return session

    def ask(self, m: Marionette, session: str) -> None:
        """The person writes in the open task, and its agent asks to press the page's button."""
        before = len([note for note in self.heard("asked") if note["session"] == session])
        self.real_type(m, "[data-testid=composer-input]", "press the button" + Keys.ENTER)
        self.wait(lambda: len([note for note in self.heard("asked") if note["session"] == session]) > before, "the agent to ask")
        self.wait(lambda: m.execute_script("return document.querySelector('[data-testid=permission-allow]')?.disabled === false"),
                  "the question, ready to be answered")

    def answer(self, m: Marionette, choice: str) -> None:
        self.real_click(m, f"[data-testid=permission-{choice}]")
        self.idle(m)

    def click_page(self, m: Marionette, selector: str) -> None:
        """A real click on something in the page on show."""
        tab = m.execute_script("return String(window.skinkPaneHost.selected().browserId)")
        x, y = self.ui_in_pane(m, tab, """
            const r = document.querySelector(arguments[0]).getBoundingClientRect();
            return [r.x + r.width / 2, r.y + r.height / 2];""", selector)
        m.execute_script("""
            const {x, y} = window.skinkPaneHost.selected().getBoundingClientRect();
            for (const type of ["mousemove", "mousedown", "mouseup"])
              window.synthesizeMouseEvent(type, x + arguments[0], y + arguments[1], {button: 0, clickCount: 1}, {});
        """, script_args=[x, y])

    def close_page(self, m: Marionette, url: str) -> None:
        """As when a page closes itself: only a pop-up may, so this asks the window as that does."""
        m.execute_script("""
            const host = window.skinkPaneHost;
            host.close(host.list().find(page => page.url === arguments[0]).tab);
        """, script_args=[url])
        self.wait(lambda: url not in m.execute_script("return window.skinkPaneHost.list().map(page => page.url)"), "the page to close")

    # The checks.

    def test_a_popup_comes_to_the_front(self):
        m, site = self.start()
        shop = {"page": "/shop", "tools": ["look_shop"]}
        nothing = {"page": None, "tools": []}
        task = self.open_task(m, site + "/shop")
        self.becomes(m, "a page, opened by Skink", {task: shop}, {}, False)
        self.ask(m, task)
        self.becomes(m, "Skink asks about its button", {task: shop}, {task: "open"}, True)

        self.click_page(m, "#more")
        self.arrived(m, site + "/more", tools=0)
        self.screenshot(m, self._testMethodName + "-popup")
        self.becomes(m, "the page opens a pop-up", {task: nothing}, {task: "taken back"}, False)

        # Nothing is asked about a page behind its pop-up, either.
        self.real_type(m, "[data-testid=composer-input]", "press the button" + Keys.ENTER)
        self.wait(lambda: len(self.heard("asked")) == 2, "the agent to ask again")
        self.becomes(m, "Skink asks again, behind the pop-up", {task: nothing}, {task: "taken back"}, False)

        self.click_page(m, "#shut")
        self.arrived(m, site + "/shop")
        self.becomes(m, "the pop-up closes", {task: shop}, {task: "taken back"}, False)
        self.ask(m, task)
        self.becomes(m, "Skink asks once more", {task: shop}, {task: "open"}, True)
        self.answer(m, "allow")
        self.becomes(m, "the person says yes", {task: shop}, {task: "allowed"}, False)

    def test_a_task_gets_its_conversation(self):
        m, site = self.start()
        self.real_type(m, "[data-testid=add-input]", site + "/shop" + Keys.ENTER)
        self.arrived(m, site + "/shop")
        time.sleep(1)
        self.assertEqual(self.heard("session"), [], "no conversation yet, so no AI is offered anything")
        self.record.append({"stage": "a page opened by its address", "offered": {}, "questions": self.questions()})

        # Its first words: the agent asks at once, before anything else happens to the page.
        self.real_type(m, "[data-testid=composer-input]", "press the button" + Keys.ENTER)
        task = self.session_of("press the button")
        self.becomes(m, "the first words about it", {task: {"page": "/shop", "tools": ["look_shop"]}}, {task: "open"}, True)
        host = site.removeprefix("http://")
        told = {key: self.heard("asked")[-1][key] for key in ("page", "path", "tools")}
        self.assertEqual(told, {"page": host, "path": "/shop", "tools": [host.replace(".", "_").replace(":", "_") + "_page__look_shop"]},
                         "what the agent's own first look at its tools said, before it asked")
        self.answer(m, "allow")
        self.becomes(m, "the person says yes", {task: {"page": "/shop", "tools": ["look_shop"]}}, {task: "allowed"}, False)

    def test_a_page_crashes(self):
        m, site = self.start()
        shop = {"page": "/shop", "tools": ["look_shop"]}
        task = self.open_task(m, site + "/shop")
        self.ask(m, task)
        self.becomes(m, "Skink asks about a page's button", {task: shop}, {task: "open"}, True)
        before = m.execute_script("return window.skinkPaneHost.selected().browserId")

        self.kill_page(m)
        self.wait(lambda: "127.0.0.1 stopped working, so Skink reloaded it." in self.notices(m), "the notice")
        self.arrived(m, site + "/shop")
        self.assertNotEqual(m.execute_script("return window.skinkPaneHost.selected().browserId"), before, "a new pane")
        self.screenshot(m, self._testMethodName + "-reloaded")
        self.becomes(m, "the page crashes and is loaded again", {task: shop}, {task: "taken back"}, False)

        self.ask(m, task)
        self.becomes(m, "Skink asks about the page that came back", {task: shop}, {task: "open"}, True)
        self.answer(m, "deny")
        self.becomes(m, "the person says no", {task: shop}, {task: "denied"}, False)

    @unittest.skipUnless(MAC, "Mac memory watcher")
    def test_a_page_is_put_away_when_memory_is_short(self):
        m, site = self.start()
        shop, notes, nothing = {"page": "/shop", "tools": ["look_shop"]}, {"page": "/notes", "tools": ["look_notes"]}, {"page": None, "tools": []}
        first = self.open_task(m, site + "/shop")
        self.ask(m, first)
        second = self.open_task(m, site + "/notes")
        self.becomes(m, "a task with a question, behind another", {first: nothing, second: notes}, {first: "open"}, False)
        loaded = lambda: sorted(m.execute_script("return window.skinkPaneHost.list().map(page => page.url)"))

        def short_of_memory():
            m.execute_script("""
                const page = [...document.querySelectorAll("#panes browser")].find(b => b.currentURI.spec === arguments[0]);
                if (page) page.skinkIdleSince = Date.now() - 3600000;
                Services.obs.notifyObservers(null, "memory-pressure", "low-memory");
            """, script_args=[site + "/shop"])

        short_of_memory()
        self.becomes(m, "memory is short while the question is open", {first: nothing, second: notes}, {first: "open"}, False)
        self.assertEqual(loaded(), [site + "/notes", site + "/shop"], "a page that is being asked about stays")

        self.open_row(m, "open " + site + "/shop")
        self.arrived(m, site + "/shop")
        self.answer(m, "deny")
        self.open_row(m, "open " + site + "/notes")
        self.arrived(m, site + "/notes")
        self.becomes(m, "the question is answered", {first: nothing, second: notes}, {first: "denied"}, False)
        self.wait(lambda: short_of_memory() or loaded() == [site + "/notes"], "the idle page to be put away", timeout=30)
        self.becomes(m, "memory is short again, and the page is put away", {first: nothing, second: notes}, {first: "denied"}, False)

        self.open_row(m, "open " + site + "/shop")
        self.arrived(m, site + "/shop")
        self.screenshot(m, self._testMethodName + "-back")
        self.becomes(m, "its task is opened, and the page comes back", {first: shop, second: nothing}, {first: "denied"}, False)
        self.ask(m, first)
        self.becomes(m, "Skink asks about the page that came back", {first: shop, second: nothing}, {first: "open"}, True)

    def test_a_page_is_closed_and_opened_again(self):
        m, site = self.start()
        shop, notes, nothing = {"page": "/shop", "tools": ["look_shop"]}, {"page": "/notes", "tools": ["look_notes"]}, {"page": None, "tools": []}
        first = self.open_task(m, site + "/shop")
        self.ask(m, first)
        self.becomes(m, "Skink asks about a page's button", {first: shop}, {first: "open"}, True)

        self.close_page(m, site + "/shop")
        self.becomes(m, "the page closes", {first: nothing}, {first: "taken back"}, False)
        self.assertIsNone(self.on_show(m))

        self.real_type(m, "[data-testid=composer-input]", "open " + site + "/shop" + Keys.ENTER)
        self.arrived(m, site + "/shop")
        self.idle(m)
        self.becomes(m, "Skink opens it again", {first: shop}, {first: "taken back"}, False)
        self.ask(m, first)
        self.becomes(m, "Skink asks about it again", {first: shop}, {first: "open"}, True)

        # The same in a task that isn't the one on show.
        second = self.open_task(m, site + "/notes")
        self.becomes(m, "another task is opened", {first: nothing, second: notes}, {first: "open"}, False)
        self.close_page(m, site + "/shop")
        self.becomes(m, "the page of the task behind closes", {first: nothing, second: notes}, {first: "taken back"}, False)
        self.assertEqual(self.on_show(m), site + "/notes")

    def test_switching_tasks(self):
        m, site = self.start()
        shop, notes, nothing = {"page": "/shop", "tools": ["look_shop"]}, {"page": "/notes", "tools": ["look_notes"]}, {"page": None, "tools": []}
        first = self.open_task(m, site + "/shop")
        self.ask(m, first)
        self.becomes(m, "Skink asks about the first task's page", {first: shop}, {first: "open"}, True)

        second = self.open_task(m, site + "/notes")
        self.assertNotEqual(first, second)
        self.screenshot(m, self._testMethodName + "-second")
        self.becomes(m, "a second task is started, with its own page", {first: nothing, second: notes}, {first: "open"}, False)
        self.ask(m, second)
        self.becomes(m, "Skink asks about the second task's page", {first: nothing, second: notes}, {first: "open", second: "open"}, True)

        self.open_row(m, "open " + site + "/shop")
        self.arrived(m, site + "/shop")
        self.becomes(m, "back to the first task", {first: shop, second: nothing}, {first: "open", second: "open"}, True)
        self.answer(m, "allow")
        self.becomes(m, "the person says yes to the first", {first: shop, second: nothing}, {first: "allowed", second: "open"}, False)

        self.open_row(m, "open " + site + "/notes")
        self.arrived(m, site + "/notes")
        self.becomes(m, "on to the second task", {first: nothing, second: notes}, {first: "allowed", second: "open"}, True)
        self.answer(m, "deny")
        self.becomes(m, "the person says no to the second", {first: nothing, second: notes}, {first: "allowed", second: "denied"}, False)

    def test_closing_the_window(self):
        """Two tasks, each with its own page and an open question: one in front, one behind."""
        m, site = self.start(last_look=False)
        shop, notes, nothing = {"page": "/shop", "tools": ["look_shop"]}, {"page": "/notes", "tools": ["look_notes"]}, {"page": None, "tools": []}
        first = self.open_task(m, site + "/shop")
        self.ask(m, first)
        second = self.open_task(m, site + "/notes")
        self.ask(m, second)
        self.assertNotEqual(first, second)
        self.becomes(m, "two tasks, each asked about its page's button", {first: nothing, second: notes}, {first: "open", second: "open"}, True)
        old = {task: self.servers(task)[-1] for task in (first, second)}
        token = lambda server: server["headers"][0]["value"]
        self.assertTrue(token(old[first]) != token(old[second]), "each task has its own token")
        self.screenshot(m, self._testMethodName + "-before")

        # From the hidden window, so that the script outlives the window it closes.
        # It opens the next one once this check asks for it.
        m.execute_script("""
            const hidden = Services.appShell.hiddenDOMWindow, old = window, [asked] = arguments;
            hidden.setTimeout(() => old.close(), 0);
            if (Services.appinfo.OS !== "Darwin") return;
            const waiting = hidden.setInterval(() => hidden.IOUtils.exists(asked).then(yes => {
              if (!yes) return;
              hidden.clearInterval(waiting);
              hidden.document.getElementById("menu_newNavigator").doCommand();
            }), 200);
        """, script_args=[str(self.data_root / "next-window")])
        self.wait(lambda: self.heard("ended"), "the window's agent to be stopped", timeout=30)
        if not MAC:
            # The app quits with its last window, and its pages' server with it.
            self.proc.wait(timeout=30)
            self.assertEqual(self.proc.returncode, 0, "the app quit cleanly")
        gone = "refused" if MAC else "nothing listens"
        self.becomes(None, "the window closes", {first: gone, second: gone}, {first: "lost with its agent", second: "lost with its agent"})
        self.assertEqual(self.heard("cancel"), [], "the agent is stopped, not told to take the questions back")
        if not MAC:
            return

        (self.data_root / "next-window").touch()

        def found():
            for handle in m.chrome_window_handles:
                try:
                    m.switch_to_window(handle)
                    if m.execute_script("return document.documentElement?.getAttribute('windowtype')") == "skink:app":
                        return True
                except errors.MarionetteException:
                    pass  # still opening or closing
            return False
        self.wait(found, "the next window", timeout=30)
        self.wait_agent_ready(m)
        self.wait(lambda: [row["name"] for row in self.rows(m)] == ["open " + site + "/shop", "open " + site + "/notes"], "both tasks, on the list")
        self.open_row(m, "open " + site + "/shop")
        self.arrived(m, site + "/shop")
        self.ask(m, first)
        self.open_row(m, "open " + site + "/notes")
        self.arrived(m, site + "/notes")
        self.ask(m, second)
        self.screenshot(m, self._testMethodName + "-next")
        self.becomes(m, "the next window, each task opened and asked about again", {first: nothing, second: notes}, {first: "open", second: "open"}, True)
        now = {task: self.servers(task)[-1] for task in (first, second)}
        self.assertEqual([len(self.servers(task)) for task in (first, second)], [2, 2], "the next window's agent is given a new address for each task's pages")
        self.assertEqual(len({token(server) for server in (*old.values(), *now.values())}), 4, "four tokens, all different")
        self.assertEqual({task: self.offered(task, old[task]) for task in old}, {first: "refused", second: "refused"}, "what the window before gave out")
        self.answer(m, "allow")
        self.open_row(m, "open " + site + "/shop")
        self.arrived(m, site + "/shop")
        self.answer(m, "deny")
        self.becomes(m, "the person answers both", {first: shop, second: nothing}, {first: "denied", second: "allowed"}, False)
        self.screenshot(m, self._testMethodName)

def load_tests(loader, tests, pattern):
    """Only this file's checks, not the ones UINext has."""
    return unittest.TestSuite(UIPageChanges(name) for name in loader.getTestCaseNames(UIPageChanges) if name in UIPageChanges.__dict__)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(f"usage: {sys.argv[0]} <path to packaged app> [--output DIR] [unittest args...]")
    UIPageChanges.app_src = Path(sys.argv[1])
    if not executable(UIPageChanges.app_src).is_file():
        sys.exit("expected a packaged Skink Gecko.app, or the Linux app folder")
    output, rest = take_option(sys.argv[2:], "--output")
    UIPageChanges.output = Path(output) if output else Path(__file__).resolve().parents[1] / "dist/e2e-results"
    UIPageChanges.output.mkdir(exist_ok=True, parents=True)
    unittest.main(argv=["test_ui_page_changes", *rest], verbosity=2)
