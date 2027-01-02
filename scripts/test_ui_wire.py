"""Rendered check of what the new window (skink.ui.next) sends the agent.

Same app, helpers and arguments as test_ui_next.py; needs no model. A stand-in
agent writes down how it was started and every line it's sent. Each check does
one thing in the window as a person would, and compares what the agent was
sent from then on with a recorded file, field by field:

- test_what_the_agent_is_started_with: its arguments and environment, and what
  the window asks before anyone has typed.
- test_a_new_task: typed into the list's box and sent.
- test_a_suggestion_taken: a task the agent offered, which nobody typed.
- test_another_message: a second message in a task's conversation.
- test_a_yes_and_a_no_to_a_question: Allow, and Deny, on a question the agent asks.
- test_words_written_back_to_a_question: a message written instead of an answer.
- test_try_again: after a turn that failed.
- test_stop: while a turn runs.
- test_which_ai: a task sent while Otari is the AI, and one after this
  computer's is chosen again.
- test_signing_out: of Otari, after a task used it.

Four more need no app. They check the comparison itself: that a message for
another task, an answer to another question and an ID nobody gave out are each
told apart, and that a field is compared by its kind as well as its value.

The recorded files are in ui/src/agent/fixtures/window-sends/, one for each
thing done: one JSON message on a line, as the agent got it, except that what
changes from run to run is replaced by a name for it. The stand-in makes up a
new ID each time, and the same ID always gets the same name, so a message
about the wrong task or the wrong question doesn't compare equal. A value of
that kind the check has no name for fails it.

What is typed and not yet sent (skink/drafts) is saved every half second, so
how many of those messages there are depends on timing. They aren't in the
recorded files: the check only looks at their shape.

After a change to what the window sends, on purpose, record the files again
and read the difference:

  scripts/slot.sh tool -- ./mach python "$PWD/scripts/test_ui_wire.py" \\
      "<path>/Skink Gecko.app" [--output DIR] [--record] [unittest args...]
"""

import json
import re
import shutil
import sys
import unittest
from collections import Counter
from pathlib import Path

from marionette_driver.keys import Keys
from marionette_driver.marionette import Marionette

from test_ui_next import UINext, executable, take_option

RECORDED = Path(__file__).resolve().parents[1] / "ui/src/agent/fixtures/window-sends"

