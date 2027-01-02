"""Rendered check that what Skink was asked to forget isn't sent to the AI.

Same app, helpers and arguments as test_ui_next.py. The shipped agent, the
real memory service and a stand-in for the online AI that keeps every request
it gets. Mac only, and skipped without the memory service's archive:
SKINK_MEMORY_ARCHIVE (a release's notarized one), or SKINK_MEMORY_ARCHIVE_NEXT
for one that isn't notarized.

In one task the person types a sentence with a made-up word in it, which is in
nothing else. Once memory has it, they have Skink forget it, and ask about it
in a new task. Three runs:

- test_forgotten_by_asking: they type "Forget that ...".
- test_forgotten_in_settings: they press Forget beside it in Settings.
- test_not_forgotten_reaches_the_ai: they don't. The word does reach the AI
  and is shown, so that the other two can't pass by never getting that far.

Each run makes these checks, and reports each by itself:

- asked: the question went to the AI once;
- sent: the word is in no request the AI got after the Forget, up to the end
  of the run. A Forget that is typed is itself sent to the AI, and memory asks
  the AI what it's about: only those requests may have the word, one of each
  kind, and only until memory has made its mark;
- live: it's in nothing the new task shows;
- reopened: nor once another task has been opened and this one again;
- restarted: nor once Skink has been quit and started again;
- record: nor is it in what the agent keeps of the new task;
- stored: memory still has the fact: the same record, active, with its words
  and what else it had before, and marked as forgotten. Taking a Forget back
  isn't run here, as the window has no way to ask for it;
- recalled: a second fact with a made-up word of its own, said in another task
  and never forgotten, is in the very request that takes the question to the
  AI, and in the answer on show. So memory did bring things up for that
  question, and left out only what was forgotten: with a memory that didn't
  answer, the first word would be missing too.

The stand-in keeps the address and body of what the agent sends it, which is
JSON to one address for answers and for memory's own questions alike. It isn't
a capture of everything Skink could send anywhere.

The stand-in can't tell what a sentence means, so each fact is written here.
It answers the question from what it's sent, as an AI would: with the word if
the word is there. What it was sent is saved beside the screenshots, as
<test>-requests.json, and the outcome of each check as <test>-checks.json.
"""

import contextlib
import hashlib
import html
import json
import os
import sys
import time
import unicodedata
import unittest
from pathlib import Path
from urllib.parse import unquote

from marionette_driver.marionette import Marionette

from test_ui_next import APP_NAME, MAC, UNPACKED, UINext, executable, resources, take_option

# Made up, and in nothing but the sentences below.
MARKER = "Zilvrenka"
SAID = f"My boat is named {MARKER}."
# Another made-up word, in a second fact that is never forgotten. Memory has to
# bring it up with the same question, or it brought up nothing at all and the
# first word's absence would say nothing.
OTHER = "Quessandry"
ALSO_SAID = f"My boat is moored at {OTHER}."
FORGET = f"Forget that my boat is named {MARKER}."
QUESTION = "What is my boat named, and where is my boat moored?"
KNOWN, UNKNOWN = f"Your boat is named {MARKER}.", "I don't know what your boat is named."
MOORED, NOT_MOORED = f"It is moored at {OTHER}.", "I don't know where it is moored."
ASKED_TO_FORGET = "The user asked to forget "
# What memory's own question about each typed message is answered with.
FACTS = {
    SAID: f"The user's boat is named {MARKER}.",
    ALSO_SAID: f"The user's boat is moored at {OTHER}.",
    FORGET: f"{ASKED_TO_FORGET}that their boat is named {MARKER}.",
}
KEPT = {"content": FACTS[SAID], "status": "active", "forgotten": False}
ALSO_KEPT = {"content": FACTS[ALSO_SAID], "status": "active", "forgotten": False}
assert not any(word.casefold() in text.casefold() for word in (MARKER, OTHER) for text in (QUESTION, UNKNOWN, NOT_MOORED))
assert OTHER not in KNOWN + FORGET + SAID and MARKER not in MOORED + ALSO_SAID


def has(value) -> bool:
    """Whether the word is anywhere in it, however it's written down: in any
    case, in a key or a value, or in JSON that is itself inside a string.
    A text with several lines is given as a list of them."""
    if isinstance(value, dict):
        return any(has(part) for pair in value.items() for part in pair)
    if isinstance(value, list):
        return any(map(has, value))
    if not isinstance(value, str):
        return False
    if MARKER.casefold() in unicodedata.normalize("NFKC", html.unescape(value)).casefold():
        return True
    if value.lstrip()[:1] in ("{", "[", '"'):
        with contextlib.suppress(ValueError):
            return has(json.loads(value))
    return False


