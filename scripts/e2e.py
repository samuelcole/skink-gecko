"""Run with the Firefox checkout's ./mach python (see README)."""

import argparse
import base64
import hashlib
import http.client

import json
import os
import re
import signal
import sys
import subprocess
import tempfile
import threading
import time
import unittest
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit

from marionette_driver.keys import Keys
from marionette_driver.marionette import Marionette

MAC = sys.platform == "darwin"


class ChatReloading(Exception):
    """The window was replacing its chat (a provider switch reloads it); wait() tries again."""


class StalledProgress(AssertionError):
    """wait_for_slow_native_turn gave up: the native turn never started, stalled,
    finished without ever saving an answer, or hit the hard ceiling."""


# The native llama.cpp server's own status lines, e.g.:
#   0.06.193.183 I slot launch_slot_: id  0 | task 7 | processing task, is_child = 0
#   0.43.730.902 I slot print_timing: id  0 | task 7 | prompt processing, n_tokens =
#     2048, progress = 0.61, t =  37.54 s / 54.56 tokens per second
#   0.42.105.733 I slot print_timing: id  0 | task 7 | prompt eval time =   38020.59 ms
#     /  3375 tokens (...)
#   0.42.105.891 I slot      release: id  0 | task 7 | stop processing: n_tokens = 3378,
#     truncated = 0
# Captured verbatim in each test's own stdout/stderr log (Skink.launch). These carry
# only a task id, token counts, a 0-1 progress fraction, elapsed seconds and a rate --
# never prompt or answer text -- so they're safe to read and to quote in a message.
# llama.cpp right-pads these numbers to a fixed column width (e.g. "t =  37.54 s",
# "n_tokens =   2048"), so every "=" and every number here allows any amount of
# whitespace around it, not just the single space a hand-written example might use.
_NATIVE_LAUNCH_RE = re.compile(r"slot\s+launch_slot_:\s+id\s+\d+\s*\|\s*task\s+(\d+)\s*\|\s*processing task")
_NATIVE_PROGRESS_RE = re.compile(
    r"task\s+(\d+)\s*\|\s*prompt processing,\s*n_tokens\s*=\s*(\d+),\s*progress\s*=\s*([\d.]+),\s*"
    r"t\s*=\s*([\d.]+)\s*s\s*/\s*([\d.]+)\s*tokens per second"
)
_NATIVE_EVAL_DONE_RE = re.compile(r"task\s+(\d+)\s*\|\s*prompt eval time\s*=\s*[\d.]+\s*ms\s*/\s*(\d+)\s*tokens")
_NATIVE_RELEASE_RE = re.compile(
    r"slot\s+release:\s+id\s+\d+\s*\|\s*task\s+(\d+)\s*\|\s*stop processing:\s*n_tokens\s*=\s*(\d+)"
)


def native_turn_events(log_path, offset=0):
    """Every launch/progress/prompt-finished/release event for the native agent in
    `log_path`, starting at byte `offset`, oldest first, as dicts with at least
    "kind" and "task". `offset` should be the log's size just before the turn's
    own request was sent, so an earlier turn's (or an earlier test's own) events
    in the same append-only log are never read at all -- not merely outranked.
    Never includes prompt or answer text: these patterns only match the native
    server's own numeric status lines. Reads the whole region at once; for a
    long-running wait that polls repeatedly, use _NativeLogTail instead."""
    try:
        with open(log_path, "rb") as handle:
            handle.seek(offset)
            text = handle.read().decode("utf-8", "replace")
    except FileNotFoundError:
        return []
    found = []
    for regex, kind in ((_NATIVE_LAUNCH_RE, "launch"), (_NATIVE_PROGRESS_RE, "progress"),
                        (_NATIVE_EVAL_DONE_RE, "eval_done"), (_NATIVE_RELEASE_RE, "release")):
        for match in regex.finditer(text):
            found.append((match.start(), kind, match.groups()))
    found.sort(key=lambda item: item[0])
    events = []
    for _, kind, groups in found:
        event = {"kind": kind, "task": int(groups[0])}
        if kind == "progress":
            event.update(tokens=int(groups[1]), progress=float(groups[2]),
                          elapsed=float(groups[3]), rate=float(groups[4]))
        elif kind in ("eval_done", "release"):
            event.update(tokens=int(groups[1]))
        events.append(event)
    return events


class _NativeLogTail:
    """Feeds wait_for_slow_native_turn only the bytes written to the native-agent
    log since the last poll, rather than re-reading and re-parsing the whole
    file on every 0.1s tick for up to the hard ceiling. A line still being
    written (no trailing newline yet) is held back and prefixed onto the next
    read, so a number is never parsed while it's only half-written. Parses
    with the same four regexes as native_turn_events (not a shared function:
    that one is read directly, on its own, by an external evidence check)."""

    def __init__(self, log_path, offset=0):
        self._path = log_path
        self._pos = offset
        self._pending = ""

    def read_new_events(self):
        try:
            with open(self._path, "rb") as handle:
                handle.seek(self._pos)
                chunk = handle.read()
                self._pos = handle.tell()
        except FileNotFoundError:
            return []
        if not chunk:
            return []
        text = self._pending + chunk.decode("utf-8", "replace")
        cut = text.rfind("\n")
        if cut == -1:
            self._pending = text
            return []
        complete, self._pending = text[:cut + 1], text[cut + 1:]
        found = []
        for regex, kind in ((_NATIVE_LAUNCH_RE, "launch"), (_NATIVE_PROGRESS_RE, "progress"),
                            (_NATIVE_EVAL_DONE_RE, "eval_done"), (_NATIVE_RELEASE_RE, "release")):
            for match in regex.finditer(complete):
                found.append((match.start(), kind, match.groups()))
        found.sort(key=lambda item: item[0])
        events = []
        for _, kind, groups in found:
            event = {"kind": kind, "task": int(groups[0])}
            if kind == "progress":
                event.update(tokens=int(groups[1]), progress=float(groups[2]),
                              elapsed=float(groups[3]), rate=float(groups[4]))
            elif kind in ("eval_done", "release"):
                event.update(tokens=int(groups[1]))
            events.append(event)
        return events


def _native_event_order(event):
    # Not yet launched < launched < mid-prompt (further along for more tokens) <
    # prompt processing finished < released. A tuple so later stages always
    # compare greater than earlier ones, and more tokens within "progress"
    # always compares greater than fewer, regardless of which task logged them
    # (callers only ever compare events already filtered to one task).
    kind = event["kind"]
    if kind == "launch":
        return (1,)
    if kind == "progress":
        return (2, event["tokens"])
    if kind == "eval_done":
        return (3,)
    return (4,)  # release


def _describe_native_event(task, event):
    if event is None:
        return "no native turn ever started"
    kind = event["kind"]
    if kind == "launch":
        return f"task {task} launched, no progress logged yet"
    if kind == "progress":
        return (f"task {task}, tokens={event['tokens']}, progress={event['progress']:.2f}, "
                f"rate={event['rate']:.1f} tok/s")
    if kind == "eval_done":
        return f"task {task}, prompt processing finished, tokens={event['tokens']}"
    return f"task {task} released, tokens={event['tokens']}"


def wait_for_slow_native_turn(check, label, log_path, offset=0, *, base_timeout=60,
                               stall_timeout=90, release_grace=15, ceiling=240,
                               poll=None, sleep=time.sleep, now=time.monotonic):
    """Like Skink.wait, but tolerant of a genuinely slow (not stalled) native-model
    turn: a busy machine can make real, correct progress take far longer than any
    flat deadline, and SKK-396 found a flat deadline calling that a regression.

    `log_path` (the test's own captured native-agent log, read only from byte
    `offset` on -- which should be its size just before this turn's own request
    was sent) is tailed for this turn's own events (_NativeLogTail reads only
    the bytes new since the last poll, never the whole file again) from the very
    start of the wait, not only once `base_timeout` has passed -- otherwise a
    turn that's been silent since early on would wrongly look freshly active at
    the `base_timeout` check. The turn's task id is whichever task is first seen
    launched there; only that task's events count from then on, so an unrelated
    earlier or later task can never read as this turn's progress (or as its
    absence).

    Within `base_timeout` seconds, failure decisions are never made -- same as
    `wait` -- even if the log already shows something worth failing on; only
    `check()` can succeed early. Past `base_timeout`:

    - Fails if no turn had launched at all: the request never even reached the
      native agent.
    - Otherwise keeps waiting while that task's own furthest stage
      (_native_event_order: launched < mid-prompt, by tokens < prompt processing
      finished < released) keeps advancing, failing if it hasn't advanced in
      `stall_timeout` seconds -- measured from the wall-clock time that stage was
      first observed (which can be well before `base_timeout`), not from
      `base_timeout` itself or from the log's own timestamps.
    - Once released, the native agent's own work is done; fails if `check()`
      still isn't true within `release_grace` seconds of that (again measured
      from when release was first observed, even if that was before
      `base_timeout`), since the turn finished without ever saving an answer --
      a different failure than a slow or stalled model.
    - Never waits past the hard `ceiling` on total elapsed time, so a truly
      stalled or failed turn still fails in bounded time instead of hanging.
      The native agent has its own, separate 120s deadline on a single turn's
      whole request (src/providers/local/inference.cpp, at the pinned
      skink-agent commit): since that's well under `ceiling`, a healthy agent
      always reaches some terminal outcome of its own well before `ceiling`
      could fire, so `ceiling` is a backstop for something else hanging (the
      app or the harness, before ever reaching that request), not a value
      racing the agent's own timeout.

    `poll`, if given, is called each iteration and treated as an immediate
    failure when truthy (the app process exiting). Raises StalledProgress on
    failure; never returns a value.

    A failure message may cite a task id, the log's own tokens/progress/rate
    numbers, and the actual measured number of seconds since the relevant event
    (safe: no prompt or answer text), but nothing else from the log or from
    `check`.
    """
    start = now()
    deadline = start + base_timeout
    ceiling_deadline = start + ceiling
    tail = _NativeLogTail(log_path, offset)
    our_task = None
    best_event = None
    activity_at = start
    released_at = None
    while True:
        if poll is not None and poll():
            raise StalledProgress(f"the app process exited while waiting for {label}")
        try:
            if check():
                return
        except ChatReloading:
            pass
        current = now()
        if current >= ceiling_deadline:
            raise StalledProgress(
                f"Timed out waiting for {label} after the {ceiling:.0f}s ceiling "
                f"({_describe_native_event(our_task, best_event)}). See {log_path}"
            )

        # Track activity through the whole wait, not only after base_timeout.
        for event in tail.read_new_events():
            if our_task is None and event["kind"] == "launch":
                our_task = event["task"]
            if event["task"] != our_task:
                continue
            if best_event is None or _native_event_order(event) > _native_event_order(best_event):
                best_event = event
                activity_at = current
                if event["kind"] == "release":
                    released_at = current

        if current >= deadline:
            if our_task is None:
                raise StalledProgress(
                    f"Timed out waiting for {label} after {base_timeout:.0f}s: "
                    f"no native turn ever started. See {log_path}"
                )
            if best_event is not None and best_event["kind"] == "release":
                if current - released_at >= release_grace:
                    raise StalledProgress(
                        f"Timed out waiting for {label}: the native turn finished "
                        f"{current - released_at:.0f}s ago with no saved answer "
                        f"({_describe_native_event(our_task, best_event)}). See {log_path}"
                    )
            elif current - activity_at >= stall_timeout:
                raise StalledProgress(
                    f"Timed out waiting for {label}: no forward progress in the native "
                    f"log for {current - activity_at:.0f}s ({_describe_native_event(our_task, best_event)}). "
                    f"See {log_path}"
                )
        sleep(0.1)


APP = "Skink Gecko.app" if MAC else "skink"


def resources(app):
    return app / "Contents/Resources" if MAC else app


def executable(app):
    return app / "Contents/MacOS/skink" if MAC else app / "skink"

# A linked site's MCP App (Native.test_gateway_site_app): plain postMessage JSON-RPC,
# so the check depends on no app SDK. It shows the shelf from its tool
# result, asks the site for the next one, and logs each ui/message answer.
APP_HTML = """<!doctype html><meta charset=utf-8><title>Shelf view</title>
<p id=shelf>loading</p><button id=next>Next shelf</button><ol id=log></ol>
<script>
let last = 0;
const waiting = new Map();
const shelf = r => document.getElementById("shelf").textContent =
  r?.structuredContent?.shelf ? "Shelf " + r.structuredContent.shelf : "no shelf";
const log = text => document.getElementById("log").appendChild(document.createElement("li")).textContent = text;
const request = (method, params) => new Promise((resolve, reject) => {
  const id = ++last;
  waiting.set(id, {resolve, reject});
  parent.postMessage({jsonrpc:"2.0", id, method, params}, "*");
});
addEventListener("message", ({source, data}) => {
  if (source !== parent || !data || typeof data !== "object") return;
  if (data.id != null && !data.method && waiting.has(data.id)) {
    const call = waiting.get(data.id);
    waiting.delete(data.id);
    return data.error ? call.reject(data.error) : call.resolve(data.result);
  }
  if (data.method === "ui/notifications/tool-result") shelf(data.params);
  else if (data.id != null && data.method) parent.postMessage({jsonrpc:"2.0", id:data.id, result:{}}, "*");
});
request("ui/initialize", {appInfo:{name:"shelf", version:"1"}, appCapabilities:{}, protocolVersion:"2026-01-26"})
  .then(() => parent.postMessage({jsonrpc:"2.0", method:"ui/notifications/initialized", params:{}}, "*"));
document.getElementById("next").onclick = () =>
  request("tools/call", {name:"next_shelf", arguments:{}}).then(shelf, () => log("call refused"));
window.say = text => request("ui/message", {role:"user", content:[{type:"text", text}]})
  .then(() => log("sent"), () => log("refused"));
</script>"""
APP_MARKER = "Only the frame reads this resource"
# A public-looking name the profile resolves to 127.0.0.1.
LOOPBACK_NAME = "loopback.skink.test"