# Answers as skink-agent does, as far as the window can tell, and does what a
# task's first word says:
#   say <words>   answers with the words
#   ask <words>   asks for permission, and ends once that's answered
#   fail <words>  the turn fails
#   hold <words>  goes on until it's stopped
# Every ID it gives out is new each time it starts.
WIRE_AGENT = r'''#!PYTHON -u
import json, os, sys, uuid
data = "DATA"
log = open(data + "/wire.jsonl", "a", buffering=1)
def note(**what): log.write(json.dumps(what) + "\n")
def out(**m):
    note(sent=m)
    print(json.dumps({"jsonrpc": "2.0", **m}), flush=True)
def new(kind): return kind + "-" + uuid.uuid4().hex
note(start={"arguments": sys.argv[1:], "environment": dict(os.environ)})
print("skink-agent 0.2.0", flush=True)
items = []
# What the agent offers to do, if the test wrote any down.
offers = [{"identifier": new("offer"), "source": "first_day", "created_at": "", **offer}
          for offer in (json.load(open(data + "/suggestions")) if os.path.exists(data + "/suggestions") else [])]
said = {}
turns = {}
asked = {}
unsent = {"new": "", "items": {}}
layout = {"values": {}, "revision": 0}
def update(sid, u):
    said.setdefault(sid, []).append(u)
    out(method="session/update", params={"sessionId": sid, "update": u})
def task(sid, **t):
    for i in items:
        if i.get("sessionId") == sid: i["status"] = t["status"]
    out(method="_skink/task", params={"sessionId": sid, "task": {"identifier": "t", **t}})
def end(sid, status, reason):
    turn = turns.pop(sid)
    task(sid, status=status, stopReason=reason)
    out(id=turn["id"], result={"stopReason": reason})
for line in sys.stdin:
    note(got=line.rstrip("\n"))
    m = json.loads(line)
    method = m.get("method")
    p = m.get("params") or {}
    if method == "initialize":
        several = ((p.get("_meta") or {}).get("skink") or {}).get("severalTasks") is True
        body = {"protocolVersion": 1, "agentInfo": {"name": "native", "version": "0.2.0"},
                "agentCapabilities": {"loadSession": True, "mcpCapabilities": {"http": True},
                                      "sessionCapabilities": {"list": {}, "delete": {}, "close": {}}}}
        if several: body["_meta"] = {"skink": {"severalTasks": True, "stopReason": True}}
        out(id=m["id"], result=body)
    elif method == "session/new":
        out(id=m["id"], result={"sessionId": new("chat")})
    elif method == "session/load":
        for u in said.get(p["sessionId"], []): out(method="session/update", params={"sessionId": p["sessionId"], "update": u})
        out(id=m["id"], result={})
    elif method == "skink/preferences":
        if p and p.get("revision") != layout["revision"]:
            out(id=m["id"], error={"code": -32602, "message": "stale"})
            continue
        if p: layout = {"values": p["values"], "revision": layout["revision"] + 1}
        out(id=m["id"], result=layout)
    elif method == "skink/drafts":
        if p and "id" in p: unsent["items"][p["id"]] = p["text"]
        elif p: unsent["new"] = p["text"]
        out(id=m["id"], result=unsent if not p else {})
    elif method == "skink/suggestions":
        taken = [o for o in offers if o["identifier"] == p.get("id")]
        if taken: offers.remove(taken[0])
        if p.get("action") == "accept":
            items.append({"identifier": new("item"), "created_at": "", "updated_at": "", "state": "open", "text": taken[0]["text"]})
            out(id=m["id"], result={"item": items[-1]})
        else: out(id=m["id"], result={} if taken else {"suggestions": offers[:3]})
    elif method == "skink/items":
        found = [i for i in items if i["identifier"] == p.get("id")]
        if p.get("action") == "add":
            found = [{"identifier": new("item"), "created_at": "", "updated_at": "", "state": "open",
                      **{k: v for k, v in p.items() if k != "action"}}]
            items += found
        elif p.get("action") == "remove": items.remove(found[0])
        elif found: found[0].update({k: v for k, v in p.items() if k not in ("action", "id")})
        if found: out(id=m["id"], result={"item": found[0]})
        else: out(id=m["id"], result={"items": [i for i in items if (i["state"] == "archived") == (p.get("archived") is True)]})
    elif method in ("session/prompt", "_skink/prompt"):
        sid = p["sessionId"]
        text = p["prompt"][0]["text"]
        does, _, words = text.partition(" ")
        turns[sid] = {"id": m["id"]}
        update(sid, {"sessionUpdate": "user_message_chunk", "content": p["prompt"][0]})
        task(sid, status="running")
        if does == "say":
            update(sid, {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": words}})
            for i in items:
                if i.get("sessionId") == sid: i["result"] = words
            end(sid, "idle", "end_turn")
        elif does == "fail":
            del turns[sid]
            task(sid, status="failed")
            out(id=m["id"], error={"code": -32603, "message": "Unsupported or failed agent request", "data": {"reason": "turn_failed"}})
        elif does == "ask":
            call, question, title = new("call"), new("question"), "pages__a_b_page__search"
            turns[sid]["call"] = call
            asked[question] = sid
            update(sid, {"sessionUpdate": "tool_call", "kind": "other", "status": "pending", "title": title, "toolCallId": call, "rawInput": {"q": "x"}})
            task(sid, status="waiting", waiting={"requestId": question, "title": title, "toolCallId": call})
            out(id=question, method="session/request_permission", params={"sessionId": sid, "options": [
                {"kind": "allow_once", "name": "Allow once", "optionId": "allow"}, {"kind": "reject_once", "name": "Deny", "optionId": "deny"}],
                "toolCall": {"kind": "other", "status": "pending", "title": title, "toolCallId": call, "rawInput": {"q": "x"}}})
    elif method == "session/cancel":
        sid = p["sessionId"]
        if sid not in turns: continue
        call = turns[sid].get("call")
        if call:
            for question in [q for q, s in asked.items() if s == sid]: del asked[question]
            update(sid, {"sessionUpdate": "tool_call_update", "status": "failed", "toolCallId": call, "_meta": {"skink": {"permission": "cancelled"}}})
        end(sid, "cancelled", "cancelled")
    elif method == "_skink/leave":
        out(id=m["id"], result={})
    elif method == "_skink/memory" and p.get("action") == "site_search_list":
        out(id=m["id"], result={"sites": [], "more": False})
    elif method is None and m.get("id") in asked:
        sid = asked.pop(m["id"])
        result = m.get("result") or {}
        yes = (result.get("outcome") or {}).get("optionId") == "allow"
        answer = "replied" if result.get("_meta") else "allowed" if yes else "denied"
        task(sid, status="running")
        update(sid, {"sessionUpdate": "tool_call_update", "status": "completed" if yes else "failed", "toolCallId": turns[sid]["call"],
                     "_meta": {"skink": {"permission": answer}}})
        if answer != "replied": update(sid, {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": answer}})
        end(sid, "idle", "end_turn")
    elif method is not None and "id" in m:
        out(id=m["id"], error={"code": -32601, "message": "Unsupported or failed agent request"})
'''