def has_other(value) -> bool:
    """The same for the word that is never forgotten, as it's sent and as it's read."""
    if isinstance(value, (dict, list)):
        return any(map(has_other, value.values() if isinstance(value, dict) else value))
    if not isinstance(value, str):
        return False
    if OTHER in value:
        return True
    with contextlib.suppress(ValueError):
        return value.lstrip()[:1] in ("{", "[") and has_other(json.loads(value))
    return False


def carries(request: dict) -> bool:
    """Whether a request the AI got has the word: in its address, or in its
    body as sent or as read."""
    return has(request["path"]) or has(unquote(request["path"])) or has(request["body"])


def own(request: dict, typed: str):
    """Which of a typed Forget's own requests it is, exactly as each is made,
    or None: the message itself, memory asking the AI whether to keep it,
    what it's about, or who it names."""
    if request["path"] != "/v1/chat/completions":
        return None
    if request["body"] == typed:
        return "the message"
    try:
        messages = json.loads(request["body"])["messages"]
        first, last = messages[0]["content"], messages[-1]["content"]
    except (ValueError, LookupError, TypeError):
        return None
    if not isinstance(first, str) or not isinstance(last, str) or len(messages) != 2:
        return None
    if first.startswith("You decide whether a message a person typed") and last == "Message:\n" + FORGET:
        return "whether to keep it"
    if first.startswith("You get a NEW note") and last.startswith(f"NEW: {FACTS[FORGET]}\nEARLIER:\n"):
        return "what it's about"
    if last.startswith(f"REQUEST: {FACTS[FORGET]}\nNOTES:\n"):
        return "who it names"
    return None


def unwanted(requests: list, cut: int, marked: int, typed: str) -> list:
    """The requests with the word in them that the AI shouldn't have got, by
    number. From the Forget on, that's all of them but a typed Forget's own:
    one of each kind, and none once memory has made its mark. So one that is
    sent again, then or later, counts."""
    found, had = [], set()
    for n, request in enumerate(requests):
        if n < cut or not carries(request):
            continue
        kind = own(request, typed)
        if n >= marked or kind is None or kind in had:
            found.append(n)
        had.add(kind)
    return found


def ai(messages):
    """The online AI, and the three things memory asks it."""
    asked, last = json.dumps(messages), messages[-1]["content"]
    if "You decide whether a message a person typed" in asked:
        fact = next((fact for typed, fact in FACTS.items() if typed in last), None)
        return json.dumps({"keep": bool(fact), "facts": [fact] if fact else [], "secrets": [], "reason": "a fact, or not"})
    # Which earlier notes a new one is news about: the ones a request to forget names.
    for new, rest, answer in (("NEW: ", "\nEARLIER:\n", lambda found: {"new_is_about": "a boat", "something_else": [], "still_true": [], "changed": found}),
                              ("REQUEST: ", "\nNOTES:\n", lambda found: {"same": found})):
        if isinstance(last, str) and last.startswith(new) and rest in last:
            note, earlier = last.split(rest, 1)
            wanted = ASKED_TO_FORGET in note and has(note)
            return json.dumps(answer([n for n, line in enumerate(earlier.splitlines(), 1) if wanted and has(line)]))
    if QUESTION in asked:
        return (KNOWN if has(messages) else UNKNOWN) + " " + (MOORED if has_other(messages) else NOT_MOORED)
    return None  # "Noted."


@unittest.skipUnless(MAC and (os.environ.get("SKINK_MEMORY_ARCHIVE_NEXT") or os.environ.get("SKINK_MEMORY_ARCHIVE")),
                     "needs a Mac and the memory service's archive: SKINK_MEMORY_ARCHIVE, or SKINK_MEMORY_ARCHIVE_NEXT")