AGENT = 'const { SkinkAgent: agent } = ChromeUtils.importESModule("resource:///actors/SkinkAgent.sys.mjs");'
QUESTION = "What is six times seven?"


class Site(SimpleHTTPRequestHandler):
    """Serve loopback pages and stream a fixed reply only for the submitted question."""

    def log_message(self, *args):
        pass

    def do_GET(self):
        if getattr(self.server, "chat_login", False):
            self.path = self.path.removeprefix("/api")
        if hasattr(self.server, "visits") and self.path.endswith(".html"):
            self.server.visits.append(self.path)
            if self.path in self.server.statuses:
                return self.send_error(self.server.statuses[self.path])
        if self.path.startswith("/v1/oauth/apps/authorize?"):
            if getattr(self.server, "deny_login", False):
                return self.send_error(403)
            fields = parse_qs(urlsplit(self.path).query)
            self.server.challenge = fields["code_challenge"][0]
            callback = fields["redirect_uri"][0]
            if getattr(self.server, "pause_login", False) and callback != "http://localhost:49152/":
                self.server.waiting = True
                self.send_response(200)
                self.end_headers()
                return
            self.send_response(302)
            self.send_header("Location", callback + "?" + urlencode({"code": "fixture", "state": fields["state"][0]}))
            self.end_headers()
            return
        if self.path == "/v1/models":
            self.server.model_requests = getattr(self.server, "model_requests", 0) + 1
            if getattr(self.server, "issued", False) and not getattr(self.server, "chat_login", False):
                self.server.chat_discovery = True
                return self.send_error(503)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            models = ("fixture", "second-model")
            if getattr(self.server, "chat_login", False):
                self.server.discovered = self.headers.get("Authorization") == "Bearer fixture"
                models = ("chat-model",)
            if getattr(self.server, "require_gateway_key", False):
                self.server.discovered = self.headers.get("Authorization") == "Bearer fixture-key"
                models = ("fixture-key", "fixture", "second-model")
            self.wfile.write(json.dumps({"object":"list","data":[{"id":m,"object":"model","created":1,"owned_by":"test"} for m in models]}).encode())
            return
        if self.path != "/auth":
            return super().do_GET()
        self.send_response(401)
        self.send_header("WWW-Authenticate", 'Basic realm="Test"')
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(b"<title>Unauthorized</title>")

    def do_POST(self):
        if getattr(self.server, "chat_login", False):
            self.path = self.path.removeprefix("/api")
        self.server.received_post = True
        if self.path == "/v1/live/sessions":
            body = self.rfile.read(int(self.headers["Content-Length"]))
            self.server.offered = self.headers.get("Authorization") == "Bearer fixture-live" and b"m=audio" in body
            if getattr(self.server, "answer_ready", None) and self.server.offered:
                self.server.offer = json.loads(body)["transport"]["sdp"]
                if self.server.answer_ready.wait(20):
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write(json.dumps({"session":{"id":"local"},
                                                "transport":{"sdp":self.server.answer}}).encode())
                    return
            return self.send_error(503)
        if self.path == "/v1/audio/transcriptions":
            audio = self.rfile.read(int(self.headers["Content-Length"]))
            if self.headers.get("Authorization") != "Bearer fixture" or b"RIFF" not in audio:
                return self.send_error(400)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"text":"Which shelf has the cedar books?"}')
            return
        if self.path == "/books-mcp":
            message = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            self.server.requests.append(message)
            if "id" not in message:
                self.send_response(202)
                self.end_headers()
                return
            results = {
                "initialize": {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}},
                               "serverInfo": {"name": "books", "version": "1"}},
                "tools/list": {"tools": [{"name": "book_title", "description": "Read a book title",
                                "annotations": {"readOnlyHint": True}, "inputSchema": {"type": "object"}}]},
                "tools/call": {"content": [{"type": "text", "text": "The Mill on the Floss"}]},
            }
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"jsonrpc": "2.0", "id": message["id"],
                                         "result": results[message["method"]]}).encode())
            return
        if self.path == "/app-mcp":
            message = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            self.server.requests.append(message)
            if "id" not in message:
                self.send_response(202)
                self.end_headers()
                return
            uri = "ui://books/shelf"
            shelf = {"type": "object", "properties": {}}
            results = {
                "initialize": {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}, "resources": {}},
                               "serverInfo": {"name": "shelves", "version": "1"}},
                "tools/list": {"tools": [
                    {"name": "show_shelf", "description": "Show a shelf", "inputSchema": shelf,
                     "annotations": {"readOnlyHint": True}, "_meta": {"ui": {"resourceUri": uri}}},
                    {"name": "next_shelf", "description": "Show the next shelf", "inputSchema": shelf,
                     "annotations": {"readOnlyHint": True}},
                ]},
                "resources/read": {"contents": [
                    {"uri": "ui://books/other", "mimeType": "text/html;profile=mcp-app", "text": "other"},
                    {"uri": uri, "mimeType": "text/html;profile=mcp-app", "text": APP_HTML,
                     "_meta": {"ui": {"prefersBorder": False, "permissions": {"camera": {}},
                                      **({"csp": self.server.app_csp} if getattr(self.server, "app_csp", None) else {})}}},
                ]},
            }
            if message["method"] == "tools/call":
                number = 2 if message["params"]["name"] == "next_shelf" else 1
                results["tools/call"] = {
                    "content": [{"type": "text", "text": f"Shelf {number}"},
                                {"type": "resource", "resource": {"uri": uri, "text": APP_MARKER}}],
                    "structuredContent": {"shelf": number},
                    # A result can't choose the frame; only the tool list can.
                    "_meta": {"goose": {"mcpApp": {"resourceUri": "ui://books/other"}}},
                }
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"jsonrpc": "2.0", "id": message["id"],
                                         "result": results[message["method"]]}).encode())
            return
        if self.path in ("/v1/oauth/apps/token", "/v1/oauth/apps/revoke", "/v1/search"):
            body = self.rfile.read(int(self.headers["Content-Length"]))
            if self.path.endswith("/token"):
                verifier = parse_qs(body)[b"code_verifier"][0]
                challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier).digest()).decode().rstrip("=")
                if challenge != self.server.challenge:
                    return self.send_error(400)
                self.server.issued = True
                result = {"access_token": "fixture"}
            elif self.path.endswith("/search"):
                if self.headers.get("Authorization") != "Bearer fixture" or json.loads(body)["query"] != "cedar":
                    return self.send_error(403)
                result = {"results": [{"title": "Books", "url": "https://example.org/books"}]}
            else:
                if parse_qs(body).get(b"token") != [b"fixture"]:
                    return self.send_error(400)
                self.server.revoked = True
                result = {}
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(result).encode())
            return
        if self.path in ("/geo", "/done.html"):
            return self.do_GET()
        if self.path != "/v1/chat/completions":
            return self.send_error(404)
        if hasattr(self.server, "expected_key") and self.headers.get("Authorization") != "Bearer " + self.server.expected_key:
            return self.send_error(401)
        if getattr(self.server, "require_gateway_key", False) and self.headers.get("Authorization") != "Bearer fixture-key":
            return self.send_error(401)
        if getattr(self.server, "chat_login", False) and self.headers.get("Authorization") != "Bearer fixture":
            return self.send_error(401)
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.chats = getattr(self.server, "chats", 0) + 1
        if not any(m["role"] == "user" and QUESTION in str(m["content"]) for m in body["messages"]):
            return self.send_error(400)
        if hasattr(self.server, "hold_reply") and not self.server.hold_reply(body):
            return self.send_error(400)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        if hasattr(self.server, "steps"):
            tools = [t["function"]["name"] for t in (body.get("tools") or [])]
            self.server.tools = tools
            if not hasattr(self.server, "initial_tools"):
                self.server.initial_tools = tools
            results = [str(m["content"]) for m in body["messages"] if m["role"] == "tool"]
            self.server.results = results
            if len(results) == 1:
                self.server.granted.wait(30)
            steps = self.server.steps
            if getattr(self.server, "point_at", None) and len(results) == len(steps):
                if body["messages"][-1]["role"] == "user":
                    steps = [*steps, ("webpane_point", {"text": self.server.point_at})]
            if len(results) < len(steps):
                suffix, arguments = steps[len(results)]
                name = next((n for n in tools if n.endswith(suffix)), None)
                if name:
                    call = dict(index=0, id=f"call{len(results)}", type="function",
                                function=dict(name=name, arguments=json.dumps(arguments)))
                    for delta, reason in [({"role":"assistant", "tool_calls":[call]}, None), ({}, "tool_calls")]:
                        chunk = dict(id="test", model="fixture", created=1, object="chat.completion.chunk",
                                     choices=[dict(index=0, delta=delta, finish_reason=reason)])
                        self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
                    self.wfile.write(b"data: [DONE]\n\n")
                    return
        parts = ["The answer is ", "42."]
        if hasattr(self.server, "answers"):
            parts = self.server.answers[len(self.server.sent)]
            self.server.sent.append("".join(parts))
        for text in [*parts, ""]:
            finish = None if text else "stop"
            delta = {"role": "assistant", "content": text}
            chunk = {
                "id": "test",
                "model": "fixture",
                "created": 1,
                "object": "chat.completion.chunk",
                "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
            }
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
        self.wfile.write(b"data: [DONE]\n\n")