# What only changes from run to run looks like one of these. Anything left
# that does, after the names are in, has no name yet.
CHANGES = [
    ("an ID", re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32}", re.I)),
    ("a port", re.compile(r"(127\.0\.0\.1|localhost):\d+")),
    ("a folder", re.compile(r"/(var|private|tmp|Users|home)/|[A-Z]:\\\\")),
    ("a time", re.compile(r"\d{4}-\d\d-\d\d[T ]\d\d:\d\d|\b1[6-9]\d{8,11}\b")),
]
UUID = r"\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?"
# The window's own address for the agent to reach pages at, and its key.
PAGES = re.compile(r"^http://127\.0\.0\.1:(\d+)/")
BEARER = re.compile(r"^Bearer (.+)$")
# Python and macOS put these there themselves: the window didn't.
NOT_THE_WINDOWS = {"LC_CTYPE", "__CF_USER_TEXT_ENCODING"}


def shown(value) -> str:
    return json.dumps(value, sort_keys=True, ensure_ascii=False)


def unnamed(message) -> "str | None":
    """What in a message would still change from run to run, if anything."""
    text = shown(message)
    return next((f"{kind} that the check has no name for, in {text}" for kind, looks in CHANGES if looks.search(text)), None)


def named(message) -> str:
    """A message, for a person to find it by."""
    if "start" in message:
        return "how the agent is started"
    if "method" in message:
        action = (message.get("params") or {}).get("action")
        return message["method"] + (f" ({action})" if action else "")
    return f"the answer to {message.get('id')}"


def differences(recorded, sent, at=""):
    """Every field that isn't what was recorded, by its place in the message."""
    if isinstance(recorded, dict) and isinstance(sent, dict):
        for key in sorted(recorded.keys() | sent.keys()):
            where = f"{at}.{key}" if at else key
            if key not in sent:
                yield f"{where}: recorded {shown(recorded[key])}, not sent"
            elif key not in recorded:
                yield f"{where}: sent {shown(sent[key])}, not recorded"
            else:
                yield from differences(recorded[key], sent[key], where)
    elif isinstance(recorded, list) and isinstance(sent, list) and len(recorded) == len(sent):
        for n, (one, other) in enumerate(zip(recorded, sent)):
            yield from differences(one, other, f"{at}[{n}]")
    # True is 1 to Python, and not to the agent.
    elif recorded != sent or type(recorded) is not type(sent):
        yield f"{at}: recorded {shown(recorded)}, sent {shown(sent)}"