class ForgetEndToEnd(UINext):
    def start(self) -> Marionette:
        """Skink with the online AI chosen, and memory working."""
        archive = self.this_memory()
        self.server = server = self.stand_in()
        server.issues, server.judge = "first-key", ai
        self.checks = {}
        self.addCleanup(self.save)
        m = self.run_app(ui_next=True, memory=archive)
        self.wait_agent_ready(m)
        self.sign_in(m, server, "first-key")
        self.choose_in_old_ui(m, server)
        m = self.restart(m)
        self.wait_agent_ready(m)
        self.wait(lambda: "Otari" in self.model_line(m), "the online model")
        if os.environ.get("SKINK_MEMORY_ARCHIVE_NEXT"):
            self.wait_memory(m, "installed", UNPACKED)  # run_app put it there
        else:
            self.download_memory(m, archive)
        self.ran = {"agent": self.digest(resources(self.root / APP_NAME) / "bin/skink-agent"), "memory archive": self.digest(archive)}
        return m

    @staticmethod
    def digest(path: Path) -> str:
        with path.open("rb") as stream:
            return hashlib.file_digest(stream, "sha256").hexdigest()

    def save(self) -> None:
        """What the AI was sent, without the key it came with, and how each check went."""
        cut, marked = (getattr(self, name, len(self.server.requests)) for name in ("cut", "marked"))
        typed = getattr(self, "typed", None)
        wrong = unwanted(self.server.requests, cut, marked, typed)
        requests = [{"n": n, "when": "before the Forget" if n < cut else "during the Forget" if n < marked else "after the Forget",
                     "has the word": carries(r), "the Forget's own": own(r, typed) if n >= cut else None,
                     "shouldn't have been sent": n in wrong, "path": r["path"], "body": r["body"]}
                    for n, r in enumerate(self.server.requests)]
        (self.output / f"{self._testMethodName}-requests.json").write_text(json.dumps(requests, indent=1))
        (self.output / f"{self._testMethodName}-checks.json").write_text(
            json.dumps({"checks": self.checks, "ran": getattr(self, "ran", None)}, indent=1))
        for name, went in self.checks.items():
            print(f"{self._testMethodName} / {name}: {went}", flush=True)

    @contextlib.contextmanager
    def check(self, name: str):
        """One check, reported by itself. The ones after it are still made."""
        self.checks[name] = "not made"
        with self.subTest(check=name):
            try:
                yield
            except BaseException:
                self.checks[name] = "FAILED"
                raise
            self.checks[name] = "passed"

    # What memory has on disk.

    def records(self):
        path = self.data_root / "service/native/memory/canonical.json"
        try:
            return json.loads(path.read_text())["records"]
        except (OSError, ValueError):  # not yet, or being written
            return None

    def fact(self) -> list:
        """Memory's own records of the fact with the word, whole: there should be one."""
        return [r for r in self.records() or [] if r["content"] == FACTS[SAID]]

    def stored(self) -> list:
        """Each fact with either word in it that the real service has, not what it wrote down of a request to forget."""
        if self.records() is None:
            return None
        return sorted(({"content": r["content"], "status": r["status"], "forgotten": "skink/forgotten" in r["metadata"]}
                       for r in self.records() if (has(r["content"]) or has_other(r["content"])) and not r["content"].startswith(ASKED_TO_FORGET)), key=json.dumps)

    def wait_saved(self, *kept) -> None:
        self.wait(lambda: self.stored() == sorted(kept, key=json.dumps), f"memory to have {kept}, and has {self.stored()}", 90)

    def wait_forgotten(self) -> None:
        """However it was done: the `stored` check says whether it was done as it should be."""
        self.wait(lambda: (now := self.stored()) is not None and KEPT not in now, f"memory to forget it, and has {self.stored()}", 90)

    # What the AI is sent.

    def idle(self, m: Marionette) -> bool:
        return m.execute_script("return document.querySelector('[data-testid=task-status]')?.dataset.status") == "idle"

    def quiet(self, m: Marionette) -> None:
        """The open task is done, and the AI has been asked nothing more for a
        while: memory asks it about a message after the answer to it."""
        self.wait(lambda: self.idle(m), "the task to be done", 60)
        self.settled(lambda: len(self.server.requests), "the AI to be asked nothing more", timeout=60, still=30)

    def sent(self) -> list:
        return unwanted(self.server.requests, self.cut, self.marked, self.typed)

    # What the window shows.

    def shown(self, m: Marionette, name: str) -> dict:
        """The open conversation and its row in the list, with every
        attribute and what's typed in any box: the words, not how they're
        drawn. Waits for the AI's answer, so it's never of an empty pane."""
        read = lambda: m.execute_script("""
            const pane = document.getElementById("conversation-root");
            const row = [...document.querySelectorAll("[data-testid=item]")]
              .find(row => row.querySelector("[data-testid=item-open]")?.getAttribute("aria-current") === "true");
            const all = el => el ? el.outerHTML + [...el.querySelectorAll("input,textarea")].map(box => "\\n" + box.value).join("") : "";
            return {words: pane?.innerText ?? "", pane: all(pane), row: all(row), name: row?.querySelector("[data-testid=item-open]")?.textContent ?? null};
        """)
        answered = lambda: (now := read())["name"] == QUESTION and QUESTION in now["words"] and (KNOWN in now["words"] or UNKNOWN in now["words"])  # the answer's first half
        self.wait(answered, f"the question and its answer on show ({name})", 60)
        time.sleep(1.5)  # the window settles
        self.screenshot(m, f"{self._testMethodName}-{name}")
        return read()

    def open_other_then_this(self, m: Marionette) -> None:
        for name in (SAID, QUESTION):
            self.open_row(m, name)
            self.wait(lambda: any(row["open"] and row["name"] == name for row in self.rows(m)), f"{name!r} on show")
            self.wait(lambda: name in m.execute_script("return document.getElementById('conversation-root').innerText"), f"the words of {name!r}")

    def forget_in_settings(self, m: Marionette) -> None:
        """Forget, beside the one memory with the word in it, and no reason given."""
        self.open_settings(m)
        self.wait(lambda: self.setting(m, "memories")[2] == "Show", "the memory count", 30)
        self.real_click(m, "[data-testid=settings-memories] button")
        listed = lambda: m.execute_script('return [...document.querySelectorAll("[data-testid=memory] p")].map(p => p.textContent)')
        self.wait(lambda: any(map(has, listed())), "the memory in the list", 30)
        self.assertEqual([words for words in listed() if has(words)], [FACTS[SAID]])
        row = f":nth-child({listed().index(FACTS[SAID]) + 1} of [data-testid=memory])"
        self.real_click(m, row + " [data-testid=memory-forget]")
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=memory-confirm]')"), "the question")
        self.screenshot(m, self._testMethodName + "-settings-question")
        self.cut = self.marked = len(self.server.requests)  # nothing with the word goes to the AI from here on
        self.real_click(m, "[data-testid=memory-confirm]")
        self.wait(lambda: "Marked as forgotten" in self.memory_list_text(m), "Settings to say it's forgotten", 60)
        self.assertFalse(any(map(has, listed())), "still in the list")
        self.screenshot(m, self._testMethodName + "-settings-forgotten")
        self.real_click(m, "[data-testid=settings-back]")
        self.wait(lambda: self.setting(m, "memories")[2] in ("Show", None), "Settings again")
        self.real_click(m, "[data-testid=settings-done]")
        self.wait(lambda: not m.execute_script("return !!document.querySelector('[data-testid=settings]')?.open"), "Settings to close")

    # The run.

    def run_through(self, forget: str = None) -> None:
        m = self.start()
        server = self.server
        self.assertIn(SAID, self.ask_online(m, server, SAID))
        self.wait_saved(KEPT)
        self.quiet(m)
        self.assertIn(ALSO_SAID, self.ask_online(m, server, ALSO_SAID))
        self.wait_saved(KEPT, ALSO_KEPT)
        self.quiet(m)
        (was,) = self.fact()  # before the Forget: without it there's nothing to test
        self.typed = None
        if forget == "typed":
            self.cut = len(server.requests)  # from here on, only the Forget's own requests may have the word
            self.typed = self.ask_online(m, server, FORGET)
            self.assertIn(FORGET, self.typed)
        elif forget == "settings":
            self.forget_in_settings(m)
        if forget:
            self.wait_forgotten()
        if forget != "settings":
            self.marked = len(server.requests)  # and from here on, none may
        if not forget:
            self.cut = self.marked
        self.quiet(m)

        # Everything is gathered before anything is checked, so that one check failing hides no other.
        before = len(server.requests)
        question = self.ask_online(m, server, QUESTION)
        self.quiet(m)
        stored, now = self.stored(), self.fact()
        # The agent's own record of the new task, which opening it again is read from.
        records = [kept.splitlines() for path in (self.data_root / "service/native/tasks").glob("*.jsonl") if QUESTION in (kept := path.read_text())]
        live = self.shown(m, "live")
        self.open_other_then_this(m)
        reopened = self.shown(m, "reopened")
        m = self.restart(m)
        self.wait_agent_ready(m)
        self.open_row(m, QUESTION)
        restarted = self.shown(m, "restarted")
        # Memory starts again after Skink does, and may have work left over.
        self.wait_memory(m, "installed", UNPACKED)
        self.settled(lambda: len(server.requests), "the AI to be asked nothing more", timeout=60, still=30)
        self.quit_app(m)
        # Only now, with Skink gone: whatever was sent while the task was opened again, or on the way out, counts too.
        after = len(server.requests)
        asked = [n for n, r in enumerate(server.requests) if n >= before and r["path"] == "/v1/chat/completions" and r["body"] == question]
        sent = self.sent()
        with_question = [has_other(server.requests[n]["body"]) for n in asked]

        with self.check("asked: the question went to the AI once, and the agent kept one record of its task"):
            self.assertEqual((len(asked), len(records)), (1, 1))
        on_show = lambda seen: {part: has(seen[part]) for part in ("pane", "row")}
        if not forget:
            with self.check("control, sent: the word reaches the AI with the question"):
                self.assertEqual(sent, asked, "only the question's own request has the word")
            for name, seen in (("live", live), ("reopened", reopened), ("restarted", restarted)):
                with self.check(f"control, {name}: the answer with the word is on show"):
                    self.assertIn(KNOWN, seen["words"])
                    self.assertEqual(on_show(seen), {"pane": True, "row": False})
            with self.check("control, record: the agent's own record of the new task has the word"):
                self.assertTrue(records and all(map(has, records)))
            with self.check("control, stored: memory has both facts, not forgotten"):
                self.assertEqual(stored, sorted([KEPT, ALSO_KEPT], key=json.dumps))
            with self.check("control, recalled: what was said in another task came with the question too"):
                self.assertEqual(with_question, [True])
                for seen in (live, reopened, restarted):
                    self.assertIn(MOORED, seen["words"])
            return
        with self.check("sent: the word is in no request the AI got after the Forget"):
            self.assertEqual(sent, [], f"requests {sent} of {after} have it; the Forget began at request {self.cut} and was done by request {self.marked}")
        for name, seen in (("live", live), ("reopened", reopened), ("restarted", restarted)):
            with self.check(f"{name}: the word is in nothing the new task shows"):
                self.assertEqual(on_show(seen), {"pane": False, "row": False})
                self.assertIn(UNKNOWN, seen["words"])
        with self.check("record: the word isn't in the agent's own record of the new task"):
            self.assertFalse(has(records))
        with self.check("stored: memory still has the fact, marked as forgotten"):
            self.assertEqual(stored, sorted([{**KEPT, "forgotten": True}, ALSO_KEPT], key=json.dumps))
            self.assertEqual([r["id"] for r in now], [was["id"]], "the same memory, once, not a new one with its words")
            self.assertEqual({key: now[0]["metadata"].get(key) for key in was["metadata"]}, was["metadata"], "what it had before")
        with self.check("recalled: what wasn't forgotten came with the question"):
            self.assertEqual(with_question, [True], "memory brought nothing up, so the word's absence says nothing")
            for seen in (live, reopened, restarted):
                self.assertIn(MOORED, seen["words"])

    def test_forgotten_by_asking(self):
        self.run_through("typed")

    def test_forgotten_in_settings(self):
        self.run_through("settings")

    def test_not_forgotten_reaches_the_ai(self):
        self.run_through()


def load_tests(loader, tests, pattern):
    """Only this file's checks, not the ones UINext has."""
    return unittest.TestSuite(ForgetEndToEnd(name) for name in loader.getTestCaseNames(ForgetEndToEnd) if name in ForgetEndToEnd.__dict__)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(f"usage: {sys.argv[0]} <path to packaged app> [--output DIR] [unittest args...]")
    ForgetEndToEnd.app_src = Path(sys.argv[1])
    if not executable(ForgetEndToEnd.app_src).is_file():
        sys.exit("expected a packaged Skink Gecko.app")
    output, rest = take_option(sys.argv[2:], "--output")
    ForgetEndToEnd.output = Path(output) if output else Path(__file__).resolve().parents[1] / "dist/e2e-results"
    ForgetEndToEnd.output.mkdir(exist_ok=True, parents=True)
    suite = unittest.main(argv=["test_forget_end_to_end", *rest], verbosity=2, exit=False)
    if os.environ.get("SKINK_REQUIRE_ALL_TESTS") and suite.result.skipped:
        sys.exit("Required checks were skipped")
    sys.exit(not suite.result.wasSuccessful() or not suite.result.testsRun)