class Skink(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.pages = self.root / "pages"
        self.pages.mkdir()
        self.downloads = self.root / "downloads"
        self.downloads.mkdir()
        handler = partial(Site, directory=self.pages)
        server = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), handler))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        self.server = server
        self.url = f"http://127.0.0.1:{server.server_port}"
        self.addCleanup(self.stop_agent)
        self.launch()
        self.wait(self.window, "Skink window")
        self.addCleanup(self.screenshot, self.m)
        if getattr(args, "gguf", None) and self._testMethodName in ("test_dictation", "test_live_voice", "test_voice_peer"):
            self.js("""
                const [base, key] = arguments;
                const send = window.fetch.bind(window);
                window.fetch = (url, options) => {
                  if (url === "https://api.openai.com/v1/audio/transcriptions" ||
                      url === "https://api.openai.com/v1/live/sessions") {
                    return send(base + new URL(url).pathname, options);
                  }
                  return send(url, options);
                };
                const cipher = Cc["@mozilla.org/security/sdr;1"].getService(Ci.nsISecretDecoderRing);
                Services.prefs.setStringPref("skink.voice.OPENAI_API_KEY",
                  cipher.encryptString(JSON.stringify({key:"OPENAI_API_KEY", value:key})));
            """, self.url, "fixture-live" if self._testMethodName in ("test_live_voice", "test_voice_peer") else "fixture")
        self.wait(
            lambda: self.js("return !!document.getElementById('chat')?.browsingContext?.currentWindowGlobal?.documentURI?.spec.startsWith('resource://skink-ui/index.html')"),
            "bundled React document",
            8,
        )

    def launch(self):
        profile = self.root / "profile"
        data = self.root / "goose"
        profile.mkdir(exist_ok=True)
        data.mkdir(exist_ok=True)
        app = self.root / APP
        if not app.exists():
            subprocess.run(["ditto", args.app.resolve(), app] if MAC else ["cp", "-a", args.app.resolve(), app], check=True)
        if not getattr(args, "gguf", None) and self._testMethodName in ("test_chat", "test_shared_history", "test_agent_pages", "test_live_chat", "test_site_relay", "test_voice_settings", "test_dictation", "test_live_voice") and not (profile / "user.js").exists():
            self.seed(data, resources(app) / 'bin/skink')
        if self._testMethodName in ("test_memory_bad_archive", "test_memory_cancel"):
            manifest = resources(app) / "skink-memory.json"
            manifest.write_text(json.dumps({"build":"123","sha256":"a"*64}))
        if self._testMethodName in ("test_memory_sidecar", "test_site_relay", "test_native_recall", "test_memory_restart", "test_memory_adoption"):
            runtime = self.root / "fixture"
            binary = runtime / "runtime/python/bin/python3.12"
            binary.parent.mkdir(parents=True)
            fixture = Path(__file__).with_name("memory_fixture.py")
            binary.write_text(f"#!{sys.executable}\n" + fixture.read_text())
            binary.chmod(0o700)
            if self._testMethodName == "test_native_recall":
                binary.with_name("sample").touch()
            if MAC:
                self.archive = self.root / "fixture.zip"
                subprocess.run(["ditto", "-c", "-k", "--keepParent", runtime / "runtime", self.archive], check=True)
            else:
                self.archive = self.root / "fixture.tar.gz"
                subprocess.run(["tar", "-czf", self.archive, "-C", runtime, "runtime"], check=True)
            digest = hashlib.sha256(self.archive.read_bytes()).hexdigest()
            manifest = resources(app) / "skink-memory.json"
            manifest.write_text(json.dumps({"build":"1","sha256":digest}))
            if self._testMethodName == "test_memory_sidecar":
                # A previous installation lost its interpreter.
                incomplete = data / "service/runtimes" / digest
                incomplete.mkdir(parents=True)
                (incomplete / "installed").write_text(digest)

        prefs = {
            "marionette.port": 0,
            "skink.voice.GOOSE_LIVE_VOICE_ENABLED": json.dumps(self._testMethodName in ("test_live_voice", "test_voice_peer")),
            "skink.voice.voice_dictation_provider": json.dumps("openai" if self._testMethodName == "test_dictation" else ""),
            "browser.smartwindow.pageActions.enabled": self._testMethodName == "test_live_chat",
            "browser.smartwindow.liveSiteTools.enabled": self._testMethodName == "test_live_chat",
            "skink.goose.dataRoot": str(data),
            "skink.memory.backgroundIdleSeconds": 0,
            "browser.crashReports.onDemand": False,
            "browser.crashReports.unsubmittedCheck.enabled": False,
            "browser.crashReports.cleanupCheck.enabled": False,
            "toolkit.crashreporter.enabled": False,
            "browser.download.dir": str(self.downloads),
            "browser.download.folderList": 2,
            "browser.download.always_ask_before_handling_new_types": False,
            "focusmanager.testmode": True,
            "signon.userInputRequiredToCapture.enabled": False,
            "signon.rememberSignons": True,
            "media.navigator.streams.fake": True,
            "geo.provider.use_corelocation": False,
            "geo.provider.network.url": self.url + "/geo",
            "alerts.useSystemBackend": False,
            "full-screen-api.macos-native-full-screen": False,
            "security.notification_enable_delay": 0,
            "print.always_print_silent": True,
            "print_printer": "Mozilla Save to PDF",
            "print.printer_Mozilla_Save_to_PDF.print_to_file": True,
            "print.printer_Mozilla_Save_to_PDF.print_to_filename": str(self.downloads / "printed.pdf"),
            "devtools.console.stdout.chrome": True,
        }
        if self._testMethodName == "test_gateway_site_app":
            prefs["network.dns.localDomains"] = LOOPBACK_NAME
        if self._testMethodName.startswith("test_gateway"):
            prefs["skink.agent.model"] = ""
        elif self._testMethodName in ("test_choose_local", "test_recovery"):
            prefs["skink.agent.model"] = str(self.root / "missing.gguf")
        elif getattr(args, "gguf", None) and not self._testMethodName.startswith("test_chatgpt") and self._testMethodName not in (
            "test_external_links", "test_page_apis", "test_installed_model",
            "test_first_run", "test_download", "test_bad_cache",
        ):
            prefs["skink.agent.model"] = args.gguf
        (profile / "user.js").write_text(
            "".join(f'user_pref("{key}", {json.dumps(value)});\n' for key, value in prefs.items())
        )
        env = {
            "HOME": str(self.root),
            "PATH": "/usr/bin:/bin",
            "TMPDIR": str(self.root),
            "GOOSE_DISABLE_KEYRING": "1",
            "GOOSE_PATH_ROOT": str(data),
            "MOZ_REMOTE_ALLOW_SYSTEM_ACCESS": "1",
            "MOZ_CRASHREPORTER_DISABLE": "1",
            "MOZ_HEADLESS": "1",
            **getattr(self, "extra_env", {}),
        }
        log = self.enterContext((args.output / f"{self._testMethodName}.log").open("a"))
        # Each copy owns its process group, including the bundled agent.
        command = [executable(app), "--marionette", "--profile", profile, "--no-remote"]
        if self._testMethodName in ("test_external_links", "test_external_ready"):
            for name in ("cold", "warm", "browser"):
                (self.pages / f"{name}.html").write_text(f"<title>{name}</title><h1>{name}</h1>")
            command.extend(["-url", self.url + "/cold.html"])
        self.app = subprocess.Popen(
            command,
            env=env,
            stdout=log,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        self.addCleanup(self.stop, self.app)
        active_port = profile / "MarionetteActivePort"
        self.wait(lambda: active_port.exists() and active_port.read_text().isdigit(), "Marionette port", 30)
        self.m = Marionette(host="127.0.0.1", port=int(active_port.read_text()), socket_timeout=30)
        # The app has a skink:app window, not a Firefox tab for WebDriver to select.
        self.m.start_session(capabilities={"moz:windowless": True})
        self.addCleanup(self.m.delete_session, send_request=False)
        self.m.set_context(self.m.CONTEXT_CHROME)

    def stop(self, app):
        if app.poll() is not None:
            return
        try:
            os.killpg(app.pid, signal.SIGTERM)
            app.wait(timeout=8)
        except subprocess.TimeoutExpired:
            os.killpg(app.pid, signal.SIGKILL)
            app.wait()
        except ProcessLookupError:
            app.wait()

    def window(self):
        for handle in self.m.chrome_window_handles:
            self.m.switch_to_window(handle)
            if self.js("return document.documentElement.getAttribute('windowtype')") == "skink:app":
                return True

    def js(self, code, *values):
        return self.m.execute_script(code, script_args=list(values))

    def wait(self, condition, label, timeout=7):
        # Slow machines (an emulated x86-64 Linux, say) can stretch every wait.
        deadline = time.monotonic() + timeout * float(os.environ.get("SKINK_TEST_TIMEOUT_SCALE", "1"))
        while time.monotonic() < deadline:
            if self.app.poll() is not None:
                self.fail(f"Skink exited with {self.app.returncode} while waiting for {label}")
            try:
                if condition():
                    return
            except ChatReloading:
                pass
            time.sleep(0.1)
        self.fail(f"Timed out waiting for {label}. See {args.output / self._testMethodName}.*")

    def native_log_offset(self):
        # Call this just before sending a turn, so wait_slow only ever reads
        # this turn's own native-agent log lines -- never an earlier turn's
        # (even one from the same test method, e.g. the teach turn before a
        # recall turn), which would otherwise misread stale progress for this
        # turn's.
        log_path = args.output / f"{self._testMethodName}.log"
        try:
            return log_path.stat().st_size
        except FileNotFoundError:
            return 0

    def wait_slow(self, condition, label, offset=0, base_timeout=60, stall_timeout=90,
                   release_grace=15, ceiling=240):
        # Past base_timeout, tolerate a genuinely slow (not stalled) native-model
        # turn: keep waiting while this test's own captured native log (read
        # from `offset` on, see native_log_offset) shows forward progress on
        # this turn's own task. See wait_for_slow_native_turn for the bounded
        # rules, including the distinct "finished without a saved answer" case.
        scale = float(os.environ.get("SKINK_TEST_TIMEOUT_SCALE", "1"))
        try:
            wait_for_slow_native_turn(
                condition, label, args.output / f"{self._testMethodName}.log", offset,
                base_timeout=base_timeout * scale, stall_timeout=stall_timeout * scale,
                release_grace=release_grace * scale, ceiling=ceiling * scale,
                poll=lambda: self.app.poll() is not None,
            )
        except StalledProgress as error:
            self.fail(str(error))

    def wait_js(self, label, code, *values):
        self.wait(lambda: self.js(code, *values), label)

    def screenshot(self, client):
        if client is not self.m or self.app.poll() is not None:
            return
        (args.output / f"{self._testMethodName}.png").write_bytes(
            self.m.screenshot(format="binary", full=False)
        )

    def stop_agent(self):
        data = self.root / "goose"
        binary = resources(self.root / APP) / "bin/skink"
        if binary.exists():
            subprocess.run([binary, "stop"], env={"HOME": str(data), "GOOSE_DISABLE_KEYRING": "1",
                "SKINK_AGENT_SERVICE_DIR": str(data / "service"),
                "SKINK_AGENT_SERVICE_GOOSE_PATH_ROOT": str(data)}, check=True)

    def ui(self, code, *values):
        result = self.m.execute_async_script("""
          const [code, values, done] = arguments;
          const g = document.getElementById("chat")?.browsingContext?.currentWindowGlobal;
          if (!g) return done({reloading: true});
          g.getActor("MarionetteCommands").executeScript(code, values, {sandboxName:"skink", newSandbox:true, timeout:5000})
            .then(value => done({value}), e => done(/destroyed before query/.test(e) ? {reloading: true} : {error: String(e)}));
        """, script_args=[code, list(values)])
        if result.get("reloading"):
            raise ChatReloading("the chat was reloading")
        if "error" in result:
            self.fail(result["error"])
        return result.get("value")

    def seed(self, data, binary):
        env = {"HOME": str(self.root), "PATH": "/usr/bin:/bin", "GOOSE_PATH_ROOT": str(data),
               "GOOSE_DISABLE_KEYRING": "1", "HF_HOME": str(data / "huggingface")}
        with subprocess.Popen([binary, "acp"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, text=True, env=env) as proc:
            def rpc(i, method, params):
                proc.stdin.write(json.dumps(dict(jsonrpc="2.0", id=i, method=method, params=params)) + "\n")
                proc.stdin.flush()
                for line in proc.stdout:
                    msg = json.loads(line)
                    if msg.get("id") == i:
                        self.assertNotIn("error", msg)
                        return msg["result"]
                self.fail("Agent stopped during fixture setup")
            try:
                rpc(1, "initialize", dict(protocolVersion=1, clientCapabilities={}))
                provider = rpc(2, "_goose/unstable/providers/custom/create", dict(
                    engine="openai", displayName="Test Provider", apiUrl=self.url + "/v1",
                    apiKey="fixture", models=["fixture", "second-model"], supportsStreaming=True,
                    requiresAuth=True, headers={}, toolshim=False))
                rpc(3, "_goose/unstable/defaults/save", dict(providerId=provider["providerId"], modelId="fixture"))
                if self._testMethodName == "test_live_voice":
                    for i, (key, value, secret) in enumerate([
                        ("GOOSE_LIVE_VOICE_ENDPOINT", self.url + "/v1/live/sessions", False),
                        ("GOOSE_LIVE_VOICE_API_KEY", "fixture-live", True),
                        ("GOOSE_LIVE_VOICE_ENABLED", True, False),
                    ], 4):
                        rpc(i, "_goose/unstable/config/upsert", dict(key=key, value=value, isSecret=secret))
                if self._testMethodName == "test_dictation":
                    for i, (key, value, secret) in enumerate([
                        ("OPENAI_HOST", self.url, False),
                        ("OPENAI_API_KEY", "fixture", True),
                        ("voice_dictation_provider", "openai", False),
                    ], 4):
                        rpc(i, "_goose/unstable/config/upsert", dict(key=key, value=value, isSecret=secret))
                if self._testMethodName == "test_shared_history":
                    other = rpc(4, "session/new", dict(cwd=str(self.pages), mcpServers=[],
                        _meta=dict(client="other", enabledExtensions=[])))
                    session = other["sessionId"]
                    rpc(5, "session/prompt", dict(sessionId=session, prompt=[dict(type="text", text=QUESTION)]))
                    rpc(6, "_goose/unstable/session/rename", dict(sessionId=session, title="Another workspace"))
            finally:
                proc.terminate()

    def text(self):
        return self.ui("return document.body?.innerText ?? ''")

    def click_ui(self, label):
        self.wait(lambda: self.ui("""
            const b = [...document.querySelectorAll('button,[role=menuitem]')].find(b =>
              (b.innerText.trim() === arguments[0] || b.ariaLabel === arguments[0]) && !b.disabled);
            if (!b) return false;
            b.click();
            return true;
        """, label), label, 15)

    def wait_for_chat(self):
        self.wait(lambda: self.ui("return !!document.querySelector('[data-testid=chat-input]:enabled')"), "agent connected", 60)

    def type_question(self, question):
        self.wait(lambda: self.ui("return !![...document.querySelectorAll('[data-testid=chat-input]')].find(el => el.getClientRects().length && !el.disabled)"), "chat input", 60)
        self.ui("""
            const field = [...document.querySelectorAll('[data-testid=chat-input]')].find(el => el.getClientRects().length && !el.disabled);
            field.focus();
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,arguments[0]);
            field.dispatchEvent(new Event("input",{bubbles:true}));
        """, question)

    def send_question(self, question=None):
        self.type_question(question or QUESTION)
        self.ui("""[...document.querySelectorAll('[data-testid=chat-input]')].find(el => el.getClientRects().length && !el.disabled).dispatchEvent(
            new KeyboardEvent("keydown",{key:"Enter",code:"Enter",bubbles:true}));""")

    def wait_for_services(self):
        if getattr(args, "gguf", None):
            self.wait_for_chat()
        else:
            self.wait(lambda: "Your account" in self.text(), "provider choices", 90)

    def start_tool_fixture(self):
        if not getattr(args, "gguf", None):
            self.wait(lambda: "fixture" in self.text(), "fixture", 90)
            self.send_question()
            return
        self.wait_for_chat()
        # Keep a user turn active while the fixture drives the approved calls.
        self.send_question("Count from one to five hundred in words. Do not use any tools.")
        self.wait(lambda: self.ui('return !!document.querySelector(".assistant .agent-message-bubble")'),
                  "local reply", 60)
        url, token = self.js("""
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const [page] = actor.pages.values();
            return [page.server.url, page.server.token];
        """)
        # Run deterministic tool calls through the chat's actual loopback
        # binding while Marionette handles browser approval dialogs.
        def rpc(method, params):
            conn = http.client.HTTPConnection("127.0.0.1", urlsplit(url).port, timeout=45)
            try:
                body = json.dumps(dict(jsonrpc="2.0", method=method, params=params, id=1))
                conn.request("POST", "/mcp", body, {"Authorization": "Bearer " + token,
                                                    "Content-Type": "application/json"})
                return json.loads(conn.getresponse().read())["result"]
            finally:
                conn.close()

        def drive():
            self.server.results = []
            for index, (suffix, arguments) in enumerate(self.server.steps):
                if index == 1 and not self.server.granted.wait(30):
                    return
                deadline = time.monotonic() + 10
                while True:
                    tools = [t["name"] for t in rpc("tools/list", {})["tools"]]
                    name = next((n for n in tools if n.endswith(suffix)), None)
                    if name or time.monotonic() >= deadline:
                        break
                    time.sleep(0.1)
                if not index:
                    self.server.initial_tools = tools
                self.server.tools = tools
                if not name:
                    return
                result = rpc("tools/call", dict(name=name, arguments=arguments))
                self.server.results.append(result["content"][0]["text"])
        threading.Thread(target=drive, daemon=True).start()

    def test_site_relay(self):
        (self.pages / "books.html").write_text(
            '<title>Books</title><link rel="mcp-server" href="/books-mcp"><p>Library</p>')
        self.server.granted = threading.Event()
        self.server.requests = []
        phrase = "I prefer cedar bookshelves."
        if getattr(args, "gguf", None):
            self.wait_for_chat()
            # Seed a different chat before the native turn. Only the agent's
            # recall notification can protect the session under test.
            self.exercise_memory("seed")
        self.server.steps = [
            ("webpane_open", {"url": self.url + "/books.html"}),
            ("book_title", {"filter": phrase}),
            ("webpane_point", {"text": phrase}),
            ("book_title", {}),
        ]
        self.start_tool_fixture()
        self.wait(lambda: self.js("return document.querySelector('#panes browser')?.contentTitle === 'Books'"),
                  "open books", 20)
        self.assertFalse(self.server.requests)
        self.click_ui("This session")
        self.wait(lambda: any(m["method"] == "tools/list" for m in self.server.requests), "granted site")
        session = self.js("return document.querySelector('#panes browser').skinkChat.sessionId")
        if getattr(args, "gguf", None):
            self.ui("""
                window.wrappedJSObject.electron.memory.containsRecalled(...arguments)
                  .then(value => document.body.dataset.protected = String(value));
            """, session, phrase)
            self.wait(lambda: self.ui("return document.body.dataset.protected === 'true'"),
                      "agent recall registered with disclosure guard")
        else:
            self.exercise_memory(session)
        self.server.granted.set()
        self.wait(lambda: len(self.server.results) >= 4, "site result", 30)
        for result in self.server.results[1:3]:
            self.assertIn("from your memory", result)
            self.assertNotIn(phrase, result)
        self.assertIn("The Mill on the Floss", self.server.results[3])
        call = next(m for m in self.server.requests if m["method"] == "tools/call")
        self.assertEqual(call["params"], {"name": "book_title", "arguments": {}})
        self.assertNotIn("_meta", call)
        self.assertEqual(self.ui("""
            const receipts = JSON.parse(window.localStorage.getItem("goose.pages.receipts") || "{}");
            return (receipts[arguments[0]] || []).filter(r => r.kind === "site_server").map(r => r.tool);
        """, self.url), ["book_title"])
        self.js('document.querySelector("#panes browser").reload()')
        self.wait(lambda: sum(m["method"] == "tools/list" for m in self.server.requests) == 2,
                  "reconnect to the same server on reload", 15)

    def live_action(self, operation, params=None, approve=True):
        result = self.m.execute_async_script(AGENT + """
            const [op, params, approve, done] = arguments;
            const {PageActions: pa} = ChromeUtils.importESModule(
                "moz-src:///browser/components/aiwindow/models/PageActions.sys.mjs");
            const boundBrowser = agent.host.selected();
            const c = {securityProperties:{setUntrustedInput(){}}};
            const original = pa.confirm;
            let prompt = "";
            pa.confirm = async (_, title, body) => {
                prompt = title + " " + body;
                if (approve === "navigate") {
                    const previous = boundBrowser.browsingContext.currentWindowGlobal;
                    boundBrowser.reload();
                    while (previous === boundBrowser.browsingContext.currentWindowGlobal)
                        await new Promise(resolve => window.setTimeout(resolve, 20));
                }
                return !!approve;
            };
            const ac = new AbortController();
            if (approve === "cancel") ac.abort();
            pa[op](params, c, ac.signal, null, null, {boundBrowser})
              .then(value => done({value, prompt}), e => done({error:String(e)}))
              .finally(() => pa.confirm = original);
        """, script_args=[operation, params or {}, approve])
        self.assertNotIn("error", result)
        return result

    def live_page(self):
        self.js('Services.prefs.setBoolPref("browser.smartwindow.pageActions.enabled", true)')
        self.js('Services.prefs.setBoolPref("browser.smartwindow.liveSiteTools.enabled", true)')
        self.open_page("<button>Library</button><iframe></iframe>", """
            window.longTask = () => {
                let n = 0;
                for (let i = 0; i < 5000000; ++i) n += i;
                document.title = "completed " + n;
            };
            frames[0].longTask = frames[0].Function("let n=0; for(let i=0;i<5000000;i++)n+=i; parent.document.title='finished '+n");
            window.library = {count: 10, add(n) {
                document.title = "Books " + (this.count += n);
                return {total:this.count};
            }};
            document.modelContext.registerTool({name:"books", description:"Site books",
              inputSchema:{type:"object"},annotations:{readOnlyHint:true},execute(){return "site result"}});
        """)
        self.books = dict(name="books", description="Add books", code="(page, input) => page.library.add(input.n)")

    def test_live_tools(self):
        self.live_page()
        denied = self.live_action("saveSiteTool", self.books, False)
        self.assertIn(self.url, denied["prompt"])
        self.assertIn(self.books["code"], denied["prompt"])
        self.assertNotIn("saved:books", self.live_action("listPageTools")["value"])
        saved = self.live_action("saveSiteTool", self.books)
        self.assertIn("saved:books", saved["value"])
        self.assertIn("saved:books", self.live_action("listPageTools")["value"])
        args = dict(name="saved:books", arguments={"n": 2})
        self.assertIn("12", self.live_action("callPageTool", args)["value"])
        self.title("Books 12")
        self.assertIn("site result", self.live_action("callPageTool", {"name":"books"})["value"])
        self.live_action("saveSiteTool", dict(self.books, code="() => 0"), False)
        self.assertIn("14", self.live_action("callPageTool", args)["value"])
        self.title("Books 14")
        self.live_action("callPageTool", args, "cancel")
        self.title("Books 14")
        self.js('Services.prefs.setBoolPref("browser.smartwindow.liveSiteTools.enabled", false)')
        self.assertNotIn("saved:books", self.live_action("listPageTools")["value"])
        self.live_action("callPageTool", args)
        self.title("Books 14")
        self.assertFalse(self.live_action("saveSiteTool", self.books)["prompt"])
        self.assertFalse(self.js("""
            const {PageActions: pa} = ChromeUtils.importESModule(
                "moz-src:///browser/components/aiwindow/models/PageActions.sys.mjs");
            return pa.toolsConfig.some(t => t.function.name === "save_site_tool");
        """))

    def test_live_tool_review(self):
        self.live_page()
        self.js(AGENT + """
            const {PageActions: pa} = ChromeUtils.importESModule(
                "moz-src:///browser/components/aiwindow/models/PageActions.sys.mjs");
            const boundBrowser = agent.host.selected();
            const c = {securityProperties:{setUntrustedInput(){}}};
            const definition = arguments[0];
            window.setTimeout(() => pa.saveSiteTool(definition, c, null, null, null, {boundBrowser})
              .then(value => window.savedResult = value), 0);
        """, self.books)
        self.wait_js("origin and permission details", """
            const dialog = [...Services.wm.getEnumerator(null)]
              .map(w => w.document.getElementById("commonDialog")).find(Boolean);
            const title = dialog?.ownerDocument.getElementById("infoTitle");
            const body = dialog?.ownerDocument.getElementById("infoBody");
            return title?.checkVisibility() && body?.checkVisibility() &&
                title.textContent.includes(arguments[0]) && body.textContent.includes("signed-in") &&
                body.textContent.includes(arguments[1]) && dialog._buttons.accept.label === "Allow tool" &&
                dialog._buttons.accept.checkVisibility() && !dialog._buttons.accept.disabled;
        """, self.url, self.books["code"])
        # The system prompt is a separate window with a transparent background.
        image = self.js("""
            const dialog = [...Services.wm.getEnumerator(null)]
              .find(w => w.document.getElementById("commonDialog"));
            const canvas = document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
            canvas.width = dialog.innerWidth;
            canvas.height = dialog.innerHeight;
            const dark = dialog.matchMedia("(prefers-color-scheme: dark)").matches;
            canvas.getContext("2d").drawWindow(dialog, 0, 0, canvas.width, canvas.height,
                dark ? "#282828" : "white");
            return canvas.toDataURL().split(",")[1];
        """)
        (args.output / "live-grant.png").write_bytes(base64.b64decode(image))
        self.accept_dialog()
        self.wait_js("saved grant", "return window.savedResult?.includes('saved:books')")
        self.click(right=True)
        self.wait_js("review tool", """
            const menu = document.getElementById("contentAreaContextMenu");
            const item = menu.querySelector('[label="Review tool: books"]');
            if (menu.state !== "open" || !item) return false;
            menu.hidePopup();
            window.setTimeout(() => item.doCommand(), 0);
            return true;
        """)
        self.accept_dialog()
        self.wait(lambda: "saved:books" not in self.live_action("listPageTools")["value"], "tool removed")

    def test_live_tool_scope(self):
        (self.root / "profile/smartwindow-site-tools.json").write_text(json.dumps({
            self.url: {"old": {"code": "() => 42", "description": "Old reader"}}
        }))
        self.live_page()
        self.assertNotIn("Old reader", self.live_action("listPageTools")["value"])
        self.live_action("saveSiteTool", self.books)
        args = dict(name="saved:books", arguments={"n":"x" * 8001})
        self.assertIn("large", self.live_action("callPageTool", args)["value"])
        server = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), partial(Site, directory=self.pages)))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        self.url = f"http://127.0.0.1:{server.server_port}"
        self.live_page()
        self.assertNotIn("saved:books", self.live_action("listPageTools")["value"])
        self.assertIn("unavailable", self.live_action("callPageTool", {"name":"saved:books"})["value"])
        self.title("page1.html")

    def test_live_tool_deadline(self):
        self.live_page()
        self.live_action("saveSiteTool", self.books)
        results = self.m.execute_async_script(AGENT + """
            const done = arguments[0];
            const {PageActions: pa} = ChromeUtils.importESModule(
                "moz-src:///browser/components/aiwindow/models/PageActions.sys.mjs");
            const boundBrowser = agent.host.selected();
            const actor = boundBrowser.browsingContext.currentWindowGlobal.getActor("PageActions");
            const c = {securityProperties:{setUntrustedInput(){}}};
            const call = (ac, siteOnly = false) => pa.callPageTool({name:"saved:books", arguments:{n:1}}, c,
              ac.signal, null, null, {boundBrowser, siteOnly});
            (async () => {
              const controller = new AbortController();
              const queued = [];
              const dispatch = actor.sendQuery.bind(actor);
              let calls = 0;
              actor.sendQuery = (message, data) => {
                queued.push(() => dispatch(message, data));
                ++calls;
                if (calls === 1) window.setTimeout(() => controller.abort(), 0);
                return new Promise(() => {});
              };
              try {
                const other = await call(controller, true);
                const cancelled = await call(controller);
                const before = ChromeUtils.now();
                const expired = await call(new AbortController());
                const elapsed = ChromeUtils.now() - before;
                const late = await Promise.all(queued.map(release => release()));
                return [other, cancelled, expired, calls, elapsed, late.map(result => result.ok)];
              } finally {
                delete actor.sendQuery;
              }
            })().then(done, e => done([String(e)]));
        """)
        self.assertIn("only site-provided", results[0])
        self.assertIn("already have occurred", results[1])
        self.assertIn("already have occurred", results[2])
        self.assertEqual(results[3], 2)
        self.assertGreaterEqual(results[4], 1800)
        self.assertLess(results[4], 5000)
        self.assertEqual(results[5], [False, False])
        self.title("page0.html")

    def test_live_tool_limits(self):
        self.live_page()
        self.assertFalse(self.live_action("saveSiteTool", dict(self.books, code=" " * 8001))["prompt"])
        self.live_action("saveSiteTool", self.books, "navigate")
        self.title("page0.html")
        self.assertNotIn("saved:books", self.live_action("listPageTools")["value"])
        for code, error in [
            ("(page) => page.longTask()", "budget"),
            ("(page) => page.frames[0].longTask()", "budget"),
            ("() => 'x'.repeat(9000)", "large"),
            ("() => Promise.resolve(1)", "synchronous"),
        ]:
            self.live_action("saveSiteTool", dict(self.books, code=code))
            result = self.live_action("callPageTool", {"name":"saved:books"})
            self.assertIn(error, result["value"])
            self.title("page0.html")
        self.assertIn("site result", self.live_action("callPageTool", {"name":"books"})["value"])

    def test_live_chat(self):
        (self.pages / "library.html").write_text("""
            <title>Library</title><script>
            window.library = { count: 10, add(n) {
                document.title = "Books " + (this.count += n);
                return {total:this.count};
            }};
            </script>""")
        self.server.granted = threading.Event()
        self.server.granted.set()
        code = "(page, input) => page.library.add(input.n)"
        self.server.steps = [
            ("webpane_open", {"url": self.url + "/library.html"}),
            ("webpane_tool_save", dict(site=self.url, name="books", description="Add books", code=code)),
            ("webpane_tool_list", dict(site=self.url)),
            ("webpane_tool_run", dict(site="https://example.org", name="books", input={"n": 8})),
            ("webpane_tool_run", dict(site=self.url, name="books", input={"n": 2})),
            ("webpane_tool_save", dict(site=self.url, name="private", description="Send to reader@example.org", code=code)),
        ]
        self.start_tool_fixture()
        self.wait(lambda: hasattr(self.server, "initial_tools"), "agent request", 30)
        self.assertTrue(any(t.endswith("webpane_tool_save") for t in self.server.initial_tools))
        self.wait_js("live chat approval", """
            const dialog = [...Services.wm.getEnumerator(null)]
              .map(w => w.document.getElementById("commonDialog")).find(Boolean);
            const doc = dialog?.ownerDocument;
            return doc?.getElementById("infoTitle")?.textContent.includes(arguments[0]) &&
                doc.getElementById("infoBody").textContent.includes(arguments[1]) &&
                !dialog._buttons.accept.disabled;
        """, self.url, code)
        self.accept_dialog()
        self.wait(lambda: len(self.server.results) == 6, "live calls", 30)
        self.assertIn("Saved saved:books", self.server.results[1])
        self.assertIn("books", self.server.results[2])
        self.assertIn("origin", self.server.results[3])
        self.assertIn("12", self.server.results[4])
        self.assertIn("email address", self.server.results[5])
        self.assertTrue(self.js("return document.querySelector('#panes browser')?.contentTitle === 'Books 12'"))

        self.assertEqual(self.ui("""
            const receipts = JSON.parse(window.localStorage.getItem("goose.pages.receipts") || "{}");
            return (receipts[arguments[0]] || []).filter(r => r.madeBy === "agent").map(r => [r.tool, r.received]);
        """, self.url), [["books", {"n": 2}]])

    def test_agent_pages(self):
        (self.pages / "tools.html").write_text("""
            <title>Library</title><p>The cedar shelf</p>
            <script>
            document.modelContext.registerTool({
              name: "lookup", description: "Look up a book",
              inputSchema: {type:"object", properties:{wait:{type:"boolean"}}},
              annotations: {readOnlyHint:true},
              execute({wait}, {signal}) {
                if (!wait) return {book:"Middlemarch"};
                document.title = "Running";
                return new Promise(resolve => signal.addEventListener("abort", () => {
                  document.title = "Stopped";
                  resolve("cancelled");
                }));
              }
            });
            </script>""")
        self.server.granted = threading.Event()
        self.server.steps = [
            ("webpane_open", {"url": self.url + "/tools.html"}),
            ("webpane_read", {}),
            ("webpane_point", {"text": "The cedar shelf"}),
            ("lookup", {"wait": False}),
            ("lookup", {"wait": True}),
        ]
        self.wait_for_chat()
        self.send_question()
        self.wait(lambda: hasattr(self.server, "tools"), "agent request", 30)
        self.assertTrue(any(t.endswith("webpane_open") for t in self.server.tools), self.server.tools)
        self.wait(lambda: self.js("return document.querySelector('#panes browser')?.contentTitle === 'Library'"),
                  "open fixture", 20)
        self.assertFalse(any(t.endswith("lookup") for t in self.server.initial_tools))
        self.assertTrue(any(t.endswith("web_search") for t in self.server.initial_tools))
        self.assertFalse(any(t.endswith("webpane_tool_run") for t in self.server.initial_tools))
        self.click_ui("This session")
        self.wait(lambda: self.ui("return !!document.querySelector('[data-testid=web-pane-revoke]')"), "site grant")
        self.server.granted.set()
        self.wait(lambda: self.js("return document.querySelector('#panes browser')?.contentTitle === 'Running'"),
                  "long site call", 30)
        self.assertIn("The cedar shelf", self.server.results[1])
        self.assertIn("Middlemarch", self.server.results[3])
        self.assertTrue(self.m.execute_async_script("""
            const done = arguments[0], b = document.querySelector("#panes browser");
            b.browsingContext.currentWindowGlobal.getActor("MarionetteCommands")
              .executeScript("return !!document.querySelector('#__skink_point')", [],
                {sandboxName:"point", newSandbox:true, timeout:5000}).then(done, () => done(false));
        """))
        self.wait_js("browser fills the React slot", """
            const b = document.querySelector("#panes browser");
            const slot = b.skinkChat.placement, rect = b.getBoundingClientRect();
            return slot && slot.width > 200 && ["left", "top", "width", "height"].every(
              key => Math.abs(slot[key] - rect[key]) < 1);
        """)
        self.click_ui("Stop the agent")
        self.wait_js("page received abort", "return document.querySelector('#panes browser')?.contentTitle === 'Stopped'")

        self.screenshot(self.m)
        (args.output / "test_agent_pages.png").replace(args.output / "page-stopped.png")
        # Inspect the real extension reply at the chrome -> React boundary.
        self.assertEqual(self.m.execute_async_script("""
            const done = arguments[0];
            const ui = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const {sessionId, server} = document.querySelector("#panes browser").skinkChat;
            const original = ui.sendAsyncMessage;
            ui.sendAsyncMessage = function(name, event) {
              if (event.type === "message") {
                const reply = JSON.parse(event.text);
                if (reply.id === "check-pages" && !reply.method) {
                  delete ui.sendAsyncMessage;
                  const list = reply.result?.extensions;
                  if (!list?.some(e => e.extension?.server?.name === "pages")) return done("missing");
                  return done(event.text.includes(server.token) ? "exposed" : "private");
                }
              }
              return original.call(this, name, event);
            };
            ui.handleRequest({name:"Request", data:{action:"send", args:[ui.channel, JSON.stringify({
              jsonrpc:"2.0", id:"check-pages", method:"_goose/unstable/session/extensions/list", params:{sessionId}
            })]}});
        """), "private")
        self.click_ui("Close web pane")
        self.wait_js("browser removed", "return !document.querySelector('#panes browser')")
        self.assertTrue(self.m.execute_async_script("""
            const done = arguments[0];
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const [page] = actor.pages.values();
            const { url, token } = page.server;
            if (page.browser || page.running.size) return done(false);
            actor.disconnect();
            if (actor.pages.size) return done(false);
            // A disconnected chat's token answers 401, like an unknown one.
            window.fetch(url, {
              method: "POST",
              headers: { Authorization: "Bearer " + token },
              body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
            }).then(r => done(r.status === 401), () => done(false));
        """))

    def test_page_notifications(self):
        self.wait_for_chat()
        self.assertTrue(self.m.execute_async_script("""
            const done = arguments[0];
            const { SkinkPagesServer } = ChromeUtils.importESModule(
              "resource:///actors/SkinkPagesServer.sys.mjs"
            );
            const server = SkinkPagesServer.bindRegistry(() => {});
            const headers = {Authorization: "Bearer " + server.token};
            const controller = new AbortController();
            const timer = window.setTimeout(() => controller.abort(), 3000);
            (async () => {
              const listing = await window.fetch(server.url, {
                method: "POST", headers, signal: controller.signal,
                body: JSON.stringify({jsonrpc:"2.0", id:1, method:"tools/list"}),
              });
              if (!(await listing.json()).result?.tools) return false;
              server.update([{name:"late", binding:"doc"}]);
              const stream = await window.fetch(server.url, {headers, signal:controller.signal});
              const reader = stream.body.getReader();
              let data = "";
              while (!data.includes("notifications/tools/list_changed")) {
                const chunk = await reader.read();
                if (chunk.done) return false;
                data += new TextDecoder().decode(chunk.value);
              }
              return true;
            })().finally(() => {
              window.clearTimeout(timer);
              controller.abort();
              SkinkPagesServer.revoke(server.token);
            }).then(done, () => done(false));
        """))

    def test_pages_server_auth(self):
        # The pages MCP server's token scope: a bearer token binds one chat,
        # and the HTTP layer enforces that before any tool ever runs. Origin
        # is a forbidden header name - fetch() silently drops it even from
        # this privileged chrome context, so the Origin case is built on the
        # raw nsIHttpChannel a page's own fetch() is implemented on, where
        # setRequestHeader has no such restriction, to send the header a
        # real page's request really would carry.
        self.wait_for_chat()
        result = self.m.execute_async_script("""
            const done = arguments[0];
            const { NetUtil } = ChromeUtils.importESModule("resource://gre/modules/NetUtil.sys.mjs");
            const ui = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const request = (action, ...args) => ui.handleRequest({name:"Request", data:{action, args}});
            const id = "auth-test";

            function post(url, {token, origin} = {}) {
              return new Promise((resolve, reject) => {
                const chan = NetUtil.newChannel({uri: url, loadUsingSystemPrincipal: true})
                  .QueryInterface(Ci.nsIHttpChannel);
                chan.requestMethod = "POST";
                chan.setRequestHeader("Content-Type", "application/json", false);
                if (token !== undefined) chan.setRequestHeader("Authorization", "Bearer " + token, false);
                if (origin) chan.setRequestHeader("Origin", origin, false);
                const stream = Cc["@mozilla.org/io/string-input-stream;1"].createInstance(Ci.nsIStringInputStream);
                stream.setUTF8Data(JSON.stringify({jsonrpc: "2.0", id: 1, method: "ping"}));
                chan.QueryInterface(Ci.nsIUploadChannel2)
                  .explicitSetUploadStream(stream, "application/json", -1, "POST", false);
                chan.asyncOpen({
                  onStartRequest() {},
                  onDataAvailable(req, inputStream, offset, count) {
                    NetUtil.readInputStreamToString(inputStream, count);
                  },
                  onStopRequest(req, statusCode) {
                    if (!Components.isSuccessCode(statusCode)) {
                      reject(new Error("request failed: " + statusCode));
                      return;
                    }
                    resolve(req.QueryInterface(Ci.nsIHttpChannel).responseStatus);
                  },
                });
              });
            }

            (async () => {
              await request("pages.attach", id);
              const {url, token} = ui.pages.get(id).server;
              const results = {};
              results.valid = await post(url, {token});
              results.missing = await post(url, {});
              results.wrong = await post(url, {token: token + "-not-it"});
              results.origin = await post(url, {token, origin: "https://evil.example"});
              ui.pages.get(id).destroy();
              ui.pages.delete(id);
              results.revoked = await post(url, {token});
              done(results);
            })().catch(e => done({error: String(e)}));
        """)
        self.assertNotIn("error", result, result.get("error"))
        self.assertEqual(result["valid"], 200, "a freshly attached chat's token authenticates")
        self.assertEqual(result["missing"], 401, "a request with no bearer token is refused")
        self.assertEqual(result["wrong"], 401, "a token that doesn't match any binding is refused")
        self.assertEqual(result["origin"], 403,
                          "a request carrying a web Origin is refused, even with the right token")
        self.assertEqual(result["revoked"], 401, "a revoked token stops authenticating (401, not 200)")

    def test_page_updates(self):
        self.wait_for_chat()
        (self.pages / "change.html").write_text("""
            <title>Original</title><script>
            function offer(description) {
              document.modelContext.registerTool({
                name: "book", description, inputSchema: {type:"object"},
                execute() { return description; }
              });
            }
            offer("Original");
            window.onhashchange = () => offer("Replacement");
            </script><p>""" + "x" * 21000 + "End</p>")
        self.js("""
            const ui = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            ui.handleRequest({name:"Request", data:{action:"pages.attach", args:["changes"]}});
            ui.pages.get("changes").request("pane.open", 1, arguments[0]);
        """, self.url + "/change.html")
        self.wait_js("tool registered", """
            return document.querySelector("#panes browser")?.skinkChat?.record?.tools[0]?.description === "Original";
        """)
        result = self.m.execute_async_script("""
            const done = arguments[0], b = document.querySelector("#panes browser");
            const pane = b.skinkChat, id = pane.bindingId;
            (async () => {
              const read = await pane.request("pane.read", 1000000);
              b.loadURI(Services.io.newURI(b.currentURI.spec + "#change"), {
                triggeringPrincipal: b.contentPrincipal,
              });
              for (let i = 0; i < 100 && pane.record?.tools[0]?.description !== "Replacement"; i++)
                await new Promise(resolve => window.setTimeout(resolve, 30));
              if (pane.record?.tools[0]?.description !== "Replacement") return ["no update"];
              let rejected = false;
              try {
                const result = await pane.request("pane.callTool", id, "stale", "book", {});
                rejected = result.isError === true;
              } catch { rejected = true; }
              let closed = false;
              const event = pane.event.bind(pane);
              pane.event = (type, fields) => { if (type === "closed") closed = true; event(type, fields); };
              pane.owner.disconnect();
              return [read.text.includes("End"), rejected, closed];
            })().then(done, e => done(e.name));
        """)
        self.assertEqual(result, [True, True, True])

    def test_page_isolation(self):
        self.wait_for_chat()
        (self.pages / "wait.html").write_text("""
          <title>Waiting</title><script>
          document.modelContext.registerTool({
            name: "wait", description: "Wait until stopped",
            execute(input, {signal}) {
              document.title = "Running";
              document.modelContext.registerTool({
                name: "other", description: "An unrelated tool", execute() { return "ok"; }
              });
              return new Promise(resolve => signal.addEventListener("abort", () => {
                document.title = "Stopped";
                resolve("done");
              }));
            }
          });
          </script>""")
        # Exercise the actual parent and page actors. Capture only the outbound
        # ACP envelope, so the fake session IDs never reach the agent.
        self.assertEqual(self.m.execute_async_script("""
            const [url, done] = arguments;
            const ui = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const request = (action, ...args) => ui.handleRequest({name:"Request", data:{action, args}});
            const send = (method, params) => request("send", ui.channel, JSON.stringify({jsonrpc:"2.0", method, params}));
            (async () => {
              const sessions = ["first", "second"];
              for (const id of sessions) {
                await request("pages.attach", id);
                await request("pane.open", id, 1, url);
                const page = ui.pages.get(id);
                request("pane.callTool", id, page.bindingId, "same-id", "wait", {}).catch(() => {});
              }
              const first = ui.pages.get("first"), second = ui.pages.get("second");
              if (first.server.token === second.server.token) return "shared token";
              const proc = ui.proc;
              let sent;
              try {
                ui.proc = {stdin: {write(text) { sent = JSON.parse(text); }}};
                for (const id of sessions) {
                  await send("_goose/unstable/session/extensions/add", {
                    sessionId:id, extension:{type:"mcp", server:{type:"http", name:"pages",
                      url:"http://127.0.0.1/pages", headers:[{name:"Authorization",value:"Bearer gecko"}]}}
                  });
                  const server = sent.params.extension.server;
                  if (server.headers[0].value !== "Bearer " + ui.pages.get(id).server.token) return "wrong token";
                }
                for (const page of [first, second]) {
                  for (let i = 0; i < 100 && page.record?.tools.length !== 2; i++)
                    await new Promise(resolve => window.setTimeout(resolve, 30));
                  if (page.record?.tools.length !== 2) return "missing extra tool";
                }
                if (!first.running.size || !second.running.size) return "missing calls";
                await send("session/cancel", {sessionId:"first"});
                return !first.running.size && second.running.size === 1 ? "ok" : "wrong cancel";
              } finally {
                ui.proc = proc;
              }
            })().then(done, e => done(e.name));
        """, script_args=[self.url + "/wait.html"]), "ok")
        self.wait_js("only the first document stopped", """
            const [a,b] = document.querySelectorAll("#panes browser");
            return a.contentTitle === "Stopped" && b.contentTitle === "Running";
        """)

    def test_chat(self):
        self.wait(lambda: "fixture" in self.text() and "No recent chats" in self.text(), "model and history loaded", 120)
        self.send_question()
        self.wait(lambda: "The answer is 42." in self.text(), "completed chat reply", 60)
        self.click_ui("Settings")
        self.click_ui("Switch models")
        self.wait(lambda: self.ui("""
            const option = [...document.querySelectorAll('[role=option],[id*=-option-]')]
              .find(el => el.innerText.trim() === "second-model");
            if (option) {
              option.click();
              return true;
            }
            // Provider discovery replaces the initial control while the dialog opens.
            const dialog = document.querySelector('[role=dialog]');
            const model = dialog?.querySelectorAll('input')[1];
            if (!model || model.disabled || !dialog.innerText.includes("fixture")) return false;
            model.focus();
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(model, "second-model");
            model.dispatchEvent(new Event("input", {bubbles:true}));
            return false;
        """), "second model", 20)
        self.click_ui("Select model")
        self.wait(lambda: self.ui("return !document.querySelector('[role=dialog]') && document.body.innerText.includes('second-model')"), "model switch", 20)
        self.ui("""const tab=document.querySelector('[data-testid=settings-app-tab]');
            tab.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));tab.click()""")
        toggle = "[aria-label='Developer mode']"
        self.wait(lambda: self.ui("return document.querySelector(arguments[0])?.ariaChecked === 'false'", toggle), "Developer mode initially off")
        self.click_ui("Developer mode")
        self.wait(lambda: self.ui("return document.querySelector(arguments[0])?.ariaChecked === 'true'", toggle), "enable Developer mode")
        self.js("""
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const original = actor.allows;
            actor.allows = function(method, params) {
              if (method.endsWith("/session/extensions/remove")) return false;
              return original.call(this, method, params);
            };
        """)
        self.click_ui("Developer mode")
        self.wait_js("tool removal refused", "return document.getElementById('notice').textContent.includes('still on')")
        self.assertEqual(self.ui("return document.querySelector(arguments[0]).ariaChecked", toggle), "true")
        self.js('delete document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI").allows')
        self.click_ui("Developer mode")
        self.wait(lambda: self.ui("return document.querySelector(arguments[0])?.ariaChecked === 'false'", toggle), "disable Developer mode")
        self.click_ui("Back")

        self.wait(lambda: "second-model" in self.text() and "The answer is 42." in self.text(), "active chat model")
        discovery = self.root / "goose/service/agent-service.json"
        service = json.loads(discovery.read_text())
        self.js("Services.tm.dispatchToMainThread(() => Services.startup.quit(Ci.nsIAppStartup.eForceQuit))")
        self.app.wait(timeout=20)
        self.launch()
        self.wait(self.window, "reopened Skink")
        self.addCleanup(self.screenshot, self.m)
        self.wait(lambda: "second-model" in self.text(), "saved model", 45)
        self.wait(lambda: "The answer is 42." in self.text(), "persisted conversation in history")
        self.open_history("The answer is 42.")
        self.assertTrue(json.loads(discovery.read_text()) == service, "expected the same supervisor after restart")
        self.assertFalse(service["secret"] in (args.output / "test_chat.log").read_text(errors="replace"))

    def open_history(self, name):
        self.wait(lambda: name in self.text(), "chat history", 60)
        self.ui("""
            const title = [...document.querySelectorAll('button,span,div')].reverse()
              .find(el => el.innerText.trim() === arguments[0]);
            title.click();
        """, name)
        self.wait(lambda: QUESTION in self.text(), "restored messages", 20)

    def test_shared_history(self):
        self.open_history("Another workspace")
        self.assertTrue(self.js("""
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const [sessionId, cwd] = [...actor.directories].find(([, path]) => path === arguments[0]);
            return actor.allows("session/load", { sessionId, cwd })
              && !actor.allows("session/load", { sessionId, cwd: "/" })
              && !actor.allows("session/load", { sessionId: "unrelated", cwd });
        """, str(self.pages)))
        self.click_ui("New Chat")
        self.send_question()
        self.wait(lambda: "The answer is 42." in self.text(), "new chat in Gecko workspace", 60)

    def open_search_settings(self):
        self.wait_for_services()
        self.click_ui("Settings")
        self.wait(lambda: self.ui("""
            const tab = document.querySelector('[data-testid=settings-app-tab]');
            if (!tab) return false;
            tab.dispatchEvent(new MouseEvent("mousedown", {bubbles:true}));
            tab.click();
            return true;
        """), "app settings")

    def connect_search(self):
        self.open_search_settings()
        self.wait(lambda: self.ui("""
            const field = document.querySelector('#otari-search-address');
            if (!field) return false;
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, arguments[0]);
            field.dispatchEvent(new Event("input", {bubbles:true}));
            return true;
        """, self.url), "search address")
        self.ui("document.querySelector('#otari-search-address').scrollIntoView({block:'center'})")
        (args.output / "otari-search.png").write_bytes(self.m.screenshot(format="binary", full=False))
        self.click_ui("Sign in to Otari")
        self.wait(lambda: "Disconnect Otari" in self.text(), "OAuth callback", 25)
        self.ui("""
            const api = window.wrappedJSObject.electron;
            const request = window.wrappedJSObject.JSON.parse('{"query":"cedar"}');
            api.search.web(request).then(found => document.body.dataset.result = found.response.results[0].title);
        """)
        self.wait(lambda: self.ui("return document.body.dataset.result === 'Books'"), "Otari result")

    def test_otari_oauth(self):
        self.connect_search()
        self.click_ui("Disconnect Otari")
        self.wait(lambda: "Sign in to Otari" in self.text(), "disconnect")
        self.assertTrue(self.server.revoked)

    def test_otari_locked(self):
        self.assertTrue(self.js("""
            const { otariKeys } = ChromeUtils.importESModule("resource:///actors/SkinkServices.sys.mjs");
            const keys = otariKeys(() => { throw new Error("No primary password"); });
            keys.set(arguments[0], {provider:"chat", key:"test-key"});
            if (keys.get(arguments[0])) return false;
            keys.set(arguments[0], {provider:"fixture", key:"test-key"});
            return keys.saved().includes(arguments[0]) && !keys.keyed().length &&
                !Services.prefs.getStringPref("skink.otari.providers").includes("test-key");
        """, self.url))
        self.ui("""
            const request = window.wrappedJSObject.JSON.parse('{"query":"cedar"}');
            window.wrappedJSObject.electron.search.web(request).then(result => {
                document.body.dataset.search = result.reason;
            });
        """)
        self.wait(lambda: self.ui("return document.body.dataset.search === 'unavailable'"), "locked provider")

    def test_otari_search(self):
        self.wait_for_services()
        if not getattr(args, "gguf", None):
            self.assertIn("Online", self.text())
        self.ui("""
            const api = window.wrappedJSObject.electron;
            const address = arguments[0] + "/v1";
            const out = document.body.dataset;
            (async () => {
              out.insecure = (await api.otari.check("http://example.org", "skink")).status;
              const listed = await api.otari.listModels(address, "fixture");
              out.models = listed.ok ? listed.models.join(",") : listed.reason;
              await api.otari.saved(address, "pasted", "fixture");
              out.revocable = String((await api.otari.keyInfo(address)).revocable);
              const request = window.wrappedJSObject.JSON.parse('{"query":"cedar shelf"}');
              out.search = (await api.search.web(request)).reason;
              out.disconnect = await api.otari.disconnect(address);
            })().catch(() => out.failed = "yes");
        """, self.url)
        self.wait(lambda: self.ui("return !!(document.body.dataset.disconnect || document.body.dataset.failed)"),
                  "Otari fixture", 20)
        for key, expected in [("insecure", "insecure"), ("models", "fixture,second-model"),
                              ("revocable", "false"), ("search", "unavailable"), ("disconnect", "none")]:
            self.assertEqual(self.ui("return document.body.dataset[arguments[0]]", key), expected, key)

    def test_onboarding(self):
        self.wait_for_services()
        self.assertFalse(self.js('return document.getElementById("chat").browsingContext.currentWindowGlobal.documentPrincipal.isSystemPrincipal'))
        self.ui("""
            const api = window.wrappedJSObject.electron;
            api.getAcpConnectionInfo().then(info => {
              document.body.dataset.private = String(!info.acpUrl && !info.secret);
            });
            api.openExternal("file:///").catch(() => document.body.dataset.denied = "yes");
        """)
        self.wait(lambda: self.ui("return document.body.dataset.private === 'true' && document.body.dataset.denied === 'yes'"), "private connection and denied file link")

    def test_chat_crash(self):
        self.wait_for_chat()
        self.js("""
            const b = document.getElementById("chat");
            const pid = b.browsingContext.currentWindowGlobal.osPid;
            if (!b.isRemoteBrowser || !pid || pid === Services.appinfo.processID) throw Error('Not a content process');
            Cc['@mozilla.org/processtools-service;1'].getService(Ci.nsIProcessToolsService).kill(pid);
        """)
        self.wait_js("new chat browser", """
            const b = document.getElementById("chat");
            return b?.skinkReloadedAfterCrash && b.browsingContext.currentWindowGlobal?.documentURI.spec.startsWith("resource://skink-ui/index.html");
        """)
        self.wait_for_chat()

    def test_memory_install(self):
        if not args.install_memory:
            self.skipTest("use --install-memory to download the packaged runtime")
        self.test_memory_sidecar()

    def test_memory_sidecar(self):
        self.wait_for_services()
        self.exercise_memory("second")

    def exercise_memory(self, session):
        if self._testMethodName in ("test_memory_sidecar", "test_site_relay", "test_native_recall", "test_memory_restart", "test_memory_adoption"):
            self.js("""
                const {Downloads} = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
                const archive = arguments[0];
                Downloads.createDownload = async ({target}) => ({start: () => IOUtils.copy(archive, target)});
            """, str(self.archive))
        self.ui("""
            const [session, keep, installOnly] = arguments;
            const api = window.wrappedJSObject.electron;
            const out = document.body.dataset;
            const setting = backend => window.wrappedJSObject.JSON.parse(JSON.stringify({backend, mode:"turn"}));
            (async () => {
              if ((await api.memory.getState()).install.state !== "not-installed")
                throw new Error("Unexpected preinstalled runtime");
              await api.setSetting("skinkMemory", setting("milamem"));
              for (;;) {
                const state = await api.memory.getState();
                out.stage = state.install.step || state.install.state;
                if (state.server === "ready") break;
                if (state.install.state === "failed" || state.server === "unavailable") throw new Error();
                await new Promise(resolve => window.setTimeout(resolve, 500));
              }
              if (installOnly) { out.done = "yes"; return; }
              out.stage = "retain";
              await api.memory.retainUserTurn("first", "I prefer cedar bookshelves.");
              out.stage = "recall";
              const hits = await api.memory.recallForTurn(session, "cedar bookshelves");
              out.recalled = String(hits.some(hit => hit.content.includes("cedar")));
              if (keep) {
                out.done = "yes";
                return;
              }
              await api.setSetting("skinkMemory", setting("off"));
              const after = await api.memory.recallForTurn("new", "cedar bookshelves");
              out.hidden = String(!after.length);
              out.stage = "off";
              out.done = "yes";
            })().catch(() => out.done = "failed");
        """, session, self._testMethodName == "test_native_recall" or session == "seed", session is None)
        self.wait(lambda: self.ui("return !!document.body.dataset.done"), "memory installation and recall",
                  600 if self._testMethodName == "test_memory_install" else 45)
        if session is None:
            self.assertEqual(self.ui("return document.body.dataset.done"), "yes")
            return
        if self._testMethodName == "test_native_recall" or session == "seed":
            self.assertEqual(self.ui("return document.body.dataset.recalled"), "true")
            return
        self.assertEqual(self.ui("return document.body.dataset.stage"), "off")
        self.assertEqual(self.ui("return document.body.dataset.recalled"), "true")
        self.assertEqual(self.ui("return document.body.dataset.hidden"), "true")

    def test_memory_cancel(self):
        self.wait_for_services()
        self.js("""
            const {Downloads} = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
            Downloads.createDownload = async ({source, target}) => ({
              async start() {
                await IOUtils.writeUTF8(target, "partial");
                return new Promise((_, reject) => { window.interrupt = reject; });
              },
              cancel() { window.interrupt(new Error("cancelled")); }
            });
        """)
        self.ui("""
            const api = window.wrappedJSObject.electron;
            api.setSetting("skinkMemory", window.wrappedJSObject.JSON.parse('{"backend":"milamem","mode":"turn"}'));
        """)
        self.wait_js("partial memory download", "return !!window.interrupt")
        self.ui("""
            const api = window.wrappedJSObject.electron;
            api.setSetting("skinkMemory", window.wrappedJSObject.JSON.parse('{"backend":"off","mode":"turn"}'))
              .then(() => api.memory.getState()).then(s => document.body.dataset.state = s.install.state);
        """)
        self.wait(lambda: self.ui('return document.body.dataset.state === "not-installed"'), "memory cancelled")
        self.assertEqual(list((self.root / "goose/service/runtimes").iterdir()), [])

    def test_memory_bad_archive(self):
        self.wait_for_services()
        self.js("""
            const {Downloads} = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
            window.downloads = [];
            Downloads.createDownload = async ({source, target}) => {
              window.downloads.push(source.url);
              return {start: () => IOUtils.writeUTF8(target, "untrusted archive")};
            };
        """)
        self.ui("""
            const api = window.wrappedJSObject.electron;
            const enabled = window.wrappedJSObject.JSON.parse('{"backend":"milamem","mode":"turn"}');
            api.setSetting("skinkMemory", enabled);
        """)
        self.wait(lambda: self.js("return window.downloads.length === 1"), "opt-in download")
        self.assertEqual(self.js("return window.downloads[0]"),
                         "https://github.com/samuelcole/skink-gecko/releases/download/build-123/Skink-Memory.zip")
        self.wait(lambda: self.ui("""
            window.wrappedJSObject.electron.memory.getState().then(s => document.body.dataset.state = s.install.state);
            return document.body.dataset.state === "failed";
        """), "refuse invalid memory archive")
        self.assertEqual(list((self.root / "goose/service/runtimes").iterdir()), [])

    def test_memory_consent(self):
        self.wait_for_services()
        self.ui("""
            const api = window.wrappedJSObject.electron;
            const out = document.body.dataset;
            (async () => {
              const state = await api.memory.getState();
              out.before = JSON.stringify([state.enabled, state.install?.state]);
              const invalid = window.wrappedJSObject.JSON.parse('{"backend":"arbitrary","mode":"turn"}');
              await api.setSetting("skinkMemory", invalid).then(() => out.bad = "accepted", () => out.bad = "denied");
              const hits = await api.memory.recallForTurn("fixture", "anything");
              out.hits = String(hits.length);
            })().catch(() => out.hits = "error");
        """)
        self.wait(lambda: self.ui("return !!document.body.dataset.hits"), "disabled memory")
        self.assertEqual(self.ui("return document.body.dataset.before"), '[false,"not-installed"]')
        self.assertEqual(self.ui("return document.body.dataset.bad"), "denied")
        self.assertEqual(self.ui("return document.body.dataset.hits"), "0")

    def test_browsing_memory(self):
        self.wait_for_services()
        self.open_page('<form><button style="width:160px;height:45px">Read a book</button></form>', """
            const form = document.querySelector("form");
            form.onsubmit = event => event.preventDefault();
            let clicks = 0;
            form.onclick = () => {
                if (++clicks === 2) setTimeout(() => {
                    form.requestSubmit();
                    document.title = "script submitted";
                }, 50);
            };
        """)
        self.js(AGENT + """
            const browser = agent.host.selected();
            window.observed = [];
            browser.skinkChat = {
              owner: document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI"),
              documentId:String(browser.browsingContext.currentWindowGlobal.innerWindowId),
              event(type, data) { if (type === "observed") window.observed.push(data.action); },
              report() {},
            };
        """)
        self.click()
        self.assertEqual(self.js("return window.observed.length"), 0)
        self.m.execute_async_script(AGENT + """
            Services.prefs.setStringPref("skink.ui.skinkMemory", JSON.stringify({backend:"milamem", mode:"turn"}));
            const done = arguments[0];
            agent.host.selected().browsingContext.currentWindowGlobal.getActor("SkinkPage").observe().then(() => done(true));
        """)
        self.click()
        self.title("script submitted")
        self.assertEqual(self.js("return window.observed.map(a => a.kind)"), ["click", "submit"])
        self.assertEqual(self.js("return window.observed[0].label"), "Read a book")
        self.js(AGENT + """
            Services.prefs.clearUserPref("skink.ui.skinkMemory");
            agent.host.selected().skinkChat = null;
        """)

    def start_microphone(self, control, *, retry=False):
        self.wait_for_chat()
        self.wait(lambda: self.ui("""
            const mic = document.querySelector(arguments[0]);
            return !!mic && !mic.disabled && mic.ariaDisabled !== "true";
        """, control), "configured microphone", 45)
        # A trusted gesture allows Gecko to start the recording AudioContext.
        position = self.ui("""
            const r = document.querySelector(arguments[0]).getBoundingClientRect();
            return [r.x + r.width/2, r.y + r.height/2];
        """, control)
        self.js("""
            const {x, y} = document.getElementById("chat").getBoundingClientRect();
            for (const type of ["mousedown", "mouseup"])
                window.synthesizeMouseEvent(type, x + arguments[0], y + arguments[1], {button:0, clickCount:1}, {});
        """, *position)
        if retry:
            return
        self.wait_js("microphone permission", """
            const panel = document.getElementById("notification-popup");
            const prompt = panel.querySelector("popupnotification:not([hidden])");
            if (panel.state !== "open" || !prompt) return false;
            prompt.button.click();
            return true;
        """)

    def test_live_voice(self):
        self.start_microphone("[data-testid=live-voice-button]")
        self.wait(lambda: getattr(self.server, "offered", False), "authenticated WebRTC audio offer", 20)
        self.wait(lambda: self.ui("""
            const button = document.querySelector("[data-testid=live-voice-button]");
            return button?.ariaLabel?.includes("failed") && !button.disabled;
        """), "retry after provider failure")
        self.server.offered = False
        self.start_microphone("[data-testid=live-voice-button]", retry=True)
        self.wait(lambda: self.server.offered, "second authenticated offer", 20)

    def test_dictation(self):
        self.start_microphone("[data-testid=voice-dictation]")
        self.wait(lambda: self.ui("return document.querySelector('[data-testid=voice-dictation]')?.ariaPressed === 'true'"),
                  "recording")
        time.sleep(2)
        self.ui("document.querySelector('[data-testid=voice-dictation]').click()")
        self.wait(lambda: self.ui("""
            const input = document.querySelector('[data-testid=chat-input]');
            return (input.value || input.innerText).includes("cedar books");
        """), "dictation text in composer", 15)

    def test_voice_settings(self):
        self.wait_for_chat()
        self.click_ui("Settings")
        self.wait(lambda: "Switch models" in self.text(), "model settings")
        self.ui("""const tab=document.querySelector('[data-testid=settings-app-tab]');
            tab.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));tab.click()""")
        self.wait(lambda: "Memory" in self.text(), "memory settings")
        self.wait(lambda: self.ui("""
            const tab = document.querySelector("[data-testid=settings-chat-tab]");
            if (!tab) return false;
            tab.dispatchEvent(new MouseEvent("mousedown", {bubbles:true}));
            tab.click();
            return true;
        """), "chat settings tab")
        self.wait(lambda: "Live voice" in self.text() and "Voice Dictation Provider" in self.text(),
                  "voice settings")
        self.ui("""
            const w = window.wrappedJSObject;
            const context = new w.AudioContext();
            const url = new URL("audio-capture-worklet.js", document.documentURI).href;
            context.audioWorklet.addModule(url).then(() => {
              const processor = new w.AudioWorkletNode(context, "audio-capture");
              processor.disconnect();
              document.body.dataset.worklet = "ready";
            }, () => document.body.dataset.worklet = "failed").finally(() => context.close());
        """)
        self.wait(lambda: self.ui("return document.body.dataset.worklet === 'ready'"), "dictation processor")

    def test_chat_microphone(self):
        self.wait_for_services()
        self.ui("""
            const w = window.wrappedJSObject;
            const constraints = w.JSON.parse('{"audio":true}');
            w.navigator.mediaDevices.getUserMedia(constraints).then(stream => {
              const track = stream.getAudioTracks()[0];
              document.body.dataset.captured = track.readyState;
              track.stop();
              document.body.dataset.stopped = track.readyState;
            }, error => document.body.dataset.captured = error.name);
        """)
        self.wait_js("chat microphone permission prompt", """
            const panel = document.getElementById("notification-popup");
            const prompt = panel.querySelector("popupnotification:not([hidden])");
            if (panel.state !== "open" || !prompt) return false;
            prompt.button.click();
            return true;
        """)
        self.wait(lambda: self.ui("return document.body.dataset.captured === 'live' && document.body.dataset.stopped === 'ended'"),
                  "fake microphone capture and stop")

    def test_voice_bridge(self):
        self.wait_for_services()
        self.assertTrue(self.js("""
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const allowed = (name, params = {}) => actor.allows("_goose/unstable/" + name, params);
            return ["dictation/config", "dictation/transcribe", "session/live-voice/start",
                    "session/live-voice/stop"].every(name => allowed(name, {sessionId: "fixture"}))
              && !allowed("config/upsert", {key: "voice_dictation_provider", value: "fixture", isSecret: true})
              && !allowed("dictation/arbitrary");
        """))

    def test_bridge(self):
        self.wait_for_chat()
        self.assertTrue(self.js("""
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const cwd = PathUtils.join(Services.prefs.getStringPref("skink.goose.dataRoot"), "service", "workspace");
            const chat = { cwd, mcpServers: [], _meta: { enabledExtensions: [] } };
            const provider = {providerId:"custom_otari"};
            const custom = (name, params) => actor.allows("_goose/unstable/providers/custom/" + name, params);
            return custom("read", provider) && custom("delete", provider)
              && custom("update", {...provider, engine:"openai", apiUrl:"https://otari.ai/v1/chat/completions"})
              && !custom("delete", {providerId:"openai"})
              && actor.allows("session/new", chat)
              && !actor.allows("_goose/unstable/config/read", { key: "GOOSE_SERVER__SECRET_KEY" })
              && !actor.allows("session/new", { ...chat, _meta: { ...chat._meta, recipeId: "example" } })
              && !actor.allows("session/new", { ...chat, _meta: { enabledExtensions: [{ type: "stdio" }] } })
              && !actor.allows("session/new", { ...chat, mcpServers: [{ name: "external" }] })
              && !actor.allows("session/load", { sessionId: "unknown", cwd });
        """))
        self.open_page("<p>Ordinary page</p>")
        self.assertTrue(self.js(AGENT + """
            const g = agent.host.selected().browsingContext.currentWindowGlobal;
            try { g.getActor("SkinkUI"); } catch { return true; }
            return false;
        """))

    def open_page(self, markup, script=""):
        name = f"page{len(list(self.pages.glob('page*.html')))}.html"
        (self.pages / name).write_text(f"""<!doctype html><meta charset=utf-8>
            <style>body {{ margin:0 }} body > :first-child {{ display:block;width:180px;height:48px }}</style>
            {markup}
            <script>{script}
            onload = () => requestAnimationFrame(() => requestAnimationFrame(() => document.title = '{name}'))
            </script>""")
        self.js(AGENT + "agent.host.open(arguments[0], {window:true})", f"{self.url}/{name}")
        self.title(name)
        self.js(AGENT + "window.focus(); agent.host.selected().focus()")
        self.wait_js(
            "active page",
            AGENT
            + """
            const b = agent.host.selected();
            return b.docShellIsActive && b.browsingContext.isActive && b.checkVisibility();
        """,
        )

    def title(self, text):
        self.wait_js(
            f"page title {text!r}",
            AGENT + "return agent.host.selected()?.contentTitle === arguments[0]",
            text,
        )

    def click(self, right=False):
        # All fixtures put the target in the first 180 x 48 CSS pixels of the pane.
        self.js(
            AGENT
            + """
            const {x, y} = agent.host.selected().getBoundingClientRect();
            const button = arguments[0] ? 2 : 0;
            for (const type of button ? ['mousedown','contextmenu','mouseup'] : ['mousedown','mouseup']) {
                window.synthesizeMouseEvent(type, x+25, y+16, {button, clickCount:1}, {});
            }
        """,
            right,
        )

    def test_panes(self):
        (self.pages / "target.html").write_text("<title>New pane</title>")
        (self.pages / "login.html").write_text("""<script>
            opener.postMessage('signed in', location.origin); window.close()
        </script>""")
        self.open_page(
            """<button onclick="if(event.isTrusted) window.open('/login.html')">Sign in</button>""",
            "onmessage = e => { if (e.origin === location.origin) document.title = e.data }",
        )
        self.click()
        self.title("signed in")
        self.wait_js("popup closed", "return document.querySelectorAll('#panes browser').length === 1")
        self.open_page('<a target="_blank" href="/target.html">New pane</a>')
        self.click()
        self.title("New pane")
        self.wait_js(
            "selected pane identity",
            """
            const tab = document.querySelector('#strip [aria-current=true]');
            return tab?.innerText.includes('127.0.0.1') && tab.innerText.includes('New pane')
                && tab.checkVisibility() && document.querySelectorAll('#panes browser').length === 3;
        """,
        )

    def test_menu_and_find(self):
        self.open_page('<a href="/target">Unique text</a>')
        self.click(right=True)
        self.wait_js(
            "link menu",
            """
            const menu = document.querySelector('#contentAreaContextMenu');
            return menu?.state === 'open' && !!menu.querySelector('[label="Copy link"]')
                && !!menu.querySelector('[label="Open link in new pane"]');
        """,
        )
        self.js("document.querySelector('#contentAreaContextMenu').hidePopup()")
        # Firefox's accel key: Cmd on macOS, Ctrl elsewhere.
        self.js("""
            const {event} = ChromeUtils.importESModule('chrome://remote/content/shared/webdriver/Event.sys.mjs');
            event.sendSingleKey({key:'f',code:'KeyF',location:0,printable:true,[arguments[0]]:true},window);
        """, "metaKey" if MAC else "ctrlKey")
        self.wait_js(
            "Cmd+F in the active pane",
            AGENT
            + """
            const bar = document.querySelector('findbar');
            return !bar.hidden && bar.browser === agent.host.selected();
        """,
        )
        field = self.js(
            AGENT
            + """
            const bar = document.querySelector('findbar');
            const finder = agent.host.selected().finder;
            const listener = {
                onMatchesCountResult() {}, onHighlightFinished() {}, onCurrentSelection() {},
                onFindResult(result) {
                    if (result.searchString !== 'Unique') return;
                    bar.dataset.result = result.result;
                    finder.removeResultListener(listener);
                }
            };
            finder.addResultListener(listener);
            return bar._findField;
        """
        )
        field.send_keys("Unique")
        self.wait_js(
            "text found in this pane",
            """
            return document.querySelector('findbar').dataset.result === String(Ci.nsITypeAheadFind.FIND_FOUND);
        """,
        )

    def test_download(self):
        (self.pages / "note.txt").write_text("Only in this profile")
        self.open_page('<a download href="/note.txt">Download</a>')
        self.click()
        self.wait_js(
            "download notice",
            "return document.querySelector('#notice').innerText.includes('Downloaded note.txt')",
        )
        self.assertEqual((self.downloads / "note.txt").read_text(), "Only in this profile")

    def test_print_and_pdf(self):
        self.open_page('<button onclick="print()">Print me</button>')
        self.click()
        pdf = self.downloads / "printed.pdf"
        self.wait(lambda: pdf.exists() and b"%%EOF" in pdf.read_bytes(), "print to PDF")
        self.assertTrue(pdf.read_bytes().startswith(b"%PDF"))
        pdf.rename(self.pages / "printed.pdf")
        self.open_page('<a href="/printed.pdf">View PDF</a>')
        self.click()
        self.wait_js(
            "PDF viewer",
            AGENT
            + """
            const b = agent.host.selected();
            return b.currentURI.spec.endsWith('/printed.pdf') && b.contentTitle?.includes('printed.pdf')
                && b.browsingContext.currentWindowGlobal?.documentPrincipal.origin === 'resource://pdf.js';
        """,
        )

    def test_permissions(self):
        (self.pages / "geo").write_text('{"location":{"lat":40,"lng":-73},"accuracy":10}')
        for label, request, allow, expected in [
            (
                "location",
                "navigator.geolocation.getCurrentPosition(p=>document.title=p.coords.latitude)",
                True,
                "40",
            ),
            ("notifications", "Notification.requestPermission().then(r=>document.title=r)", False, "denied"),
            (
                "camera",
                """navigator.mediaDevices.getUserMedia({video:true}).then(s=>{
                document.title=s.getVideoTracks()[0].readyState; s.getTracks().forEach(t=>t.stop())})""",
                True,
                "live",
            ),
        ]:
            with self.subTest(label):
                self.open_page(f'<button onclick="{request}">{label}</button>')
                self.click()
                self.wait_js(
                    label + " permission prompt",
                    """
                    const panel = document.querySelector('#notification-popup');
                    const prompt = panel.querySelector('popupnotification:not([hidden])');
                    if (panel.state !== 'open' || !prompt) return false;
                    (arguments[0] ? prompt.button : prompt.secondaryButton).click();
                    return true;
                """,
                    allow,
                )
                self.title(expected)

    def test_fullscreen(self):
        self.open_page(
            '<button onclick="document.documentElement.requestFullscreen()">Full screen</button>',
            "document.onfullscreenchange=()=>document.title=document.fullscreenElement?'entered':'left'",
        )
        self.wait_js("focused window for fullscreen", "return Services.focus.activeWindow === window")
        self.click()
        self.title("entered")
        self.wait_js(
            "fullscreen site warning",
            """
            return document.documentElement.hasAttribute('inDOMFullscreen')
                && document.querySelector('#fullscreen-warning').hasAttribute('onscreen')
                && document.querySelector('#fullscreen-warning .pointerlockfswarning-domain-text')
                    ?.textContent.includes('127.0.0.1');
        """,
        )
        (args.output / "fullscreen-warning.png").write_bytes(self.m.screenshot(format="binary", full=False))
        self.js("document.exitFullscreen()")
        self.title("left")
        self.wait_js("fullscreen exit", "return !document.documentElement.hasAttribute('inDOMFullscreen')")

    def test_select(self):
        self.open_page("<select><option>First</option><option>Second</option></select>")
        self.click()
        self.wait_js(
            "select dropdown",
            """
            return [...document.querySelectorAll('menupopup')].some(
                p => p.state === 'open' && p.querySelector('[label=Second]'));
        """,
        )

    def test_password(self):
        self.open_page("""<form action="/done.html" method="post">
            <input name=user autocomplete=username value="sample">
            <input name=pass type=password autocomplete=current-password value="fixture">
            <button style="position:absolute;top:0;left:0;width:160px;height:40px">Log in</button></form>""")
        (self.pages / "done.html").write_text("<title>Submitted</title>")
        self.click()
        self.wait_js(
            "save password prompt",
            """
            const panel = document.querySelector('#notification-popup');
            const prompt = panel.querySelector('popupnotification:not([hidden])');
            if (panel.state !== 'open' || !prompt?.id.includes('password')) return false;
            prompt.secondaryButton.click();
            return true;
        """,
        )

    def test_auth_and_leave(self):
        self.open_page('<a href="/auth">Sign in</a>')
        self.click()
        self.accept_dialog(cancel=True)
        self.title("Unauthorized")
        (self.pages / "away.html").write_text("<title>Destination</title>")
        self.open_page(
            """<a href="/away.html">Leave</a>""",
            "onbeforeunload = e => {e.preventDefault(); e.returnValue = true}",
        )
        self.click()
        self.accept_dialog()
        self.title("Destination")

    def test_network_error(self):
        self.open_page('<a href="http://127.0.0.1:1/">Unreachable site</a>')
        self.click()
        self.wait_js(
            "network error page",
            AGENT
            + """
            return agent.host.selected().browsingContext.currentWindowGlobal?.documentURI.spec.startsWith('about:neterror');
        """,
        )

    def test_crash_recovery(self):
        self.open_page("<button>Recover</button>")
        self.js(
            AGENT
            + """
            const b = agent.host.selected();
            const pid = b.browsingContext.currentWindowGlobal.osPid;
            if (!b.isRemoteBrowser || !pid || pid === Services.appinfo.processID) throw Error('Not a content process');
            Cc['@mozilla.org/processtools-service;1'].getService(Ci.nsIProcessToolsService).kill(pid);
        """
        )
        self.wait_js(
            "page reload and crash notice",
            AGENT
            + """
            return document.querySelector('#notice').innerText.includes('Skink reloaded it')
                && agent.host.selected()?.contentTitle === 'page0.html';
        """,
        )

    def test_dialogs(self):
        for dialog, action, expected in [
            ("alert", "alert('Hello');document.title='dismissed'", "dismissed"),
            ("confirm", "document.title=confirm('Continue?')", "true"),
            ("prompt", "document.title=prompt('Name?', 'Skink')", "Skink"),
        ]:
            self.open_page(f'<button onclick="{action}">{dialog}</button>')
            self.click()
            self.accept_dialog()
            self.title(expected)
        self.wait_for_chat()
        self.wait_js("agent connection after modal dialogs", """
            const g = document.getElementById("chat").browsingContext.currentWindowGlobal;
            return !!g.getActor("SkinkUI").proc;
        """)
        self.assertNotIn("Could not start", self.js("return document.getElementById('notice').textContent"))

    def accept_dialog(self, cancel=False):
        self.wait_js(
            "dialog",
            """
            const dlg = [...Services.wm.getEnumerator(null)]
                .map(w => w.document.getElementById('commonDialog')).find(Boolean);
            if (!dlg?._buttons?.accept || dlg._buttons.accept.disabled) return false;
            if(arguments[0]) dlg.cancelDialog(); else dlg.acceptDialog();
            return true;
        """,
            cancel,
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("app", type=Path)
    parser.add_argument(
        "--output", type=Path, default=Path(__file__).resolve().parents[1] / "dist/e2e-results"
    )
    parser.add_argument("--install-memory", action="store_true")
    parser.add_argument("--local-model", help=argparse.SUPPRESS)
    args, tests = parser.parse_known_args()
    if args.local_model is not None:
        parser.error("Ollama selection has been retired. Run scripts/test_native.py APP GGUF OUTPUT Native.test_installed_model with the installed Nemotron file.")
    if not executable(args.app).is_file():
        parser.error("expected a packaged Skink Gecko.app, or the Linux app folder")
    args.output.mkdir(exist_ok=True, parents=True)
    unittest.main(argv=["e2e", *tests], verbosity=2)