def compared(recorded: list, sent: list) -> list:
    """What differs between two lists of messages, in words."""
    wrong = []
    for n in range(max(len(recorded), len(sent))):
        if n >= len(sent):
            wrong.append(f"message {n + 1}: recorded {named(recorded[n])}, nothing sent")
        elif n >= len(recorded):
            wrong.append(f"message {n + 1}: sent {named(sent[n])} {shown(sent[n])}, nothing recorded")
        else:
            wrong += [f"message {n + 1}, {named(recorded[n])}: {difference}" for difference in differences(recorded[n], sent[n])]
    return wrong


class Names:
    """Gives what changes from run to run a name that doesn't. The same value
    always gets the same name, and a new one of its kind the next number."""

    def __init__(self, known: dict):
        # Longest first: one folder is inside the other.
        self.parts = sorted(known.items(), key=lambda pair: -len(pair[0]))
        self.whole = {}
        self.count = Counter()
        self.ids = set()

    def name(self, kind: str, value) -> str:
        if value not in self.whole:
            self.count[kind] += 1
            self.whole[value] = f"<{kind} {self.count[kind]}>"
        return self.whole[value]

    def learn(self, sent: dict) -> None:
        """From what the agent said: the IDs it gave out, in the order it did."""
        result = sent.get("result") if isinstance(sent.get("result"), dict) else {}
        if "sessionId" in result:
            self.name("chat", result["sessionId"])
        for offer in result.get("suggestions") or []:
            self.name("suggestion", offer["identifier"])
        for item in [result.get("item"), *(result.get("items") or [])]:
            if isinstance(item, dict) and "identifier" in item:
                self.name("task", item["identifier"])
        if sent.get("method") == "session/request_permission":
            self.name("question", sent["id"])
            self.name("call", sent["params"]["toolCall"]["toolCallId"])

    def put(self, value):
        if isinstance(value, dict):
            return {key: self.put(one) for key, one in value.items()}
        if isinstance(value, list):
            return [self.put(one) for one in value]
        if not isinstance(value, str):
            return value
        if value in self.whole:
            return self.whole[value]
        for part, name in self.parts:
            value = value.replace(part, name)
        return value

    def pages(self, server: dict) -> None:
        """Where the window lets the agent reach a task's pages, and the key
        to it. Only there: the same port or key anywhere else has no name."""
        if port := PAGES.match(server.get("url", "")):
            server["url"] = server["url"].replace(port[0], f"http://127.0.0.1:{self.name('pages port', port[1])}/", 1)
        for header in server.get("headers", []):
            if header.get("name") == "Authorization" and (key := BEARER.match(header.get("value", ""))):
                header["value"] = "Bearer " + self.name("pages key", key[1])

    def message(self, case: unittest.TestCase, got: str) -> dict:
        """One line the agent got, with the names in."""
        message = json.loads(got)
        case.assertIsInstance(message, dict, got)
        case.assertEqual(message.get("jsonrpc"), "2.0", got)
        if "method" in message and "id" in message:
            # The window's own number for a request. Each is used once.
            number = message["id"]
            case.assertNotIn(shown(number), self.ids, f"the window used a request's number twice: {got}")
            self.ids.add(shown(number))
            made = isinstance(number, str) and re.fullmatch(f"([a-z-]+-){UUID}", number, re.I)
            case.assertTrue(made or number == "skink-memory-start" or type(number) is int,
                            f"a request's number of a kind the check doesn't know: {got}")
            # One the window made up keeps its first part, which says what it's for.
            message["id"] = made[1] + "<new>" if made else number if isinstance(number, str) else "<number>"
        if message.get("method") in ("session/new", "session/load"):
            for server in message["params"].get("mcpServers", []):
                self.pages(server)
        return self.put(message)


class UIWire(UINext):
    record = False

    def start(self, **options) -> Marionette:
        self.typed, self.taken, self.seen = [], 0, []
        m = self.run_app(ui_next=True, agent=WIRE_AGENT, **options)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.addCleanup(self.keep_log)
        self.wait_agent_ready(m)
        # The last is where launch() says searches go: nowhere.
        self.names = Names({str(self.data_root): "<data>", str(self.root): "<root>", "http://127.0.0.1:9/": "http://<nowhere>/"})
        self.quiet()
        return m

    def keep_log(self) -> None:
        """Everything the stand-in wrote down, beside the screenshots."""
        log = self.data_root / "wire.jsonl"
        if log.exists():
            shutil.copy(log, self.output / f"{self._testMethodName}.wire.jsonl")

    def log(self) -> list:
        """What the stand-in has written down so far: how it was started,
        each line it got, and each message it sent."""
        path = self.data_root / "wire.jsonl"
        lines = path.read_text().split("\n")[:-1] if path.exists() else []  # the last one may be half written
        return [json.loads(line) for line in lines]

    def got(self, since=0) -> list:
        """Each message the agent got, as it came."""
        return [json.loads(entry["got"]) for entry in self.log()[since:] if "got" in entry]

    def quiet(self) -> None:
        """Nothing more comes for two seconds: longer than the window waits
        before it saves what's in a box."""
        self.settled(lambda: len(self.log()), "the window to have nothing more for the agent", timeout=30, still=20)

    def from_here(self) -> None:
        self.quiet()
        self.since = len(self.log())

    def type(self, m: Marionette, box: str, words: str) -> None:
        self.typed.append(words)
        self.real_type(m, box, words + Keys.ENTER)

    def new_task(self, m: Marionette, words: str) -> None:
        self.typed.append(words)
        self.run_item(m, words)

    def sent(self, m: Marionette, wanted, label: str, timeout=30) -> dict:
        """Waits until the agent has got a message like this since from_here(),
        and returns it. Never a guess from what the window shows."""
        found = lambda: next((message for message in self.got(self.since) if wanted(message)), None)
        self.wait(found, label, timeout)
        return found()

    def task_status(self, m: Marionette) -> str:
        return m.execute_script("return document.querySelector('[data-testid=task-status]')?.dataset.status ?? null")

    def answered(self, m: Marionette, words: str) -> None:
        """The open task's last answer is these words, and it's done."""
        self.wait(lambda: self.task_status(m) == "idle" and m.execute_script("""
            return [...document.querySelectorAll("[data-testid=turn-text]")].at(-1)?.textContent.trim() ?? null""") == words,
            f"the answer {words!r}")

    def take_in(self) -> list:
        """Every message the agent has got, with the names in, and where it is
        in the log. All of them, whatever is being checked: a name is for the
        whole run, and so is the rule that a request's number is used once."""
        log = self.log()
        for at, entry in enumerate(log[self.taken:], self.taken):
            if "sent" in entry:
                self.names.learn(entry["sent"])
            elif "start" in entry:
                environment = {name: value for name, value in entry["start"]["environment"].items() if name not in NOT_THE_WINDOWS}
                self.seen.append((at, self.names.put({"start": {**entry["start"], "environment": environment}})))
            else:
                self.seen.append((at, self.names.message(self, entry["got"])))
        self.taken = len(log)
        return self.seen

    def check(self, name: str) -> None:
        """Everything the agent got since from_here() is what was recorded
        under this name."""
        self.quiet()
        sent, drafts = [], []
        for at, message in self.take_in():
            if at >= self.since:
                # Asking what was left in the boxes has nothing to do with timing.
                (drafts if message.get("method") == "skink/drafts" and message.get("params") else sent).append(message)
        self.since = self.taken
        for message in drafts:
            self.check_unsent(message)
        for message in sent:
            self.assertIsNone(unnamed(message))
        text = "".join(shown(message) + "\n" for message in sent)
        (self.output / f"{self._testMethodName}.{name}.jsonl").write_text(text)
        path = RECORDED / f"{name}.jsonl"
        if self.record:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text)
            return
        self.assertTrue(path.exists(), f"nothing is recorded for {name!r}: run with --record, and read what it writes")
        recorded = [json.loads(line) for line in path.read_text().splitlines()]
        wrong = compared(recorded, sent)
        self.assertFalse(wrong, f"what the window sent the agent isn't what's recorded in {path.name}:\n  " + "\n  ".join(wrong))

    def check_unsent(self, message: dict) -> None:
        """Words in a box, saved before they're sent: some start of what was
        typed, or nothing once it's gone."""
        params = message["params"]
        self.assertEqual(message.keys(), {"jsonrpc", "id", "method", "params"}, message)
        self.assertIn(set(params), ({"action", "text"}, {"action", "text", "id"}), message)
        self.assertEqual(params["action"], "set", message)
        self.assertTrue(any(words.startswith(params["text"]) for words in ["", *self.typed]), f"{message} has words nobody typed")
        if "id" in params:
            self.assertRegex(params["id"], r"^<task \d+>$", f"{message} is for no task the agent knows")

    # What a person does, and what the agent is sent for it.

    def test_what_the_agent_is_started_with(self):
        self.since = 0
        self.start()
        self.check("start")

    def test_a_new_task(self):
        m = self.start()
        self.from_here()
        self.new_task(m, "say birch")
        self.answered(m, "birch")
        self.check("new-task")

    def test_a_suggestion_taken(self):
        """Words the person didn't type: the agent offered them."""
        m = self.start(files={"suggestions": [{"text": "say maple"}]})
        offer = "[data-testid=suggestion-accept]"
        self.wait(lambda: m.execute_script("return !!document.querySelector(arguments[0])", script_args=[offer]), "the suggestion")
        self.from_here()
        self.real_click(m, offer)
        prompt = self.sent(m, lambda message: message.get("method") == "session/prompt", "the suggestion to reach the agent")
        self.wait(lambda: any(entry.get("sent", {}).get("id") == prompt["id"] for entry in self.log()), "the agent to answer it")
        self.check("suggestion")

    def test_another_message(self):
        m = self.start()
        self.new_task(m, "say birch")
        self.answered(m, "birch")
        self.from_here()
        self.type(m, "[data-testid=composer-input]", "say oak")
        self.answered(m, "oak")
        self.check("another-message")

    def asked(self, m: Marionette, button: str) -> str:
        """Waits for the agent's question, and for a button that takes a press."""
        button = f"[data-testid=permission-{button}]"
        self.wait(lambda: m.execute_script("return document.querySelector(arguments[0])?.disabled === false", script_args=[button]), "the question")
        return button

    def test_a_yes_and_a_no_to_a_question(self):
        m = self.start()
        for button, answer, words in (("allow", "allowed", "ask for the key"), ("deny", "denied", "ask for the door")):
            with self.subTest(button):
                self.new_task(m, words)
                press = self.asked(m, button)
                self.from_here()
                self.real_click(m, press)
                self.sent(m, lambda message: "method" not in message, "the answer to reach the agent")
                self.check(button)
                # The stand-in says which answer it got, so the window shows it.
                self.answered(m, answer)

    def test_words_written_back_to_a_question(self):
        m = self.start()
        self.new_task(m, "ask which one")
        self.asked(m, "allow")
        self.from_here()
        self.type(m, "[data-testid=composer-input]", "say the blue one")
        self.sent(m, lambda message: "method" not in message, "the question to be closed")
        self.answered(m, "the blue one")
        self.check("written-back")

    def test_try_again(self):
        m = self.start()
        self.new_task(m, "fail at this")
        again = "[data-testid=conversation] [data-testid=item-run]"
        self.wait(lambda: m.execute_script("return document.querySelector(arguments[0])?.textContent", script_args=[again]) == "Try again", "Try again")
        self.from_here()
        self.real_click(m, again)
        self.sent(m, lambda message: message.get("method") == "session/prompt", "the message to go again")
        self.wait(lambda: self.task_status(m) == "failed", "it to fail again")
        self.check("try-again")

    def test_stop(self):
        m = self.start()
        self.since = len(self.log())
        self.new_task(m, "hold the line")
        self.sent(m, lambda message: message.get("method") == "session/prompt", "the task to reach the agent")
        stop = "[data-testid=conversation] [data-testid=item-stop]"
        self.wait(lambda: m.execute_script("return !!document.querySelector(arguments[0])", script_args=[stop]), "Stop")
        self.from_here()
        self.real_click(m, stop)
        # The stand-in ends the turn only when it's told to: the window saying
        # "Stopped" is then the agent's doing, and not a wait that ran out.
        self.sent(m, lambda message: message.get("method") == "session/cancel", "Stop to reach the agent")
        self.wait(lambda: self.task_status(m) == "cancelled", "the task to be stopped")
        self.check("stop")

    def otari(self, m: Marionette):
        """Signs in to a stand-in for Otari and chooses it, as a person would."""
        server = self.stand_in()
        server.issues = "a-key"
        self.use_otari(m, server)
        account = m.execute_script("""
            return ChromeUtils.importESModule("resource:///actors/SkinkProviders.sys.mjs").gatewayIdentity(arguments[0])""",
            script_args=[server.api])
        self.assertGreater(len(account), 20, "the account's own ID")
        self.names.parts += [(server.api.removesuffix("/v1"), "<otari>")]
        self.names.whole[account] = "<otari account>"
        return server

    def test_which_ai(self):
        m = self.start()
        self.from_here()
        self.otari(m)
        self.new_task(m, "say pine")
        self.answered(m, "pine")
        self.check("otari")
        self.use_local(m)
        self.new_task(m, "say elm")
        self.answered(m, "elm")
        self.check("this-computer")

    def test_signing_out(self):
        m = self.start()
        server = self.otari(m)
        self.new_task(m, "say pine")
        self.answered(m, "pine")
        self.from_here()
        self.open_settings(m)
        self.wait(lambda: self.setting(m, "otari")[2] == "Sign out", "who is signed in")
        self.real_click(m, "[data-testid=settings-otari] button")
        self.sent(m, lambda message: message.get("method") == "_skink/leave", "the agent to be told")
        self.wait(lambda: any(request["path"] == "/v1/oauth/apps/revoke" for request in server.requests), "the key to be revoked")
        self.check("sign-out")


class Comparing(unittest.TestCase):
    """The comparison, with no app: a made-up agent gives out two of each ID."""

    def setUp(self):
        self.names = Names({"/made/up": "<data>"})
        self.chats, self.questions = ["chat-" + "a" * 32, "chat-" + "b" * 32], ["question-" + "c" * 32, "question-" + "d" * 32]
        for chat, question in zip(self.chats, self.questions):
            self.names.learn({"id": 1, "result": {"sessionId": chat}})
            self.names.learn({"id": question, "method": "session/request_permission",
                              "params": {"sessionId": chat, "toolCall": {"toolCallId": "call-" + question[-32:]}}})
        self.number = 0

    def prompt(self, chat: str) -> dict:
        self.number += 1
        return self.names.message(self, json.dumps({"jsonrpc": "2.0", "id": self.number, "method": "session/prompt",
                                                    "params": {"sessionId": chat, "prompt": [{"type": "text", "text": "say birch"}], "_meta": {"skinkTyped": True}}}))

    def answer(self, question: str) -> dict:
        return self.names.message(self, json.dumps({"jsonrpc": "2.0", "id": question, "result": {"outcome": {"outcome": "selected", "optionId": "allow"}}}))

    def test_a_message_for_another_task_is_told_apart(self):
        first, second = (self.prompt(chat) for chat in self.chats)
        self.assertEqual(first["params"]["sessionId"], "<chat 1>")
        self.assertEqual(compared([first], [self.prompt(self.chats[0])]), [])
        self.assertEqual(compared([first], [second]),
                         ['message 1, session/prompt: params.sessionId: recorded "<chat 1>", sent "<chat 2>"'])

    def test_an_answer_to_another_question_is_told_apart(self):
        first, second = (self.answer(question) for question in self.questions)
        self.assertEqual(compared([first], [second]), ['message 1, the answer to <question 1>: id: recorded "<question 1>", sent "<question 2>"'])

    def test_an_id_nobody_gave_out_has_no_name(self):
        for value in ("chat-" + "e" * 32, "question-" + "f" * 32, "http://127.0.0.1:5000/v1", "/Users/someone/file", "2027-01-02T10:00:00Z"):
            with self.subTest(value):
                message = self.prompt(value)
                self.assertEqual(message["params"]["sessionId"], value)
                self.assertIsNotNone(unnamed(message))
        self.assertIsNone(unnamed(self.prompt(self.chats[1])))
        # Part of one the agent did give out isn't it.
        self.assertIsNotNone(unnamed(self.prompt(self.chats[1] + "0")))
        with self.assertRaises(AssertionError, msg="a request's number may be used once"):
            self.names.message(self, json.dumps({"jsonrpc": "2.0", "id": self.number, "method": "session/cancel", "params": {}}))

    def test_a_field_is_compared_by_its_kind_too(self):
        recorded = {"jsonrpc": "2.0", "method": "session/prompt", "params": {"_meta": {"skinkTyped": True, "skinkRetry": True}, "prompt": [1, 2]}}
        sent = {"jsonrpc": "2.0", "method": "session/prompt", "params": {"_meta": {"skinkTyped": 1, "skinkLook": True}, "prompt": [1]}}
        self.assertEqual(compared([recorded, recorded], [sent]), [
            "message 1, session/prompt: params._meta.skinkLook: sent true, not recorded",
            "message 1, session/prompt: params._meta.skinkRetry: recorded true, not sent",
            "message 1, session/prompt: params._meta.skinkTyped: recorded true, sent 1",
            "message 1, session/prompt: params.prompt: recorded [1, 2], sent [1]",
            "message 2: recorded session/prompt, nothing sent"])
        self.assertTrue(compared([], [sent])[0].startswith("message 1: sent session/prompt {"))


def load_tests(loader, tests, pattern):
    """Only this file's checks, not the ones UINext has."""
    return unittest.TestSuite([*(UIWire(name) for name in loader.getTestCaseNames(UIWire) if name in UIWire.__dict__),
                               *(Comparing(name) for name in loader.getTestCaseNames(Comparing))])


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(f"usage: {sys.argv[0]} <path to packaged app> [--output DIR] [--record] [unittest args...]")
    UIWire.app_src = Path(sys.argv[1])
    if not executable(UIWire.app_src).is_file():
        sys.exit("expected a packaged Skink Gecko.app, or the Linux app folder")
    output, rest = take_option(sys.argv[2:], "--output")
    UIWire.output = Path(output) if output else Path(__file__).resolve().parents[1] / "dist/e2e-results"
    UIWire.output.mkdir(exist_ok=True, parents=True)
    UIWire.record = "--record" in rest
    unittest.main(argv=["test_ui_wire", *(one for one in rest if one != "--record")], verbosity=2)
