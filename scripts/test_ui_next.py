"""Rendered check for the new UI's own bundle (skink.ui.next).

Starts a fresh copy of the packaged app, headless, each test with its own
profile, skink.goose.dataRoot and Marionette port (never the maintainer's own
app or profile; see AGENTS.md's "Rendered checks" section). Five checks need no
model:

- test_pref_on_loads_the_new_shell_and_completes_the_in_process_config_round_trip:
  the skink:app window is the new shell, it reaches `data-ready="true"`, and
  the in-process config round trip (SkinkUIHost.sys.mjs -> computeSkinkConfig())
  actually ran, with the host refusing every other caller and every action
  it doesn't serve.
- test_pref_off_loads_the_old_skink_xhtml: with the pref off (the default),
  nothing changed — the window is still the old skink.xhtml, and the host
  refuses it outright.
- test_permissions_load_and_save_round_trip_through_the_agent_store:
  permissions.load/permissions.save on SkinkUIHost reach the same
  agent-side permission-policy store SkinkUIParent's own cases already
  use; a saved grant survives a second, fresh app copy and profile
  pointed at the same skink.goose.dataRoot.
- test_permissions_requests_run_in_order_and_refuse_a_blind_save: a load
  waits for the save before it, and a save needs a load first.
- test_pref_on_page_pane_and_overlays_stack_over_it: the shell hosts a web
  page as its own remote pane beside the chat, a chrome-level
  overlay (dialog, popover, dropdown, toast, tooltip) actually paints over
  that pane (checked by decoding screenshot pixels, not just comparing
  rects), a page's own popups (target="_blank", window.open()) open as
  panes in this window rather than a new Firefox window, and a popup pane
  closes via window.close().

The to-do list, with a scripted agent, needs no model either:

- test_list_first_use_and_a_chore: an empty list asks what's next with the
  box focused; a chore is added, edited, ticked off, fades and leaves.
- test_list_runs_an_item: an item Skink works on shows its progress and
  readiness on its row, and opens to its conversation.
- test_each_item_keeps_its_own_page: pages belong to the item that opened
  them, close with it, and never show over the list or another item. Also
  checks that answers are formatted and their links open in the item's page.
- test_the_agent_reads_and_points_at_a_page: the agent reads the page and its
  passage is marked and in view, also when the item was in the background;
  a page that didn't open doesn't stay on show; steps are in the agent's words.
- test_a_page_stays_with_the_item_on_show: a link's page goes to the item
  on show, not to another that starts first.
- test_an_opening_page_does_not_interrupt_typing: a page the agent opens
  leaves the keyboard in the reply box.
- test_an_items_page_comes_back: after a quit and after a crash, an item opens
  on the page it was last on. Only the opened item's page loads, a closed one
  stays closed, and one that can't load leaves the conversation usable.
- test_page_permission_prompts: a page's request for the location,
  notifications, camera or microphone asks first and gets the answer given.
- test_a_prompt_stays_with_its_own_page: a request from a page that isn't on
  show waits for it, names its own site, and goes when the page does.
- test_asking_to_notify_without_a_click: the page is told no, rather than
  left waiting.
- test_saving_a_password: signing in offers to save the password.
- test_a_question_does_not_interrupt_typing: a permission request leaves a
  half-typed item alone, half-written replies and refused edits keep their
  text, and the keyboard is never left nowhere.
- test_list_is_usable_while_the_model_loads_and_a_run_waits_for_it: the
  list and the box appear, focused and typeable, with no "Connecting to
  the agent…" text, before a scripted agent's own model ever says it's
  ready; a run started meanwhile waits, says so on the row and in its
  conversation, offers Stop, and starts by itself, in order, once the
  model is — while the list itself, and other items, keep working.
- test_a_missing_model_still_lets_the_list_work: a scripted agent whose
  model load fails with "model_missing" still lets the list be used; the
  plain-language message appears only once something is run, not as an
  upfront banner.
- test_a_first_task_waits_for_the_download: with no model, a first task asks
  where to get one and waits; a no, a broken download and a cancelled one
  each leave it with a way to retry, and it runs after a good one.
- test_suggestions_are_offered_started_and_dismissed: with no model, the
  list offers suggestions; dismissing one starts nothing, and starting one
  makes it an ordinary item.
- test_the_agent_failing_to_start_says_what_to_do: an agent that exits
  immediately leaves the window saying, in plain words, that Skink
  couldn't start and what to do about it.

Online models, with the real agent and stand-in servers on 127.0.0.1 that
record every request, need no model either:

- test_an_online_model_asks_first: a provider chosen in the old UI starts
  nothing here until the person says yes; a no sends nothing; a yes is
  remembered until the sign-in is replaced, which also stops the agent.
- test_moving_a_conversation_online_asks_first: another provider gets a
  conversation's earlier messages only after a yes, for each way it can get
  there, and one moved to the local model doesn't go online.
- test_a_yes_counts_only_for_what_was_asked: a yes given after the window
  closed, after the sign-in changed, or to another server starts nothing.
- test_chatgpt_asks_first: the same questions for ChatGPT, yes and no.

Four run the shipped agent's own rules, with a scripted model. They need
skink-agent's test build (SKINK_SCRIPTED_AGENT) and skip without it:

- test_a_bot_check_goes_to_the_person: on a page that checks for a person, the
  page's own tool is neither asked about nor run until the person is through.
- test_a_second_chat_remembers_the_first: with memory on, what's typed in one
  item's chat is recalled in another's. A stand-in memory service (Mac only).
- test_nothing_is_remembered_until_memory_is_on: the same with memory off.
- test_moving_a_chat_that_remembered_online: an online server gets that chat's
  messages, never the memories looked up for them (Mac only).

Four more drive a real local-model agent end to end through the shell's own
data-testid elements. They need the pinned Nemotron GGUF (--model) and skip
without it:

- test_list_is_usable_while_the_model_loads: the issue's own check, with a
  forced model-load delay (SKINK_TEST_LOAD_SECONDS). Times the shell
  document's own clock from navigation to a usable, loaded list, and
  separately reports (not asserts) how long the app took to launch.
- test_list_survives_a_restart: items, a ticked-off chore and an item's
  conversation are what the real agent kept, after the app restarts.

- test_intent_end_to_end: an explicit prompt drives the agent to open a
  page and call its own WebMCP tool, with a permission prompt gating the
  page's own tool (never the built-in pages__webpane_open) and the
  task's own JSONL log recording the decision.
- test_a_question_is_looked_up: asked for a fact, the agent searches (a
  stand-in on this machine, never the real service) without asking first,
  and answers from a page that is on show with the passage marked. It judges
  what a person sees, not which result the model tries first.
- test_link_opens_page_with_agent_alongside: a URL on the command line
  opens its own pane with the agent alongside it, ready in the same
  window.

Run with the Firefox checkout's ./mach python, in the shared tools tree, with
absolute paths:

  scripts/slot.sh tool -- ./mach python "$PWD/scripts/test_ui_next.py" \\
      "<path>/Skink Gecko.app" [--output DIR] [--model PATH] [unittest args...]
"""

import base64
import hashlib
import json
import os
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import zlib
from functools import partial
from http.server import BaseHTTPRequestHandler, SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit

from marionette_driver.keys import Keys
from marionette_driver.marionette import Marionette

import e2e
import model_place

MAC = sys.platform == "darwin"
APP_NAME = "Skink Gecko.app" if MAC else "skink"


def resources(app: Path) -> Path:
    return app / "Contents/Resources" if MAC else app


def executable(app: Path) -> Path:
    return app / "Contents/MacOS/skink" if MAC else app / "skink"


def decode_png(data: bytes):
    """A minimal pure-Python PNG decoder: 8-bit depth, RGB or RGBA,
    non-interlaced only (what a Marionette chrome-context screenshot
    produces). No PIL dependency. Returns (width, height, channels, pixels)
    with pixels a flat bytes buffer, row-major, `channels` bytes per pixel.
    """
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("not a PNG")
    pos = 8
    idat = bytearray()
    width = height = bit_depth = color_type = interlace = None
    while pos < len(data):
        length, = struct.unpack(">I", data[pos:pos + 4])
        ctype = data[pos + 4:pos + 8]
        chunk = data[pos + 8:pos + 8 + length]
        pos += 12 + length  # length + type + data + crc
        if ctype == b"IHDR":
            width, height, bit_depth, color_type, _, _, interlace = struct.unpack(">IIBBBBB", chunk)
        elif ctype == b"IDAT":
            idat += chunk
        elif ctype == b"IEND":
            break
    if bit_depth != 8 or color_type not in (2, 6) or interlace != 0:
        raise ValueError(f"unsupported PNG: bit_depth={bit_depth} color_type={color_type} interlace={interlace}")
    raw = zlib.decompress(bytes(idat))
    channels = 3 if color_type == 2 else 4
    stride = width * channels
    prev = bytearray(stride)
    pixels = bytearray(height * stride)
    offset = 0
    for y in range(height):
        filt = raw[offset]
        offset += 1
        row = bytearray(raw[offset:offset + stride])
        offset += stride
        if filt == 1:  # Sub
            for x in range(channels, stride):
                row[x] = (row[x] + row[x - channels]) & 0xFF
        elif filt == 2:  # Up
            for x in range(stride):
                row[x] = (row[x] + prev[x]) & 0xFF
        elif filt == 3:  # Average
            for x in range(stride):
                a = row[x - channels] if x >= channels else 0
                row[x] = (row[x] + ((a + prev[x]) >> 1)) & 0xFF
        elif filt == 4:  # Paeth
            for x in range(stride):
                a = row[x - channels] if x >= channels else 0
                b = prev[x]
                c = prev[x - channels] if x >= channels else 0
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                pr = a if pa <= pb and pa <= pc else (b if pb <= pc else c)
                row[x] = (row[x] + pr) & 0xFF
        elif filt != 0:  # None
            raise ValueError(f"unsupported filter type {filt}")
        pixels[y * stride:(y + 1) * stride] = row
        prev = row
    return width, height, channels, bytes(pixels)


def pixel_at(decoded, x, y):
    width, height, channels, pixels = decoded
    x = max(0, min(width - 1, int(round(x))))
    y = max(0, min(height - 1, int(round(y))))
    idx = (y * width + x) * channels
    return tuple(pixels[idx:idx + 3])


# The overlay demo's own solid background colours (shell.mjs), each distinct
# from the test page's (255, 51, 153) and from each other, so a pixel sample
# can tell overlay-colour from page-colour apart unambiguously.
OVERLAY_COLORS = {
    "dialog": (25, 118, 210),
    "dropdown": (255, 235, 59),
    "popover": (156, 39, 176),
    "toast": (76, 175, 80),
    "tooltip": (255, 87, 34),
}
PAGE_COLOR = (255, 51, 153)

# The two new checks' own test pages, each a distinct solid colour so a
# screenshot pixel can prove the right page is actually visible in the
# pane, the same technique as OVERLAY_COLORS/PAGE_COLOR above.
TOOL_PAGE_COLOR = (30, 136, 229)  # tool.html: #1e88e5
LINK_PAGE_COLOR = (67, 160, 71)  # link.html: #43a047

# The pinned Nemotron GGUF's exact byte size (SkinkUIParent.sys.mjs' own
# BYTES), checked the same way test_native.py checks the installed copy
# before trusting it.
MODEL_BYTES = 5_060_482_240
# Seconds allowed for each step the local model has to think through.
MODEL_STEP = 120


# Keeps a list, also across a restart. Asks for permission on every prompt except one that
# starts with "say ", records the answer, and dies on request.
SCRIPTED_AGENT = """#!PYTHON -u
import json, os, select, sys, threading, urllib.request
data = "DATA"
def out(**m): print(json.dumps({"jsonrpc": "2.0", **m}), flush=True)
def update(u):
    said.setdefault(sid, []).append(u)
    out(method="session/update", params={"sessionId": sid, "update": u})
def task(**t):
    for i in items:
        if i.get("sessionId") == sid: i["status"] = t["status"]
    out(method="_skink/task", params={"sessionId": sid, "task": {"identifier": "t", **t}})
print("skink-agent 0.2.0", flush=True)
items = json.load(open(data + "/items.json")) if os.path.exists(data + "/items.json") else []
item_seq = 0
said = {}
pages = {}
def use(name, args):
    server = pages[sid]
    headers = {"Content-Type": "application/json", **{h["name"]: h["value"] for h in server["headers"]}}
    for method, params in (("tools/list", {}), ("tools/call", {"name": name, "arguments": args})):
        call = {"jsonrpc": "2.0", "id": method, "method": method, "params": params}
        ask = lambda call: urllib.request.urlopen(urllib.request.Request(server["url"], json.dumps(call).encode(), headers), timeout=20).read()
        got = []
        asking = threading.Thread(target=lambda: got.append(ask(call)), daemon=True)
        asking.start()
        while asking.is_alive():
            asking.join(0.05)
            if os.path.exists(data + "/stop"):
                # Called off, as the real agent does when the person presses Stop.
                ask({"jsonrpc": "2.0", "method": "notifications/cancelled", "params": {"requestId": method}})
                return {"failed": True, "text": "stopped"}
        reply = got[0]
    result = json.loads(reply).get("result") or {"isError": True, "content": [{"text": "no such tool"}]}
    return {"failed": result.get("isError", False), "text": result["content"][0]["text"]}
def open_page(url): use("webpane_open", {"url": url})
def use_tools(calls):
    # Each call is announced as the real agent does, with its own words for it.
    for i, (name, args) in enumerate(calls):
        call = f"tool-{n}-{i}"
        update({"sessionUpdate": "tool_call", "kind": "other", "status": "pending", "title": "pages__" + name,
                "toolCallId": call, "rawInput": args, "_meta": {"skink": {"step": f"Doing step {i}"}}})
        got = use(name, args)
        with open(data + "/used", "a") as f: f.write(json.dumps(got) + "\\n")
        update({"sessionUpdate": "tool_call_update", "status": "failed" if got["failed"] else "completed", "toolCallId": call,
                "_meta": {"skink": {"step": f"Did step {i}"}}})
sid = held = None
# Unbuffered: select() can't see a second message that a buffer already took.
stdin = open(0, "rb", 0)
n = 0; sessions = sum("sessionId" in i for i in items)
while True:
    if os.path.exists(data + "/die"): os._exit(1)
    # A held turn goes on once "go" exists; the list still answers meanwhile.
    resumed = held is not None and os.path.exists(data + "/go")
    if resumed: line, held = held, None
    else:
        if not select.select([stdin], [], [], 0.1)[0]: continue
        line = stdin.readline().decode()
    if not line: break
    m = json.loads(line)
    method = m.get("method")
    p = m.get("params") or {}
    if method == "initialize": out(id=m["id"], result={"protocolVersion": 1, "agentCapabilities": {}})
    elif method == "session/new":
        sessions += 1; pages[f"s{sessions}"] = p["mcpServers"][0]; out(id=m["id"], result={"sessionId": f"s{sessions}"})
    elif method == "session/load":
        pages[p["sessionId"]] = p["mcpServers"][0]
        for u in said.get(p["sessionId"], []): out(method="session/update", params={"sessionId": p["sessionId"], "update": u})
        out(id=m["id"], result={})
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
        out(id=m["id"], result={"item": found[0]} if found else {"items": [i for i in items if i["state"] != "archived"]})
    elif method == "session/prompt":
        sid = p["sessionId"]; turn = m["id"]; n += 1; text = p["prompt"][0]["text"]
        if not resumed:
            update({"sessionUpdate": "user_message_chunk", "content": p["prompt"][0]})
            task(status="running")
        if text.startswith(("say ", "ask ", "later ")) and not os.path.exists(data + "/go"):
            held = line
            continue
        if text.startswith(("open ", "later ")): open_page(text.split(" ", 1)[1])
        if text.startswith("use "): use_tools(json.loads(text[4:]))
        if text.startswith(("say ", "fold ", "water ", "open ", "later ", "use ")):
            update({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": text[4:]}})
            for i in items:
                if i.get("sessionId") == sid: i["result"] = text[4:]
            task(status="idle", stopReason="end_turn")
            out(id=turn, result={"stopReason": "end_turn"})
            continue
        call = f"tool-{n}"; ask = f"approval-{n}"; title = text if text.startswith("pages__") else "pages__a_b_page__search"
        update({"sessionUpdate": "tool_call", "kind": "other", "status": "pending", "title": title, "toolCallId": call, "rawInput": {"q": "x"}})
        task(status="waiting", waiting={"requestId": ask, "title": title, "toolCallId": call})
        out(id=ask, method="session/request_permission", params={"sessionId": sid, "options": [
            {"kind": "allow_once", "name": "Allow once", "optionId": "allow"}, {"kind": "reject_once", "name": "Deny", "optionId": "deny"}],
            "toolCall": {"kind": "other", "status": "pending", "title": title, "toolCallId": call, "rawInput": {"q": "x"}}})
    elif method is None:
        open(data + "/reply", "w").write(line)
        task(status="running")
        update({"sessionUpdate": "tool_call_update", "status": "failed", "toolCallId": call, "_meta": {"skink": {"permission": "denied"}}})
        task(status="idle", stopReason="end_turn")
        out(id=turn, result={"stopReason": "end_turn"})
"""


# A second scripted agent, for the model's own background-load checks: it
# answers initialize() at once (never waiting on a model), reports the
# model's own background-load state through initialize's _meta.skink.model
# and then exactly one _skink/model push, and fails session/prompt in-band
# — with the exact reason named in DATA/model-state, read by a background
# thread — once that load has failed. DATA/model-state holds one JSON
# object, written by the test itself, at whatever point it wants the load
# to settle; until it exists the agent keeps answering "loading".
SCRIPTED_AGENT_MODEL = """#!PYTHON -u
import glob, json, os, select, sys, threading, time
data = "DATA"
def out(**m): print(json.dumps({"jsonrpc": "2.0", **m}), flush=True)
def task(sid, **t):
    out(method="_skink/task", params={"sessionId": sid, "task": {"identifier": "t", **t}})
def update(sid, u):
    out(method="session/update", params={"sessionId": sid, "update": u})
print("skink-agent 0.2.0", flush=True)
items = []
item_seq = 0
offers = [{"identifier": f"g{i}", "source": "first_day", "created_at": "", **o} for i, o in enumerate(
    json.load(open(data + "/suggestions")) if os.path.exists(data + "/suggestions") else [])]
sessions = 0
model = {"state": "loading"}
def watch_model():
    while True:
        try:
            with open(data + "/model-state") as f:
                state = json.load(f)
        except FileNotFoundError:
            time.sleep(0.05)
            continue
        model.clear()
        model.update(state)
        out(method="_skink/model", params=state)
        return
threading.Thread(target=watch_model, daemon=True).start()
while True:
    if not select.select([sys.stdin], [], [], 0.1)[0]:
        continue
    line = sys.stdin.readline()
    if not line:
        break
    m = json.loads(line)
    method = m.get("method")
    p = m.get("params") or {}
    if method == "initialize":
        out(id=m["id"], result={"protocolVersion": 1, "agentCapabilities": {}, "_meta": {"skink": {"model": dict(model)}}})
    elif method == "session/new":
        sessions += 1
        out(id=m["id"], result={"sessionId": f"s{sessions}"})
    elif method == "session/load":
        out(id=m["id"], result={})
    elif method == "skink/suggestions":
        taken = [o for o in offers if o["identifier"] == p.get("id")]
        if taken: offers.remove(taken[0])
        if p.get("action") == "accept":
            item_seq += 1
            items.append({"identifier": f"i{item_seq}", "created_at": "", "updated_at": "", "state": "open", "text": taken[0]["text"]})
            out(id=m["id"], result={"item": items[-1]})
        else: out(id=m["id"], result={} if taken else {"suggestions": offers[:3]})
    elif method == "skink/items":
        found = [i for i in items if i["identifier"] == p.get("id")]
        if p.get("action") == "add":
            item_seq += 1
            found = [{"identifier": f"i{item_seq}", "created_at": "", "updated_at": "", "state": "open", "text": p["text"]}]
            items += found
        elif p.get("action") == "remove":
            items.remove(found[0])
        elif found:
            found[0].update({k: v for k, v in p.items() if k not in ("action", "id")})
        out(id=m["id"], result={"item": found[0]} if found else {"items": [i for i in items if i["state"] != "archived"]})
    elif method == "session/prompt":
        sid = p["sessionId"]
        text = p["prompt"][0]["text"]
        with open(data + "/prompts.log", "a") as f:
            f.write(text + "\\n")
        update(sid, {"sessionUpdate": "user_message_chunk", "content": p["prompt"][0]})
        task(sid, status="running")
        if model.get("reason") == "model_missing" and glob.glob(data + "/service/models/*.gguf"):
            model = {"state": "ready"}
        if model["state"] == "failed":
            task(sid, status="failed")
            data_fields = {k: model[k] for k in ("reason", "required", "available") if k in model}
            out(id=m["id"], error={"code": -32000, "message": "model unavailable", "data": data_fields})
            continue
        answer = text[len("say "):] if text.startswith("say ") else text
        update(sid, {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": answer}})
        for i in items:
            if i.get("sessionId") == sid:
                i["result"] = answer
        task(sid, status="idle", stopReason="end_turn")
        out(id=m["id"], result={"stopReason": "end_turn"})
    elif method == "session/cancel":
        pass
"""


# A third scripted agent, for the window before the agent itself has even
# connected: it holds its own readiness line (the one SkinkUIHost waits on
# before opening the channel at all) until DATA/start exists, so nothing
# here reaches initialize() — or any other ACP message — until then.
SCRIPTED_AGENT_HELD_READY = """#!PYTHON -u
import json, os, sys, time
data = "DATA"
while not os.path.exists(data + "/start"):
    time.sleep(0.05)
print("skink-agent 0.2.0", flush=True)
def out(**m): print(json.dumps({"jsonrpc": "2.0", **m}), flush=True)
items = []
item_seq = 0
sessions = 0
while True:
    line = sys.stdin.readline()
    if not line:
        break
    m = json.loads(line)
    method = m.get("method")
    p = m.get("params") or {}
    if method == "initialize":
        out(id=m["id"], result={"protocolVersion": 1, "agentCapabilities": {}})
    elif method == "session/new":
        sessions += 1
        out(id=m["id"], result={"sessionId": f"s{sessions}"})
    elif method == "skink/items":
        if p.get("action") == "add" and os.path.exists(data + "/fail-add"):
            out(id=m["id"], error={"code": -32603, "message": "no"})
            continue
        found = [i for i in items if i["identifier"] == p.get("id")]
        if p.get("action") == "add":
            item_seq += 1
            found = [{"identifier": f"i{item_seq}", "created_at": "", "updated_at": "", "state": "open", "text": p["text"]}]
            items += found
        elif found:
            found[0].update({k: v for k, v in p.items() if k not in ("action", "id")})
        out(id=m["id"], result={"item": found[0]} if found else {"items": [i for i in items if i["state"] != "archived"]})
    elif method == "session/prompt":
        sid = p["sessionId"]
        text = p["prompt"][0]["text"]
        with open(data + "/prompts.log", "a") as f:
            f.write(text + "\\n")
        out(method="session/update", params={"sessionId": sid, "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "ok"}}})
        out(id=m["id"], result={"stopReason": "end_turn"})
"""


class StandIn(BaseHTTPRequestHandler):
    """An Otari server that keeps every request and always answers "Noted."."""

    def log_message(self, *args):
        pass

    def keep(self, body=""):
        self.server.requests.append({"path": self.path, "key": self.headers.get("Authorization"), "body": body})

    # With `issues` set to a key, the server also signs apps in and lists
    # models, for that key only. `sign_in` is "no" to refuse to start one, or
    # "wait" to show a page.
    def answer(self, body, kind="application/json"):
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.end_headers()
        self.wfile.write(body.encode())

    def do_GET(self):
        self.keep()
        server = self.server
        issues, mode = getattr(server, "issues", None), getattr(server, "sign_in", "yes")
        if issues and self.path.startswith("/v1/oauth/apps/authorize?"):
            if mode == "no":
                return self.send_error(403)
            fields = parse_qs(urlsplit(self.path).query)
            back = fields["redirect_uri"][0]
            if mode == "wait" and "49152" not in back:
                return self.answer("<!doctype html><title>Sign in</title><h1>Sign in to Otari</h1>", "text/html")
            self.send_response(302)
            self.send_header("Location", back + "?" + urlencode({"code": "fixture", "state": fields["state"][0]}))
            self.end_headers()
            return None
        if file := self.path == "/model" and getattr(server, "file", None):
            return self.answer(file, "application/octet-stream")
        if issues and self.path == "/v1/models":
            if hold := getattr(server, "hold_models", None):
                hold.wait(30)
            if self.headers.get("Authorization") != "Bearer " + issues:
                return self.send_error(401)
            return self.answer(json.dumps({"data": [{"id": getattr(server, "lists", "fixture")}]}))
        return self.send_error(404)

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"])).decode()
        self.keep(body)
        if self.path == "/v1/oauth/apps/token":
            return self.answer(json.dumps({"access_token": self.server.issues}))
        if self.path == "/v1/oauth/apps/revoke":
            return self.answer("{}")
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for delta, reason in (({"role": "assistant", "content": "Noted."}, None), ({}, "stop")):
            chunk = {"id": "test", "model": "fixture", "created": 1, "object": "chat.completion.chunk",
                     "choices": [{"index": 0, "delta": delta, "finish_reason": reason}]}
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
        self.wfile.write(b"data: [DONE]\n\n")


class UINext(unittest.TestCase):
    app_src: Path
    output: Path
    model: "Path | None" = None
    extra_env: dict = {}

    def run_app(self, ui_next: bool, model: bool = False, url: str = None, agent: str = None,
                again: bool = False, extra_env: dict = None, extra_prefs: dict = {},
                files: dict = {}, data_root: Path = None,
                scripted_model: bool = False, memory: str = None) -> Marionette:
        """again: start the copy this test already ran, with the same profile
        and data, after quit_app(). extra_env: test-only environment
        variables for the app process itself (SKINK_TEST_LOAD_SECONDS and
        friends), forwarded to skink-agent only under skink.goose.dataRoot
        (see SkinkUIParent.sys.mjs's own startAgent). files: JSON to put in
        the data folder before the app starts, by name.

        data_root: a fresh app copy and a fresh profile, but pointed at an
        already-written skink.goose.dataRoot (an earlier run_app()'s
        self.data_root) instead of a new one.

        scripted_model: skink-agent's own test build (SKINK_SCRIPTED_AGENT),
        whose model makes exactly the calls a message asks for.

        memory: "on" or "off": a stand-in memory service, installed, and
        whether the person turned it on."""
        self.extra_env = extra_env or {}
        if again:
            return self.launch(url)
        root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.root = root
        app = root / APP_NAME
        subprocess.run(
            ["ditto", str(self.app_src.resolve()), str(app)] if MAC else ["cp", "-a", str(self.app_src.resolve()), str(app)],
            check=True,
        )
        profile = root / "profile"
        profile.mkdir()
        if data_root is not None:
            data = data_root
        else:
            data = root / "goose"
            data.mkdir()
        self.data_root = data
        for name, value in files.items():
            (data / name).write_text(json.dumps(value))
        model_path = ""
        if model:
            if not self.model:
                raise AssertionError("run_app(model=True) needs --model PATH")
            # Registered before launch()'s own cleanups, so it releases
            # after the app has stopped (addCleanup runs in reverse order).
            self.addCleanup(model_place.take(self._testMethodName).release)
            # Symlinked into this check's own temp data root, never copied
            # or modified, so the real ~5 GB file is read once wherever it
            # lives on disk.
            link = data / "model.gguf"
            link.symlink_to(self.model)
            model_path = str(link)
        if agent:
            binary = next(app.rglob("bin/skink-agent"))
            binary.unlink()  # never write through to the original
            binary.write_text(agent.replace("PYTHON", sys.executable).replace("DATA", str(data)))
            binary.chmod(0o755)
            model_path = str(data / "model.gguf")
            Path(model_path).write_bytes(b"not a model")
        if scripted_model:
            e2e.use_scripted_agent(app)
            model_path = str(data / "model.gguf")
            Path(model_path).write_bytes(b"not a model")
        if memory:
            self.add_memory(app, data, memory == "on")
        prefs = {
            "marionette.port": 0,
            "skink.goose.dataRoot": str(data),
            "skink.ui.next": ui_next,
            # Most checks here never need a live agent anyway, so they skip
            # a model entirely for speed. An unset or relative pref no
            # longer means "unavailable" for the new UI: the host
            # falls back to the default download location and starts the
            # agent regardless, which then reports the model missing
            # through the model state, not through a refusal to start.
            "skink.agent.model": model_path,
            "browser.crashReports.onDemand": False,
            "browser.crashReports.unsubmittedCheck.enabled": False,
            "browser.crashReports.cleanupCheck.enabled": False,
            "toolkit.crashreporter.enabled": False,
            # AGENTS.md pitfall: Firefox blocks window.open while a page is
            # still loading. Harmless for the other checks in this file.
            "dom.disable_open_during_load": False,
            **extra_prefs,
        }
        (profile / "user.js").write_text(
            "".join(f'user_pref("{key}", {json.dumps(value)});\n' for key, value in prefs.items())
        )
        return self.launch(url)

    def launch(self, url: str = None) -> Marionette:
        root, app, profile, data = self.root, self.root / APP_NAME, self.root / "profile", self.data_root
        env = {
            "HOME": str(root),
            "PATH": "/usr/bin:/bin",
            "TMPDIR": str(root),
            "GOOSE_DISABLE_KEYRING": "1",
            "GOOSE_PATH_ROOT": str(data),
            "MOZ_REMOTE_ALLOW_SYSTEM_ACCESS": "1",
            "MOZ_CRASHREPORTER_DISABLE": "1",
            "MOZ_HEADLESS": "1",
            **self.extra_env,
        }
        log = self.enterContext((self.output / f"{self._testMethodName}.log").open("a"))
        command = [executable(app), "--marionette", "--profile", profile, "--no-remote"]
        if url:
            command.extend(["-url", url])
        proc = subprocess.Popen(
            command,
            env=env,
            stdout=log,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        self.addCleanup(self.stop, proc)
        self.proc = proc
        active_port = profile / "MarionetteActivePort"
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                self.fail(f"Skink exited with {proc.returncode} before Marionette was ready; see {log.name}")
            if active_port.exists() and active_port.read_text().isdigit():
                break
            time.sleep(0.1)
        else:
            self.fail(f"Marionette port never appeared; see {log.name}")
        m = Marionette(host="127.0.0.1", port=int(active_port.read_text()), socket_timeout=30)
        m.start_session(capabilities={"moz:windowless": True})
        self.addCleanup(m.delete_session, send_request=False)
        m.set_context(m.CONTEXT_CHROME)
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            for handle in m.chrome_window_handles:
                m.switch_to_window(handle)
                if m.execute_script("return document.documentElement.getAttribute('windowtype')") == "skink:app":
                    return m
            time.sleep(0.1)
        self.fail("No skink:app window appeared")

    def quit_app(self, m: Marionette) -> None:
        """Quit as a person would, and wait until it's gone."""
        m.execute_script("Services.tm.dispatchToMainThread(() => Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit))")
        self.proc.wait(timeout=30)
        (self.root / "profile" / "MarionetteActivePort").unlink(missing_ok=True)

    def crash_app(self) -> None:
        """Kill the app and its agent at once, as a crash or a power cut would."""
        os.killpg(self.proc.pid, signal.SIGKILL)
        self.proc.wait()
        (self.root / "profile" / "MarionetteActivePort").unlink(missing_ok=True)

    def stop(self, proc: subprocess.Popen) -> None:
        if proc.poll() is not None:
            return
        try:
            os.killpg(proc.pid, signal.SIGTERM)
            proc.wait(timeout=8)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()
        except ProcessLookupError:
            proc.wait()

    def wait(self, condition, label, timeout=15) -> None:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if condition():
                return
            time.sleep(0.1)
        self.fail(f"Timed out waiting for {label}")

    def screenshot(self, m: Marionette, name: str) -> None:
        (self.output / f"{name}.png").write_bytes(m.screenshot(format="binary", full=False))

    def shot_pixels(self, m: Marionette, name: str):
        """Like screenshot(), but also decodes the PNG for pixel sampling
        (R1): a remote <browser> has no hit-test frame in the chrome
        document (nsDisplayRemote has no HitTest override), so
        elementFromPoint walks past it to whatever paints below — it can't
        tell "drawn over the page" from "drawn under it". Reading the
        actual composited pixel can."""
        data = m.screenshot(format="binary", full=False)
        (self.output / f"{name}.png").write_bytes(data)
        return decode_png(data)

    def ui_in_pane(self, m: Marionette, tab_id: str, code: str, *values):
        """Run `code` inside a specific pane's content document, through the
        same mechanism scripts/e2e.py's Skink.ui() already uses for the old
        UI's chat browser: MarionetteCommands, the JSWindowActor Marionette
        itself registers on every WindowGlobal. This reaches a pane's
        content directly by WindowGlobal, so it works for this tabless
        custom chrome window where Marionette's own content-context window
        enumeration does not (see R3's note in the method below)."""
        result = m.execute_async_script("""
            const [tabId, code, values, done] = arguments;
            const b = window.skinkPaneHost.find(tabId);
            const g = b && b.browsingContext && b.browsingContext.currentWindowGlobal;
            if (!g) { done({error: "no windowGlobal for pane " + tabId}); return; }
            g.getActor("MarionetteCommands").executeScript(code, values, {sandboxName: "skk438", newSandbox: true, timeout: 5000})
                .then(value => done({value}), e => done({error: String(e)}));
        """, script_args=[tab_id, code, list(values)])
        if "error" in result:
            self.fail(f"content script in pane {tab_id} failed: {result['error']}")
        return result.get("value")

    def require_model(self) -> None:
        """Skip without --model; refuse a file that isn't the pinned model."""
        if not self.model:
            self.skipTest(
                "needs --model PATH (a local Nemotron GGUF) to start a real agent; skipping"
            )
        size = self.model.stat().st_size
        self.assertEqual(
            size, MODEL_BYTES, f"{self.model} has {size} bytes, expected {MODEL_BYTES}"
        )

    def wait_agent_ready(self, m: Marionette, timeout=90) -> None:
        """Wait for agent-status[data-state] to read "ready". Fails
        immediately, rather than waiting out the full timeout, if the
        in-process config round trip itself failed (dataset.readyError —
        see the first check above) or if agent-status reaches a terminal
        bad state (unavailable/closed) before ever reaching ready."""
        def state():
            info = m.execute_script("""
                const el = document.querySelector('[data-testid=agent-status]');
                return {
                  state: el && el.dataset.state,
                  readyError: document.documentElement.dataset.readyError || null,
                };
            """)
            if info["readyError"]:
                self.fail(f"the shell's own config round trip failed: {info['readyError']}")
            if info["state"] in ("unavailable", "closed"):
                self.fail(f"agent-status reported {info['state']!r} instead of starting")
            return info["state"] == "ready"
        self.wait(state, "agent-status to read ready", timeout)

    def real_type(self, m: Marionette, selector: str, text: str) -> None:
        """Type into `selector` with WebElement.send_keys: genuine
        synthesized keystrokes Marionette sends to the focused element,
        not a script-dispatched event, so this proves the composer is
        actually wired to real user input."""
        field = m.execute_script("return document.querySelector(arguments[0])", script_args=[selector])
        if field is None:
            self.fail(f"no element for {selector!r} to type into")
        field.send_keys(text)

    def real_click(self, m: Marionette, selector: str) -> None:
        """Click where `selector` is drawn, through the window's own input
        handling, so a covered or clipped button fails. (WebElement.click()
        needs a prompt listener that a windowless session doesn't have.)"""
        hit = m.execute_script("""
            const button = document.querySelector(arguments[0]);
            if (!button) return "missing";
            const {left, top, width, height} = button.getBoundingClientRect();
            const [x, y] = [left + width / 2, top + height / 2];
            if (!button.contains(document.elementFromPoint(x, y))) return "covered";
            for (const type of ["mousemove", "mousedown", "mouseup"]) {
              window.synthesizeMouseEvent(type, x, y, {button: 0, clickCount: 1}, {});
            }
            return "clicked";
        """, script_args=[selector])
        self.assertEqual(hit, "clicked", f"{selector} can't be clicked")

    def rows(self, m: Marionette) -> list:
        """What each row on the list shows, top to bottom."""
        return m.execute_script("""
            const text = (row, id) => row.querySelector(`[data-testid=${id}]`)?.innerText ?? null;
            return [...document.querySelectorAll('[data-testid=item]')].map(row => ({
              name: text(row, "item-open"), status: text(row, "item-status"),
              run: text(row, "item-run"), state: row.dataset.state}));
        """)

    def add_item(self, m: Marionette, text: str) -> None:
        """Shift-Enter: starts Skink on it, and stays on the list."""
        self.real_type(m, "[data-testid=composer-input]", text)
        self.real_type(m, "[data-testid=composer-input]", Keys.SHIFT + Keys.ENTER)
        self.wait(lambda: text in [row["name"] for row in self.rows(m)], f"{text!r} on the list")

    def run_item(self, m: Marionette, text: str) -> None:
        """Enter: starts Skink on it and goes to its conversation."""
        self.real_type(m, "[data-testid=composer-input]", text + Keys.ENTER)
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=back]')"),
                  "Enter to open the item's conversation")

    def tool_call_status(self, m: Marionette, title_contains: str):
        """The tool-call row (test-id contract) for a tool with a name ending in `title_contains` (e.g. "webpane_open" or
        "_page__lookup"), or None if no such row exists yet."""
        return m.execute_script("""
            const needle = arguments[0];
            const row = [...document.querySelectorAll('[data-testid=tool-call]')]
                .find(el => el.dataset.tool.includes(needle));
            return row ? {status: row.dataset.status, permission: row.dataset.permission} : null;
        """, script_args=[title_contains])

    def test_pref_on_loads_the_new_shell_and_completes_the_in_process_config_round_trip(self):
        m = self.run_app(ui_next=True)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.assertEqual(
            m.execute_script("return document.documentURI"),
            "chrome://browser/content/skink/next/shell.xhtml",
            "with skink.ui.next on, the skink:app window must be the new shell",
        )
        self.wait(
            lambda: m.execute_script("return document.documentElement.dataset.ready") == "true",
            "the shell's in-process config round trip (data-ready)",
        )
        error = m.execute_script("return document.documentElement.dataset.readyError || null")
        self.assertIsNone(error, f"the shell reported an error reaching SkinkUIHost: {error}")
        version = m.execute_script("return document.documentElement.dataset.gooseVersion")
        self.assertTrue(version, "data-goose-version must be set from the in-process config round trip")
        # #root must have actually mounted something: a React tree reached
        # the DOM, not just the dataset attributes a stub could fake.
        self.assertTrue(
            m.execute_script("return !!document.getElementById('root')?.firstElementChild"),
            "the shell's React root never rendered into #root",
        )
        # The host serves only this document, and only its own small set of
        # actions ("fullscreen" isn't one of them).
        probe = m.execute_async_script("""
            const [done] = arguments;
            const { connect } = ChromeUtils.importESModule("resource:///actors/SkinkUIHost.sys.mjs");
            const outcome = f => { try { f(); return "connected"; } catch (e) { return "refused: " + e.message; } };
            const other = outcome(() => connect(Services.appShell.hiddenDOMWindow));
            const host = connect(window);
            host.request("fullscreen", []).then(
              () => done({other, unsupported: "served"}),
              e => done({other, unsupported: "rejected: " + e.message}));
        """)
        self.assertTrue(probe["other"].startswith("refused"), f"another chrome window got a host: {probe}")
        self.assertTrue(probe["unsupported"].startswith("rejected"), f"the host served an action it should refuse: {probe}")
        self.assertFalse(
            m.execute_script("return document.documentElement.dataset.localMemory === 'true'"),
            "the shell has no memory settings yet, so config must report localMemory off",
        )
        # The shell loaded in a frame isn't a top-level window: refused.
        m.execute_script("""
            const frame = document.createElementNS("http://www.w3.org/1999/xhtml", "iframe");
            frame.id = "nested-shell";
            frame.src = "chrome://browser/content/skink/next/shell.xhtml";
            document.documentElement.append(frame);
        """)
        def nested():
            return m.execute_script("""
                const d = document.getElementById("nested-shell").contentDocument?.documentElement;
                return d ? {ready: d.dataset.ready || null, error: d.dataset.readyError || null} : null;
            """)
        self.wait(lambda: (state := nested()) and (state["ready"] or state["error"]), "the framed shell to settle")
        state = nested()
        self.assertNotEqual(state["ready"], "true", f"the shell in a frame got a host: {state}")
        self.assertIn("top-level", state["error"] or "")

    def test_pref_off_loads_the_old_skink_xhtml(self):
        m = self.run_app(ui_next=False)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.assertEqual(
            m.execute_script("return document.documentURI"),
            "chrome://browser/content/skink/skink.xhtml",
            "with skink.ui.next off (the default), nothing about the old UI's window may change",
        )
        outcome = m.execute_script("""
            const { connect } = ChromeUtils.importESModule("resource:///actors/SkinkUIHost.sys.mjs");
            try { connect(window); return "connected"; } catch (e) { return "refused: " + e.message; }
        """)
        self.assertTrue(outcome.startswith("refused"), f"with skink.ui.next off, the host must refuse: {outcome}")

    def run_host_script(self, m: Marionette, script: str):
        """Runs an async script body against one connect(window) host kept
        alive for every await inside `script`: SkinkUIHost's own
        permissionRevision/permissionWrites are scoped to one connect()
        call, exactly like SkinkUIParent's own this.permissionRevision is
        scoped to one actor, so a "permissions.save" must follow a
        "permissions.load" on that very same host object, never a fresh
        one. `script` is the body of an async arrow function with `host`
        in scope and must return the value to hand back."""
        result = m.execute_async_script("""
            const [done] = arguments;
            (async () => {
              const { connect } = ChromeUtils.importESModule("resource:///actors/SkinkUIHost.sys.mjs");
              const host = connect(window);
              """ + script + """
            })().then(value => done({ok: true, value}), e => done({ok: false, error: String(e && e.message || e)}));
        """)
        self.assertTrue(result["ok"], f"host script failed: {result.get('error')}")
        return result["value"]

    def load_permissions(self, m: Marionette):
        return self.run_host_script(m, "return await host.request('permissions.load', []);")

    def save_access(self, m: Marionette, access: list):
        """Loads first (as any real caller must, to learn the current
        revision) then saves "access" on that same host, mirroring
        SkinkUIParent's own permissions.save case."""
        return self.run_host_script(m, f"""
            await host.request('permissions.load', []);
            return await host.request('permissions.save', ['access', {json.dumps(access)}]);
        """)

    def test_permissions_load_and_save_round_trip_through_the_agent_store(self):
        """A grant saved through the new UI's host is kept by the agent: a
        fresh app copy and profile on the same skink.goose.dataRoot sees it,
        and can take it away."""
        origin = "https://permissions-test.invalid"

        def ready(m):
            self.wait(
                lambda: m.execute_script("return document.documentElement.dataset.ready") == "true",
                "the shell's in-process config round trip (data-ready)",
            )

        m = self.run_app(ui_next=True)
        ready(m)
        before = self.load_permissions(m)
        self.assertEqual(before["access"], [], "a new data root starts with no grants")
        self.save_access(m, [origin])
        saved = self.load_permissions(m)
        self.assertEqual(saved["access"], [origin])
        self.assertGreater(saved["revision"], before["revision"])
        self.quit_app(m)

        m = self.run_app(ui_next=True, data_root=self.data_root)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        ready(m)
        self.assertEqual(self.load_permissions(m), saved, "a fresh profile must read the same policy")
        self.save_access(m, [])
        self.assertEqual(self.load_permissions(m)["access"], [])

    def test_permissions_requests_run_in_order_and_refuse_a_blind_save(self):
        """A load asked for during a save sees that save, and the next save
        still works. A save before any load, or of an unknown field, is
        refused and changes nothing."""
        m = self.run_app(ui_next=True)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait(
            lambda: m.execute_script("return document.documentElement.dataset.ready") == "true",
            "the shell's in-process config round trip (data-ready)",
        )
        result = self.run_host_script(m, """
            const outcome = p => p.then(() => "saved", () => "refused");
            const access = ["https://permissions-test.invalid"];
            const blind = await outcome(host.request("permissions.save", ["access", access]));
            const before = await host.request("permissions.load", []);
            const unknown = await outcome(host.request("permissions.save", ["revision", 7]));
            const save = host.request("permissions.save", ["access", access]);
            const during = await host.request("permissions.load", []);
            await save;
            const next = await outcome(host.request("permissions.save", ["access", []]));
            return { blind, before, unknown, during, next };
        """)
        self.assertEqual(result["blind"], "refused")
        self.assertEqual(result["before"]["access"], [])
        self.assertEqual(result["unknown"], "refused")
        self.assertEqual(result["during"]["access"], ["https://permissions-test.invalid"],
                         "a load during a save must not answer with the policy from before it")
        self.assertEqual(result["next"], "saved")

    def test_pref_on_page_pane_and_overlays_stack_over_it(self):
        """The new shell hosts a web page as a remote pane beside the
        chat, and a chrome-level overlay (native top layer or plain z-index)
        actually paints over that pane — unlike the old UI, where nothing
        drawn inside the chat's own <browser> content can paint over a
        sibling pane (AGENTS.md's "page beside the chat" pitfall). It also
        checks that a page's own popups open as panes in this window,
        never a new Firefox window (window.browserDOMWindow), and that a
        popup pane closes on window.close() (DOMWindowClose)."""
        m = self.run_app(ui_next=True)
        self.addCleanup(self.screenshot, m, self._testMethodName)

        page_dir = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (page_dir / "index.html").write_text(
            "<!doctype html><html><head><meta charset='utf-8'><title>pane page</title>"
            "<style>html,body{margin:0;height:100%;background:#ff3399}</style></head>"
            "<body><h1 style='font:48px system-ui;color:#fff'>Skink pane page</h1>"
            "<a id='blank-link' href='popup.html' target='_blank'>open blank</a>"
            "<button id='open-button' onclick=\"window.open('popup2.html?via=open','_blank')\">open via window.open</button>"
            "<script>let n=0;function tick(){n++;document.title='pane '+n;requestAnimationFrame(tick);}requestAnimationFrame(tick);</script>"
            "</body></html>"
        )
        (page_dir / "popup.html").write_text(
            "<!doctype html><html><head><meta charset='utf-8'><title>popup page</title>"
            "<style>html,body{margin:0;height:100%;background:#33ccff}</style></head>"
            "<body><h1 style='font:36px system-ui;color:#000'>Skink popup page</h1>"
            "<button id='close-button' onclick='window.close()'>close</button></body></html>"
        )
        (page_dir / "popup2.html").write_text(
            "<!doctype html><html><head><meta charset='utf-8'><title>popup2 page</title></head>"
            "<body>Skink popup2 page</body></html>"
        )
        server = self.enterContext(
            ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=str(page_dir)))
        )
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        url = f"http://127.0.0.1:{server.server_port}/index.html"

        self.assertTrue(
            m.execute_script("return !!window.skinkPaneHost"),
            "shell.mjs must install window.skinkPaneHost",
        )
        m.execute_script("window.skinkPaneHost.open(arguments[0], {})", script_args=[url])
        self.wait(
            lambda: m.execute_script("return window.skinkPaneHost.selected()?.currentURI?.spec") == url,
            "the pane to finish loading the test page",
        )
        first_tab = m.execute_script("return String(window.skinkPaneHost.selected().browserId)")

        remote = m.execute_script("""
            const b = window.skinkPaneHost.selected();
            return {
              remoteType: b.browsingContext && b.browsingContext.currentRemoteType,
              isRemoteBrowser: b.isRemoteBrowser,
              hasRemoteAttr: b.hasAttribute("remote"),
            };
        """)
        # Primary: the browsing context's own currentRemoteType is Gecko's
        # actual process assignment for this pane — unaffected by whatever
        # the "remote" DOM attribute's value happens to read.
        self.assertTrue(remote["remoteType"], f"the page pane must run in a real content process (remoteType): {remote}")
        # Secondary, attribute-level checks only: isRemoteBrowser reads
        # hasAttribute("remote"), so both should agree it's present.
        self.assertTrue(remote["isRemoteBrowser"], f"isRemoteBrowser attribute check: {remote}")
        self.assertTrue(remote["hasRemoteAttr"], f"remote attribute presence check: {remote}")

        state = m.execute_script("""
            const panes = document.getElementById("panes");
            return {
              panesHidden: panes.hidden,
              count: panes.children.length,
              pages: document.documentElement.hasAttribute("pages"),
            };
        """)
        self.assertFalse(state["panesHidden"], f"#panes must become visible once a pane is open: {state}")
        self.assertEqual(state["count"], 1, f"#panes must hold the one opened pane: {state}")
        self.assertTrue(state["pages"], f"the root element must carry the pages attribute: {state}")

        self.screenshot(m, f"{self._testMethodName}-page")

        def pane_counter():
            title = m.execute_script("return window.skinkPaneHost.selected()?.contentTitle || ''")
            try:
                return int(title.removeprefix("pane ").strip())
            except ValueError:
                return None

        for kind in ("dialog", "dropdown", "popover", "toast", "tooltip"):
            element_id = f"shell-overlay-{kind}"
            m.execute_script("window.skinkShellOverlayDemo[arguments[0]]()", script_args=[kind])
            self.wait(
                lambda element_id=element_id: m.execute_script("""
                    const el = document.getElementById(arguments[0]);
                    if (!el) return false;
                    const r = el.getBoundingClientRect();
                    return r.width > 0 && r.height > 0;
                """, script_args=[element_id]),
                f"the {kind} overlay to appear with a non-empty rect",
            )

            # A2: the page keeps running and painting while the overlay is
            # shown, not just reporting docShellIsActive (which shell.mjs
            # itself sets) — its own requestAnimationFrame loop must still
            # be advancing document.title.
            counter_before = pane_counter()
            time.sleep(0.3)

            rects = m.execute_script("""
                const [id] = arguments;
                const overlay = document.getElementById(id);
                const oRect = overlay.getBoundingClientRect();
                const pane = window.skinkPaneHost.selected();
                const pRect = pane.getBoundingClientRect();
                return {
                  overlay: {left: oRect.left, top: oRect.top, width: oRect.width, height: oRect.height},
                  pane: {left: pRect.left, top: pRect.top, width: pRect.width, height: pRect.height},
                  docShellIsActive: pane.docShellIsActive,
                  renderLayers: pane.renderLayers,
                };
            """, script_args=[element_id])
            inner_width = m.execute_script("return window.innerWidth")

            decoded = self.shot_pixels(m, f"{self._testMethodName}-{kind}")
            scale = decoded[0] / inner_width

            o = rects["overlay"]
            overlay_x, overlay_y = o["left"] + o["width"] / 2, o["top"] + o["height"] / 2
            overlay_pixel = pixel_at(decoded, overlay_x * scale, overlay_y * scale)

            # A point clearly outside every overlay's own rect, but still
            # over the page pane: near the pane's bottom-right corner, far
            # from where every overlay anchors (shell.mjs's overlayAnchor()
            # and rootAnchor(), both near the pane's left/top).
            p = rects["pane"]
            page_x, page_y = p["left"] + p["width"] * 0.92, p["top"] + p["height"] * 0.92
            page_pixel = pixel_at(decoded, page_x * scale, page_y * scale)

            self.assertEqual(
                overlay_pixel, OVERLAY_COLORS[kind],
                f"the {kind} overlay's own pixel must show its own colour, not the page's: {rects}",
            )
            self.assertEqual(
                page_pixel, PAGE_COLOR,
                f"a point outside the {kind} overlay must still show the page, so the page stays visible around it: {rects}",
            )
            self.assertTrue(rects["docShellIsActive"], f"the pane must stay active while the {kind} overlay is shown: {rects}")
            self.assertTrue(rects["renderLayers"], f"the pane must keep rendering while the {kind} overlay is shown: {rects}")

            counter_after = pane_counter()
            self.assertIsNotNone(counter_before, "the page's title counter must be readable before the overlay")
            self.assertIsNotNone(counter_after, "the page's title counter must be readable after the overlay")
            self.assertGreater(
                counter_after, counter_before,
                f"the page's own requestAnimationFrame loop must keep advancing while the {kind} overlay is shown",
            )

            m.execute_script("window.skinkShellOverlayDemo.hide()")
            self.wait(
                lambda element_id=element_id: not m.execute_script("""
                    const el = document.getElementById(arguments[0]);
                    if (!el) return false;
                    if (el.tagName === "DIALOG") return el.open;
                    if (el.hasAttribute("popover")) return el.matches(":popover-open");
                    return el.isConnected;
                """, script_args=[element_id]),
                f"the {kind} overlay to be hidden after hide()",
            )

        # R3: window.browserDOMWindow routes a page's own popups into panes
        # of this window, never a separate Firefox window. Marionette's
        # content-context window enumeration can't drive this directly:
        # TabManager.getBrowsers() resolves tabs through win.gBrowser
        # (remote/shared/TabManager.sys.mjs), and this tabless custom
        # window has none, so content window_handles comes back empty and
        # WebDriver:SwitchToWindow / SwitchToFrame(element) can't address
        # it either. Instead this reuses scripts/e2e.py's own Skink.ui()
        # technique: reach the pane's content WindowGlobal directly and run
        # script there through the MarionetteCommands actor Marionette
        # itself registers on every window, then call .click() on the
        # trigger element from that privileged sandbox — which this check
        # confirmed carries enough weight for Gecko to actually open the
        # popup (rather than being silently blocked), empirically, not by
        # inspection.
        chrome_handles_before = len(m.chrome_window_handles)

        self.ui_in_pane(m, first_tab, "document.getElementById('blank-link').click(); return true;")
        self.wait(
            lambda: m.execute_script("return window.skinkPaneHost.list().length") == 2,
            "a second pane to appear after the target=_blank link",
        )
        self.assertEqual(
            len(m.chrome_window_handles), chrome_handles_before,
            "a target=_blank link must open a pane, not a new Firefox window",
        )
        popup_tab = m.execute_script("""
            const first = arguments[0];
            return window.skinkPaneHost.list().map(p => p.tab).find(t => t !== first);
        """, script_args=[first_tab])
        self.wait(
            lambda: m.execute_script("return window.skinkPaneHost.find(arguments[0])?.currentURI?.spec", script_args=[popup_tab])
            == f"http://127.0.0.1:{server.server_port}/popup.html",
            "the target=_blank pane to load popup.html",
        )

        # A1: the popup pane's own window.close() closes it via
        # DOMWindowClose -> host.close, the same as app.mjs.
        self.ui_in_pane(m, popup_tab, "document.getElementById('close-button').click(); return true;")
        self.wait(
            lambda: m.execute_script("return window.skinkPaneHost.list().length") == 1,
            "the popup pane to close after window.close()",
        )
        self.assertIsNone(
            m.execute_script("return window.skinkPaneHost.find(arguments[0]) || null", script_args=[popup_tab]),
            "the closed popup pane must be gone from skinkPaneHost",
        )
        self.assertEqual(
            len(m.chrome_window_handles), chrome_handles_before,
            "closing a popup pane must not touch the chrome window count",
        )

        # Same proof again for window.open() (a different code path through
        # window.browserDOMWindow than a target=_blank link: openURI, not
        # createContentWindowInFrame via openWindowInfo).
        self.ui_in_pane(m, first_tab, "document.getElementById('open-button').click(); return true;")
        self.wait(
            lambda: m.execute_script("return window.skinkPaneHost.list().length") == 2,
            "a second pane to appear after window.open()",
        )
        self.assertEqual(
            len(m.chrome_window_handles), chrome_handles_before,
            "window.open() must open a pane, not a new Firefox window",
        )
        popup2_tab = m.execute_script("""
            const first = arguments[0];
            return window.skinkPaneHost.list().map(p => p.tab).find(t => t !== first);
        """, script_args=[first_tab])
        self.wait(
            lambda: (m.execute_script("return window.skinkPaneHost.find(arguments[0])?.currentURI?.spec", script_args=[popup2_tab]) or "")
            .startswith(f"http://127.0.0.1:{server.server_port}/popup2.html"),
            "the window.open() pane to load popup2.html",
        )
        # Clean up the second popup directly (not re-testing A1 a second time).
        m.execute_script("window.skinkPaneHost.close(arguments[0])", script_args=[popup2_tab])

    def test_list_first_use_and_a_chore(self):
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        focused = "return document.activeElement?.dataset.testid"
        self.wait(lambda: m.execute_script(focused) == "composer-input", "the box to have focus on open")
        self.assertEqual(m.execute_script("return document.querySelector('[data-testid=list-heading]').innerText"),
                         "What’s next?")
        self.assertEqual(self.rows(m), [])
        self.screenshot(m, f"{self._testMethodName}-first-use")
        self.add_item(m, "fold the laundry")
        self.assertEqual(m.execute_script(focused), "composer-input", "adding must leave the box ready for more")
        self.add_item(m, "water the plants")
        self.wait(lambda: [(r["name"], r["status"], r["state"], r["run"]) for r in self.rows(m)] ==
                  [("fold the laundry", "Ready", "open", None), ("water the plants", "Ready", "open", None)],
                  "both to be done without a click")
        self.real_click(m, "[data-testid=item]:first-child [data-testid=item-edit]")
        self.real_type(m, "[data-testid=item-edit-input]", " today" + Keys.ENTER)
        self.wait(lambda: self.rows(m)[0]["name"] == "fold the laundry today", "the edit")
        self.screenshot(m, f"{self._testMethodName}-list")
        self.real_click(m, "[data-testid=item]:first-child [data-testid=item-check]")
        self.wait(lambda: self.rows(m)[0]["state"] == "done", "the chore to be ticked off")
        self.screenshot(m, f"{self._testMethodName}-ticked")
        self.wait(lambda: [r["name"] for r in self.rows(m)] == ["water the plants"], "the chore to leave the list")
        self.real_click(m, "[data-testid=item-remove]")
        self.wait(lambda: self.rows(m) == [], "the removed item to go")

    def test_list_runs_an_item(self):
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        self.add_item(m, "say The cafe closes at six.")
        self.add_item(m, "say Later.")
        self.wait(lambda: self.rows(m)[0]["status"] == "Working…", "progress on the row")
        self.wait(lambda: self.rows(m)[1]["status"] == "Waiting for its turn…", "the second item to wait")
        self.screenshot(m, f"{self._testMethodName}-working")
        (self.data_root / "go").touch()
        self.wait(lambda: [r["status"] for r in self.rows(m)] == ["Ready", "Ready"], "both rows to say they're ready")
        self.assertNotIn("The cafe closes at six.", m.execute_script(
            "return document.querySelector('[data-testid=list]').innerText").replace("say The cafe closes at six.", ""),
            "the answer belongs in the conversation, not on the row")
        self.assertEqual([r["state"] for r in self.rows(m)], ["open", "open"], "a finished item stays until it's ticked off")
        self.screenshot(m, f"{self._testMethodName}-results")
        self.real_click(m, "[data-testid=item]:first-child [data-testid=item-open]")
        self.wait(lambda: m.execute_script(
            "return document.querySelector('[data-testid=turn-text]')?.innerText") == "The cafe closes at six.",
            "the item's own conversation")
        self.real_type(m, "[data-testid=composer-input]", "say On Sundays too." + Keys.ENTER)
        self.wait(lambda: m.execute_script("return document.querySelectorAll('[data-testid=turn]').length") == 2,
                  "a follow-up in the same conversation")
        self.screenshot(m, f"{self._testMethodName}-conversation")
        self.real_click(m, "[data-testid=back]")
        self.wait(lambda: self.rows(m), "the list")
        self.assertEqual(m.execute_script("return document.querySelector('[data-testid=composer-send]').innerText"), "Go")
        self.run_item(m, "say Straight away.")
        self.wait(lambda: m.execute_script(
            "return document.querySelector('[data-testid=turn-text]')?.innerText") == "Straight away.",
            "Enter to start the item")
        self.screenshot(m, f"{self._testMethodName}-enter")
        self.real_click(m, "[data-testid=back]")
        self.wait(lambda: [r["status"] for r in self.rows(m)] == [None, "Ready", None],
                  "the list again: read items say nothing, and a follow-up adds no row")

    def close_key(self, m: Marionette) -> None:
        """Cmd-W (Ctrl-W elsewhere), sent to whatever has the keyboard."""
        m.execute_script("""
            const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
            if (!tip.beginInputTransactionForTests(window)) throw new Error("no input transaction");
            const modifier = new KeyboardEvent("", {key: arguments[0], code: arguments[0] + "Left"});
            const w = new KeyboardEvent("", {key: "w", code: "KeyW", keyCode: 87});
            tip.keydown(modifier);
            tip.keydown(w);
            if (window.closed) return;
            tip.keyup(w);
            tip.keyup(modifier);
        """, script_args=["Meta" if MAC else "Control"])

    def test_done_finishes_a_task_from_its_conversation(self):
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (folder / "a.html").write_text("<!doctype html><title>a</title><h1>Page a</h1>")
        server = self.enterContext(
            ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=str(folder))))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        url = f"http://127.0.0.1:{server.server_port}/a.html"
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT)
        closed = False
        self.addCleanup(lambda: closed or self.screenshot(m, self._testMethodName))
        self.wait_agent_ready(m)
        done = "[data-testid=composer-done]"
        box = "[data-testid=composer-input]"
        label = lambda: m.execute_script("return document.querySelector('[data-testid=composer-done]')?.innerText")
        places = lambda: m.execute_script("""
            return ["composer-done", "composer-send", "back"].map(id => {
              const {left, top, width, height} = document.querySelector(`[data-testid=${id}]`).getBoundingClientRect();
              return [left, top, width, height].map(Math.round);
            });
        """)
        states = lambda: [(r["name"], r["state"]) for r in self.rows(m)]
        page = lambda: m.execute_script("return window.skinkPaneHost.selected()?.currentURI.spec ?? null")

        # Nothing moves when a page opens, or when Done turns into Clear.
        self.run_item(m, "later " + url)
        self.wait(lambda: label() == "Done", "the Done button, before the task has answered")
        before = places()
        self.screenshot(m, f"{self._testMethodName}-alone")
        (self.data_root / "go").touch()
        self.wait(lambda: page() == url, "the task's page")
        self.wait(lambda: m.execute_script("return document.getElementById('root').getBoundingClientRect().width") < 500,
                  "the page to take its space")
        self.assertEqual(places(), before, "a page opening must not move the buttons")
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=turn-text]')"), "its answer")
        self.real_type(m, box, "half a reply")
        self.assertEqual((label(), places()), ("Clear", before))
        self.screenshot(m, f"{self._testMethodName}-with-page")

        # Clear empties the box and leaves the task open.
        self.real_click(m, done)
        self.wait(lambda: label() == "Done", "Clear to empty the box")
        self.assertEqual(m.execute_script(
            "const b = document.querySelector('[data-testid=composer-input]'); return [b.value, document.activeElement === b]"),
            ["", True])

        # Done, with a page open; undo keeps the page and starts nothing.
        self.real_click(m, done)
        self.wait(lambda: states() == [("later " + url, "done")], "the task, ticked, on the list")
        self.screenshot(m, f"{self._testMethodName}-ticked")
        self.real_click(m, "[data-testid=item-check]")
        self.wait(lambda: states() == [("later " + url, "open")], "undo")
        time.sleep(5.5)
        self.assertEqual(states(), [("later " + url, "open")], "an undone task must stay")
        self.real_click(m, "[data-testid=item-open]")
        self.wait(lambda: page() == url, "its page again")
        self.assertEqual(m.execute_script("return document.querySelectorAll('[data-testid=turn]').length"), 1)

        # Cmd-W does the same, from the page too, and undo brings back a reply.
        self.real_type(m, box, "half a reply")
        m.execute_script("window.skinkPaneHost.selected().focus()")
        self.close_key(m)
        self.wait(lambda: states() == [("later " + url, "done")], "Cmd-W to finish the task")
        self.real_click(m, "[data-testid=item-check]")
        self.wait(lambda: states() == [("later " + url, "open")], "undo")
        self.real_click(m, "[data-testid=item-open]")
        self.wait(lambda: m.execute_script("return document.querySelector('[data-testid=composer-input]').value") == "half a reply",
                  "the reply, back with the task")
        self.real_click(m, done)

        # On the list, it closes the window.
        self.real_click(m, "[data-testid=back]")
        self.wait(lambda: self.rows(m), "the list")
        windows = len(m.chrome_window_handles)
        self.close_key(m)
        self.wait(lambda: self.proc.poll() is not None or len(m.chrome_window_handles) < windows, "Cmd-W to close the window")
        closed = True

    def test_done_stops_the_work_first(self):
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        self.run_item(m, "say slow")
        self.wait(lambda: m.execute_script("return document.querySelector('[data-testid=task-status]').innerText") == "Working…",
                  "the work to start")
        # "Working…" shows before the message is sent, and Done until then has
        # nothing to stop. The agent repeats a message once it has it.
        self.wait(lambda: m.execute_script("return [...document.querySelectorAll('[data-testid=turn-question]')].some(t => t.innerText === 'say slow')"),
                  "the message to reach the agent")
        self.real_click(m, "[data-testid=composer-done]")
        self.wait(lambda: [r["state"] for r in self.rows(m)] == ["done"], "the task, ticked, on the list")
        # This agent is slow to stop: longer than a ticked-off task takes to fade.
        time.sleep(6)
        self.assertEqual([r["state"] for r in self.rows(m)], ["done"], "it can't leave while it's being stopped")
        (self.data_root / "go").touch()
        self.wait(lambda: self.rows(m) == [], "the task to leave once it has stopped")

    def test_the_list_marks_what_needs_you(self):
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        # What's drawn: each row's mark, and where its name starts.
        marks = lambda: m.execute_script("""
            return [...document.querySelectorAll('[data-testid=item]')].map(row => {
              const mark = row.querySelector('[role=img][aria-label="Needs you"]');
              const box = mark?.getBoundingClientRect();
              const seen = !!(box?.width && box.height && getComputedStyle(mark).visibility === "visible");
              // The name says it too, for someone who can't see the dot.
              const described = row.querySelector('[data-testid=item-open]').getAttribute("aria-describedby");
              if (described !== (mark?.id ?? null)) throw new Error(`the name is described by ${described}`);
              return seen;
            });
        """)
        lefts = lambda: m.execute_script("""
            return [...document.querySelectorAll('[data-testid=item-open]')].map(name => name.getBoundingClientRect().left);
        """)
        self.add_item(m, "say The cafe closes at six.")
        self.add_item(m, "ask me")
        self.wait(lambda: self.rows(m)[0]["status"] == "Working…", "the first to start")
        self.assertEqual(marks(), [False, False], "Skink is on one, and the other waits its turn")
        before = lefts()
        self.screenshot(m, f"{self._testMethodName}-working")
        (self.data_root / "go").touch()
        # The question opens its own task. Go back to see the list.
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=permission-prompt]')"), "the question")
        self.real_click(m, "[data-testid=back]")
        self.wait(lambda: marks() == [True, True], "marks for an answer and for a question")
        self.assertEqual(lefts(), before, "a mark must not move the names")
        self.screenshot(m, f"{self._testMethodName}-marked")
        self.real_click(m, "[data-testid=item]:first-child [data-testid=item-open]")
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=turn-text]')"), "the answer")
        self.real_click(m, "[data-testid=back]")
        self.wait(lambda: marks() == [True, True], "reading an answer to leave its mark")
        self.real_click(m, "[data-testid=item]:first-child [data-testid=item-check]")
        self.wait(lambda: marks() == [False, True], "a ticked-off task to lose its mark")

    def test_done_finishes_a_task_that_never_started(self):
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        self.add_item(m, "say first")
        self.run_item(m, "say second")
        self.real_click(m, "[data-testid=item-stop]")
        disabled = lambda: m.execute_script("""
            return ["composer-input", "composer-send", "composer-done"].map(id =>
              document.querySelector(`[data-testid=${id}]`).disabled);
        """)
        self.wait(lambda: disabled() == [True, True, False], "no box to type a reply nobody can get, but still Done")
        self.screenshot(m, f"{self._testMethodName}-stopped")
        self.real_click(m, "[data-testid=composer-done]")
        self.wait(lambda: [r["state"] for r in self.rows(m)] == ["open", "done"], "the task, ticked, on the list")
        self.assertEqual(m.execute_script("return document.activeElement?.dataset.testid"), "composer-input",
                         "the keyboard goes to the list's box")

    def test_list_is_usable_while_the_model_loads_and_a_run_waits_for_it(self):
        """The list and the box appear, focused and typeable, without
        waiting for the model; "Connecting to the agent…" never appears; a
        run started while the model is still loading waits, says so in
        plain words on the row and in the conversation, offers Stop, and
        starts by itself once the model becomes ready, with nothing typed
        lost. The list itself — opening, editing, ticking and removing any
        item — keeps working throughout."""
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT_MODEL)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        # The model never settles until this test says so, below — so
        # reaching "ready" here proves the shell didn't wait on it.
        self.wait_agent_ready(m)
        # shell.xhtml is a XUL <window> document: there is no document.body.
        body_text = lambda: m.execute_script("return document.getElementById('root')?.innerText ?? ''")
        self.assertNotIn("Connecting to the agent", body_text())
        focused = "return document.activeElement?.dataset.testid"
        self.wait(lambda: m.execute_script(focused) == "composer-input", "the box to have focus on open")
        self.assertEqual(self.rows(m), [], "no text may claim the list is empty, so this only checks there are no rows")
        # Not the actual first frame (wait_agent_ready, above, already let
        # the agent connect) — that's test_the_composer_works_before_the_agent_connects,
        # below. This only shows the list empty with nothing yet to read.
        self.screenshot(m, f"{self._testMethodName}-list-empty")

        self.run_item(m, "say The answer.")
        self.wait(
            lambda: m.execute_script("return document.querySelector('[data-testid=task-status]')?.innerText")
            == "Starts when the model has loaded.",
            "the item's own conversation, already open from Enter, to say it's waiting for the model",
        )
        self.screenshot(m, f"{self._testMethodName}-waiting")
        self.real_click(m, "[data-testid=back]")
        self.wait(lambda: self.rows(m) != [], "the item to be on the list")
        self.assertEqual(self.rows(m)[0]["status"], "Starts when the model has loaded.", "the same wording on the row")
        # Typed while still waiting: nothing here may be lost once it runs.
        self.add_item(m, "fold the laundry")
        self.assertEqual(self.rows(m)[1]["status"], "Starts when the model has loaded.",
                         "a second run started while still loading waits too, in order")

        # A third item, stopped while still waiting: Stop must be offered in
        # place of Start, and stopping it must keep it off the agent
        # entirely — never sent, not even once the model is ready.
        self.add_item(m, "check the weather")
        self.wait(lambda: self.rows(m)[2]["status"] == "Starts when the model has loaded.",
                  "the third item to wait for the model too")
        self.assertIsNotNone(
            m.execute_script("return document.querySelectorAll('[data-testid=item]')[2].querySelector('[data-testid=item-stop]')"),
            "a waiting item offers Stop, not Start, which would do nothing")
        self.real_click(m, "[data-testid=item]:nth-child(3) [data-testid=item-stop]")
        self.wait(lambda: self.rows(m)[2]["status"] in (None, ""), "stopping it while it waits clears its status")

        # The list stays itself while two items still wait: open an earlier
        # one's conversation, edit it, tick it off and on, then remove it —
        # none of that needs the model either.
        self.real_click(m, "[data-testid=item]:nth-child(2) [data-testid=item-open]")
        self.wait(lambda: m.execute_script(
            "return document.querySelector('[data-testid=task-status]')?.innerText") == "Starts when the model has loaded.",
            "the second item's own conversation, also waiting")
        self.real_click(m, "[data-testid=back]")
        self.real_click(m, "[data-testid=item]:nth-child(2) [data-testid=item-edit]")
        self.real_type(m, "[data-testid=item-edit-input]", " (edited)" + Keys.ENTER)
        self.wait(lambda: self.rows(m)[1]["name"] == "fold the laundry (edited)", "editing a waiting item")
        self.real_click(m, "[data-testid=item]:nth-child(2) [data-testid=item-check]")
        self.wait(lambda: self.rows(m)[1]["state"] == "done", "ticking a waiting item off stops its own wait")
        self.real_click(m, "[data-testid=item]:nth-child(2) [data-testid=item-check]")
        self.wait(lambda: self.rows(m)[1]["state"] == "open", "and undo")
        self.real_click(m, "[data-testid=item]:nth-child(2) [data-testid=item-remove]")
        self.wait(lambda: len(self.rows(m)) == 2, "removing a waiting item, leaving the first and the stopped one")

        # A fourth item, queued behind the first while both still wait for
        # the model: proves the agent sees them in the order they were
        # asked for, not just that each one, in isolation, eventually runs.
        self.add_item(m, "say second.")
        self.assertEqual(self.rows(m)[2]["status"], "Starts when the model has loaded.", "queued behind the first, still waiting")

        (self.data_root / "model-state").write_text(json.dumps({"state": "ready"}))
        self.wait(lambda: self.rows(m)[0]["status"] not in (None, "Starts when the model has loaded."),
                  "the first waiting run to start by itself once the model is ready")
        self.wait(lambda: self.rows(m)[0]["status"] == "Ready", "it finishes")
        self.assertIn(self.rows(m)[1]["status"], (None, ""), "the stopped item is never restarted by itself")
        self.wait(lambda: self.rows(m)[2]["status"] == "Ready", "the one queued behind it runs next, and finishes too")
        self.real_click(m, "[data-testid=item]:first-child [data-testid=item-open]")
        self.wait(lambda: m.execute_script(
            "return document.querySelector('[data-testid=turn-text]')?.innerText") == "The answer.",
            "the waiting run's own answer, once it was free to actually run")
        self.screenshot(m, f"{self._testMethodName}-ready")
        self.assertEqual(
            (self.data_root / "prompts.log").read_text().splitlines(),
            ["say The answer.", "say second."],
            "the stopped item, and the edited-then-removed one, never reached the agent; the other two did, in order",
        )

    def test_first_start_with_the_real_agent(self):
        """The packaged agent, nothing set up: the list opens with three
        suggestions and no question. A dismissed one stays gone after a
        restart, and starting one asks where Skink's AI should run."""
        m = self.run_app(ui_next=True)
        self.wait_agent_ready(m)
        offered = lambda: m.execute_script(
            "return [...document.querySelectorAll('[data-testid=suggestion-name]')].map(el => el.innerText)")
        first = ["Find a simple weeknight pasta recipe and open it.",
                 "Open today's top news story and sum it up in three lines.",
                 "Find a well-reviewed book to read this weekend."]
        self.wait(lambda: sorted(offered()) == sorted(first), "the three first-day suggestions")
        self.assertEqual(self.rows(m), [], "suggestions aren't items")
        self.assertFalse(m.execute_script("return !!document.querySelector('[data-testid=choice]')?.open"),
                         "nothing may ask about a model before a task starts")
        self.screenshot(m, f"{self._testMethodName}-first")
        gone, *left = offered()
        self.real_click(m, "[data-testid=suggestion] [data-testid=suggestion-dismiss]")
        self.wait(lambda: offered() == left, "the dismissed one to go")

        self.quit_app(m)
        m = self.run_app(ui_next=True, again=True)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        self.wait(lambda: offered() == left, "the other two after a restart, without the dismissed one")
        self.real_click(m, "[data-testid=suggestion] [data-testid=suggestion-accept]")
        self.choose(m, "cancel")
        self.real_click(m, "[data-testid=back]")
        self.wait(lambda: [row["name"] for row in self.rows(m)] == left[:1], "it to be an ordinary item")
        self.wait(lambda: "isn't set up yet" in (self.rows(m)[0]["status"] or ""), "a no to leave it, with what to do")
        self.assertEqual(offered(), left[1:])

    def test_a_missing_model_still_lets_the_list_work(self):
        """When the model can't load (a missing file here; too little
        memory is the same code path with a different reason, covered
        below), the list still works, and the plain-language message this
        host rewrote onto the in-band failure (SkinkUIHost.sys.mjs) appears
        only once something is actually run — on that item, its row and
        its conversation, not as an upfront banner, and not the shared
        list-wide one either."""
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT_MODEL)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        (self.data_root / "model-state").write_text(json.dumps({"state": "failed", "reason": "model_missing"}))
        self.wait_agent_ready(m)
        self.assertIsNone(m.execute_script(
            "return document.querySelector('[data-testid=list-error]')"),
            "nothing may announce the failed load before anyone asks Skink for anything")
        self.screenshot(m, f"{self._testMethodName}-before")

        # Adding an item starts it, so this is where Skink asks for a model,
        # and where saying no must leave a message, not before.
        self.run_item(m, "say This never runs.")
        self.choose(m, "cancel")
        self.wait(
            lambda: (m.execute_script("return document.querySelector('[data-testid=task-status]')?.innerText") or "")
            not in ("", "Working…"),
            "the message to appear once something was actually asked for",
        )
        message = m.execute_script("return document.querySelector('[data-testid=task-status]').innerText")
        self.assertIn("isn't set up yet", message, f"got: {message!r}")
        self.assertNotIn("model_missing", message, "a raw reason code must never reach the window")
        self.assertIsNone(m.execute_script("return document.querySelector('[data-testid=list-error]')"),
                          "a run's own failure is never the shared, list-wide banner")
        self.screenshot(m, f"{self._testMethodName}-failed")

        self.real_click(m, "[data-testid=back]")
        self.wait(lambda: self.rows(m) != [], "the list keeps working after the failure too")
        self.assertEqual(self.rows(m)[0]["status"], message, "the same message on the row")
        self.real_click(m, "[data-testid=item]:first-child [data-testid=item-edit]")
        self.real_type(m, "[data-testid=item-edit-input]", " (edited)" + Keys.ENTER)
        self.wait(lambda: self.rows(m)[0]["name"] == "say This never runs. (edited)", "editing still works after the failure")
        self.real_click(m, "[data-testid=item]:first-child [data-testid=item-check]")
        self.wait(lambda: self.rows(m)[0]["state"] == "done", "ticking off still works after the failure")
        self.real_click(m, "[data-testid=item-remove]")
        self.wait(lambda: self.rows(m) == [], "removing still works after the failure")

    def test_suggestions_are_offered_started_and_dismissed(self):
        """Before there's a model, the list offers suggestions that don't
        look or act like the person's own items. Dismissing one starts
        nothing; starting one makes it an ordinary item and runs it."""
        texts = ["Find a simple weeknight pasta recipe and open it.",
                 "Open today's top news story and sum it up in three lines.",
                 "Find a well-reviewed book to read this weekend."]
        later = {"text": "Book the dentist.", "reason": "You mentioned this on Tuesday."}
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT_MODEL, files={
            "suggestions": [{"text": t} for t in texts] + [later],
            "model-state": {"state": "failed", "reason": "model_missing"}})
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)

        def offered():
            return m.execute_script("return [...document.querySelectorAll('[data-testid=suggestion-name]')].map(e => e.innerText)")

        self.wait(lambda: offered() == texts, "three suggestions, with no model")
        self.assertEqual(self.rows(m), [], "a suggestion isn't on the list")
        # Measured against the row that would clip it, not its own box.
        self.assertEqual(m.execute_script("""
            return [...document.querySelectorAll('[data-testid=suggestion]')].filter(row => {
              const box = row.getBoundingClientRect();
              return row.querySelector('input') || getComputedStyle(row).borderTopStyle !== 'dashed' ||
                [...row.querySelectorAll('p, button')].some(el => {
                  const range = document.createRange();
                  range.selectNodeContents(el);
                  const r = range.getBoundingClientRect();
                  return !r.width || r.left < box.left || r.right > box.right || r.top < box.top || r.bottom > box.bottom;
                });
            }).length;
        """), 0, "each is outlined, has no checkbox, and shows all its text")
        self.screenshot(m, f"{self._testMethodName}-first-start")

        self.real_click(m, "[data-testid=suggestion]:nth-of-type(2) [data-testid=suggestion-dismiss]")
        self.wait(lambda: offered() == [texts[0], texts[2], "Book the dentist."], "the dismissed one to make room for the next")
        self.assertEqual(m.execute_script("return document.querySelector('[data-testid=suggestion-reason]').innerText"),
                         "You mentioned this on Tuesday.")
        self.assertEqual(self.rows(m), [], "dismissing adds nothing")
        self.assertFalse((self.data_root / "prompts.log").exists(), "nothing may run until it's started")

        self.real_click(m, "[data-testid=suggestion] [data-testid=suggestion-accept]")
        self.choose(m, "cancel")
        self.wait(lambda: m.execute_script("return document.querySelector('.skink-item-head h1')?.innerText") == texts[0],
                  "a started suggestion to open like an item you typed")
        self.real_click(m, "[data-testid=back]")
        self.wait(lambda: [r["name"] for r in self.rows(m)] == [texts[0]], "it to be an ordinary item")
        self.assertEqual(offered(), [texts[2], "Book the dentist."])
        self.assertIn("isn't set up yet", self.rows(m)[0]["status"])
        self.screenshot(m, f"{self._testMethodName}-started")

    def choose(self, m: Marionette, answer: str) -> None:
        """Answers the question of where Skink's AI should run."""
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=choice]')?.open"), "the question")
        self.real_click(m, f"[data-testid=choice-{answer}]")

    def test_a_first_task_waits_for_the_download(self):
        """With no model, a first task asks where Skink's AI should run and
        stays in the list. Saying no, a download that breaks off and one the
        person cancels each leave it there with a way to retry, and once a
        download finishes it runs without being typed again."""
        content = b"not a model" * 40000
        mode = {"now": "break"}
        go = threading.Event()
        self.addCleanup(go.set)

        class Model(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                self.send_response(200)
                self.send_header("Content-Length", str(len(content)))
                self.end_headers()
                self.wfile.write(content[:len(content) // 2])
                self.wfile.flush()
                if mode["now"] == "break":
                    self.connection.shutdown(socket.SHUT_RDWR)
                    return
                go.wait(60)
                try:
                    self.wfile.write(content[len(content) // 2:])
                except OSError:
                    pass  # cancelled

        server = ThreadingHTTPServer(("127.0.0.1", 0), Model)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        stand_in = {"url": f"http://127.0.0.1:{server.server_port}/model", "bytes": len(content),
                    "sha256": hashlib.sha256(content).hexdigest()}
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT_MODEL, extra_env={"SKINK_TEST_MODEL": json.dumps(stand_in)},
                         files={"model-state": {"state": "failed", "reason": "model_missing"}},
                         extra_prefs={"skink.agent.model": ""})
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        models = self.data_root / "service/models"
        status = lambda: (self.rows(m) or [{}])[0].get("status") or ""
        retry = lambda: self.real_click(m, "[data-testid=item-run]")

        self.add_item(m, "say Hello.")
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=choice]')?.open"), "the question")
        self.assertIn("Waiting for you to choose", status())
        self.screenshot(m, f"{self._testMethodName}-question")
        self.choose(m, "cancel")
        self.wait(lambda: "isn't set up yet" in status(), "a no to leave the task, with what to do")

        retry()
        self.choose(m, "local")
        self.wait(lambda: "couldn’t finish the download" in status(), "a broken download to say so on the task")
        self.assertEqual(list(models.iterdir()), [], "nothing half-downloaded is left")
        self.screenshot(m, f"{self._testMethodName}-interrupted")

        # The same from the line at the bottom, with no task to say it on.
        line = lambda: self.model_line(m)
        self.real_click(m, "[data-testid=item-remove]")
        self.wait(lambda: self.rows(m) == [], "the task to go")
        self.real_click(m, "[data-testid=model-change]")
        self.choose(m, "local")
        self.wait(lambda: "didn’t finish" in line() and "Try again" in line(), "the line to say so")
        self.screenshot(m, f"{self._testMethodName}-line")
        self.real_click(m, "[data-testid=model-change]")
        self.wait(lambda: "couldn’t finish the download" in (m.execute_script(
            "return document.querySelector('[data-testid=choice-error]')?.textContent") or ""), "the question to say why")
        mode["now"] = "hold"
        self.choose(m, "local")
        self.wait(lambda: "Downloading 50%" in line(), "the download the person started")
        self.add_item(m, "say Hello.")
        self.wait(lambda: status() == "Downloading 50%. Starts when done.", "a task to wait for it")
        self.real_click(m, "[data-testid=item-stop]")
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=item-run]')"), "the task to stop waiting")
        time.sleep(1)
        self.assertIn("Downloading 50%", line(), "stopping the task leaves the person's own download alone")
        self.real_click(m, "[data-testid=model-cancel]")
        self.wait(lambda: "not set up yet" in line(), "their download to stop")

        top = lambda: m.execute_script("return document.querySelector('[data-testid=item]').getBoundingClientRect().top")
        before = top()
        retry()
        self.choose(m, "local")
        downloading = "Downloading 50%. Starts when done."
        self.wait(lambda: status() == downloading, "the download's progress, on the task")
        self.assertEqual(top(), before, "a download must not move the page")
        self.screenshot(m, f"{self._testMethodName}-downloading")
        # Straight back in, while the stopped download may still be closing.
        self.real_click(m, "[data-testid=item-stop]")
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=item-run]')"), "stopping to leave the task")
        retry()
        self.choose(m, "local")
        self.wait(lambda: status() == downloading, "another try")
        self.wait(lambda: len(list(models.iterdir())) == 1, "the stopped download's file to go")
        self.assertFalse((self.data_root / "prompts.log").exists(), "nothing may run before there's a model")
        go.set()
        self.wait(lambda: (self.data_root / "prompts.log").exists(), "the task to start by itself")
        self.wait(lambda: status() in ("Ready", "Hello."), "it to finish")
        self.assertEqual((self.data_root / "prompts.log").read_text().splitlines(), ["say Hello."])
        self.assertEqual([p.read_bytes() for p in models.iterdir()], [content])
        self.screenshot(m, f"{self._testMethodName}-ran")

    def test_too_little_memory_still_lets_the_list_work(self):
        """The other reason a load can fail — too little free memory,
        with its own required/available byte counts — gets the same
        plain-language treatment: on the item, row and conversation, no
        banner, no raw reason or number of bytes. The byte counts here are
        realistic (not round, short numbers), so the row's text is as long
        as a real refusal's, and must fit the box that clips it, not just
        be present in innerText (which reads past any clipping)."""
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT_MODEL)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        (self.data_root / "model-state").write_text(json.dumps(
            {"state": "failed", "reason": "memory", "required": 6_871_947_674, "available": 1_073_741_824}))
        self.wait_agent_ready(m)
        self.run_item(m, "say This never runs either.")
        self.wait(
            lambda: (m.execute_script("return document.querySelector('[data-testid=task-status]')?.innerText") or "")
            not in ("", "Working…"),
            "the message to appear once something was actually asked for",
        )
        message = m.execute_script("return document.querySelector('[data-testid=task-status]').innerText")
        self.assertIn("isn’t enough free memory", message, f"got: {message!r}")
        self.assertIn("6.4 GB", message, f"got: {message!r}")
        self.assertIn("1.0 GB", message, f"got: {message!r}")
        self.assertNotIn("6871947674", message, "a raw byte count must never reach the window")
        self.assertNotIn("1073741824", message, "a raw byte count must never reach the window")
        self.assertIsNone(m.execute_script("return document.querySelector('[data-testid=list-error]')"),
                          "a run's own failure is never the shared, list-wide banner")
        self.screenshot(m, f"{self._testMethodName}-failed")

        self.real_click(m, "[data-testid=back]")
        self.wait(lambda: self.rows(m) != [], "the list keeps working after the failure too")
        self.assertEqual(self.rows(m)[0]["status"], message, "the same message on the row")
        # innerText reads the whole string regardless of clipping, so
        # measure what's actually visible: the status text's own laid-out
        # range against the element's box, the same way as other clipped
        # labels elsewhere in this app (see AGENTS.md's "Rendered checks").
        fit = m.execute_script("""
            const el = document.querySelector('[data-testid=item-status]');
            const box = el.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(el);
            const text = range.getBoundingClientRect();
            return {fits: text.bottom <= box.bottom + 1, textBottom: text.bottom, boxBottom: box.bottom};
        """)
        self.assertTrue(fit["fits"], f"the row cuts the message off: {fit}")
        self.screenshot(m, f"{self._testMethodName}-row")

    def test_the_agent_failing_to_start_says_what_to_do(self):
        """"Connecting to the agent…" is gone, and if the agent can't
        start at all, the window says what's wrong and what to do, in
        plain words."""
        m = self.run_app(ui_next=True, agent="#!PYTHON -u\nimport sys\nsys.exit(1)\n")
        self.addCleanup(self.screenshot, m, self._testMethodName)
        def status():
            return m.execute_script("""
                const el = document.querySelector('[data-testid=agent-status]');
                return el && {state: el.dataset.state, text: el.innerText};
            """)
        self.wait(lambda: (status() or {}).get("state") == "unavailable", "the status to settle on unavailable")
        info = status()
        self.assertTrue(info["text"], "an unavailable agent must still say something, not a blank window")
        self.assertNotIn("agent", info["text"].lower(), "wording for a non-developer never says \"agent\"")
        self.screenshot(m, f"{self._testMethodName}-unavailable")

    def test_the_composer_works_before_the_agent_connects(self):
        """Before the agent has even connected (held here until a file
        appears, well before initialize() could ever be sent), the box is
        already enabled and focused, with no "Connecting" text. Enter
        keeps the typed text in the box; once the agent connects, it's
        sent exactly once and its conversation opens."""
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT_HELD_READY)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        box = "[data-testid=composer-input]"
        value = f"return document.querySelector('{box}')?.value"
        body_text = lambda: m.execute_script("return document.getElementById('root')?.innerText ?? ''")
        self.wait(lambda: m.execute_script("return document.activeElement?.dataset.testid") == "composer-input",
                  "the box focused before the agent has connected at all")
        self.assertNotIn("Connecting to the agent", body_text())
        self.screenshot(m, f"{self._testMethodName}-held")
        self.real_type(m, box, "say hello" + Keys.ENTER)
        self.wait(lambda: m.execute_script(value) == "say hello",
                  "Enter keeps the text on screen; nothing can send it yet")
        (self.data_root / "start").write_text("")
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=back]')"),
                  "its conversation to open once the agent connects and the queued send goes through")
        self.wait(lambda: (self.data_root / "prompts.log").exists() and
                  (self.data_root / "prompts.log").read_text().splitlines() == ["say hello"],
                  "sent exactly once, only once the hold was released")

    def test_editing_before_the_agent_connects_drops_the_queued_send(self):
        """Enter before the agent connects queues the typed text; editing
        the box for real (not Composer's own optimistic clear-and-restore)
        before it connects abandons that queued send — the edited text
        stays, and the original message never reaches the agent. Emptying
        the box entirely is still a real edit, the same as any other: it
        must abandon the queue too, not just everything but "" ("" is also
        what Composer's own clear-before-send uses, but only while nothing
        is queued yet, which is what actually tells the two apart)."""
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT_HELD_READY)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        box = "[data-testid=composer-input]"
        value = f"return document.querySelector('{box}')?.value"
        self.wait(lambda: m.execute_script("return document.activeElement?.dataset.testid") == "composer-input",
                  "the box focused before the agent has connected at all")
        self.real_type(m, box, "say hello" + Keys.ENTER)
        self.wait(lambda: m.execute_script(value) == "say hello", "queued, held in the box")
        self.real_type(m, box, " there")
        self.wait(lambda: m.execute_script(value) == "say hello there", "a real edit, kept as typed")

        # A second queued send, abandoned by emptying the box instead of
        # editing it: the bug was that this exact case (an edit down to
        # "", not away from it) fell through to the exception that only
        # Composer's own pre-send clear needed, so the first queued send
        # (not this one) escaped and still reached the agent. Backspace,
        # not WebElement.clear(): the latter can set the field's value
        # without an input event React notices, which would make this
        # pass for the wrong reason (nothing ever reaching setDraftTracked
        # at all) rather than for the fix actually being right.
        self.real_type(m, box, Keys.ENTER)
        self.wait(lambda: m.execute_script(value) == "say hello there", "queued again, held in the box")
        self.real_type(m, box, Keys.BACK_SPACE * len("say hello there"))
        self.wait(lambda: m.execute_script(value) == "", "emptying it for real, kept empty")

        (self.data_root / "start").write_text("")
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=back]')") is False,
                  "never opens a conversation: nothing queued survived the edits")
        time.sleep(1)  # a wrongly-sent message would have reached this file by now
        self.assertFalse((self.data_root / "prompts.log").exists(), "neither abandoned message may reach the agent")
        self.assertEqual(m.execute_script(value), "", "the box is exactly as it was left: empty")
        self.screenshot(m, f"{self._testMethodName}-after")

    def test_a_queued_send_that_fails_once_the_agent_connects_keeps_the_text(self):
        """Enter before the agent connects queues the text; if the add
        itself then fails once the agent connects, the text comes back —
        the same as a send typed after the agent was already there."""
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT_HELD_READY)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        (self.data_root / "fail-add").write_text("")
        box = "[data-testid=composer-input]"
        value = f"return document.querySelector('{box}')?.value"
        self.wait(lambda: m.execute_script("return document.activeElement?.dataset.testid") == "composer-input",
                  "the box focused before the agent has connected at all")
        self.real_type(m, box, "say hello" + Keys.ENTER)
        self.wait(lambda: m.execute_script(value) == "say hello", "queued, held in the box")
        (self.data_root / "start").write_text("")
        self.wait_agent_ready(m)
        self.wait(lambda: m.execute_script(value) == "say hello",
                  "a failed add must bring the queued text back, not lose it")
        self.assertIsNone(m.execute_script("return document.querySelector('[data-testid=back]')"),
                          "never opens a conversation: the add itself failed")
        self.screenshot(m, f"{self._testMethodName}-after")

    def test_a_reply_stopped_before_it_is_sent_keeps_newer_typing_too(self):
        """A reply that's stopped while it waits was never sent, so it goes
        back in the box, ahead of anything typed since."""
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        go = self.data_root / "go"
        go.write_text("")
        self.add_item(m, "say First.")
        self.wait(lambda: self.rows(m)[0]["status"] == "Ready", "a conversation to reply in")
        go.unlink()
        self.add_item(m, "say Second.")
        self.wait(lambda: self.rows(m)[1]["status"] == "Working…", "another item to keep Skink busy")
        self.real_click(m, "[data-testid=item]:first-child [data-testid=item-open]")
        box = "[data-testid=composer-input]"
        value = f"return document.querySelector('{box}')?.value"
        self.wait(lambda: m.execute_script(f"return document.querySelector('{box}')?.disabled") is False, "the reply box")
        self.real_type(m, box, "say Held." + Keys.ENTER)
        self.wait(lambda: m.execute_script("return document.querySelector('[data-testid=task-status]')?.innerText")
                  == "Waiting for its turn…", "the reply to wait")
        self.real_type(m, box, "something newer")
        self.real_click(m, "[data-testid=item-stop]")
        self.wait(lambda: m.execute_script(value) == "say Held.\n\nsomething newer", "both texts in the box")
        go.write_text("")
        self.real_click(m, "[data-testid=back]")
        self.wait(lambda: self.rows(m)[1]["status"] == "Ready", "the other item to finish")
        self.real_click(m, "[data-testid=item]:first-child [data-testid=item-open]")
        self.wait(lambda: m.execute_script(value) == "say Held.\n\nsomething newer", "the unsent text, still in the box")
        asked = m.execute_script("return [...document.querySelectorAll('[data-testid=turn-question]')].map(q => q.innerText)")
        self.assertEqual(asked, ["say First."], "the stopped reply must never be sent")

    def test_typed_text_survives_an_agent_that_cant_start(self):
        """Enter's text stays in the box even once the agent is declared
        unavailable, since nothing could ever have sent it."""
        m = self.run_app(ui_next=True, agent="#!PYTHON -u\nimport sys\nsys.exit(1)\n")
        self.addCleanup(self.screenshot, m, self._testMethodName)
        box = "[data-testid=composer-input]"
        self.wait(lambda: m.execute_script(f"return !!document.querySelector('{box}')"), "the box")
        self.real_type(m, box, "say hello" + Keys.ENTER)
        def status():
            return m.execute_script("""
                const el = document.querySelector('[data-testid=agent-status]');
                return el && el.dataset.state;
            """)
        self.wait(lambda: status() == "unavailable", "the status to settle on unavailable")
        self.assertEqual(m.execute_script(f"return document.querySelector('{box}')?.value"), "say hello",
                          "typed text must never vanish just because the agent couldn't start")
        self.screenshot(m, f"{self._testMethodName}-unavailable")

    def test_each_item_keeps_its_own_page(self):
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        for name in ("a", "b", "c"):
            (folder / f"{name}.html").write_text(f"<!doctype html><title>{name}</title><h1>Page {name}</h1>")
        server = self.enterContext(
            ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=str(folder))))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        url = lambda name: f"http://127.0.0.1:{server.server_port}/{name}.html"
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        (self.data_root / "go").touch()
        self.wait_agent_ready(m)
        # The page on show, as drawn: null when the task or list has the window to itself.
        showing = lambda: m.execute_script("""
            const area = document.getElementById("panes");
            const seen = [...area.children].filter(b => b.getBoundingClientRect().width && b.style.visibility === "visible");
            return seen.length ? seen.map(b => b.currentURI.spec).join(" ") : null;
        """)
        back = lambda: (self.real_click(m, "[data-testid=back]"),
                        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=list]')"), "the list"))
        go = lambda n: self.real_click(m, f"[data-testid=item]:nth-child({n}) [data-testid=item-open]")

        self.run_item(m, "open " + url("a"))
        self.wait(lambda: showing() == url("a"), "the first item's page")
        # The scripted agent can't take a new item until it has answered.
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=turn-text]')"), "its answer")
        back()
        self.wait(lambda: showing() is None, "the list to have the window to itself")
        # The bug this check is for: a new item opened on the last one's page.
        self.run_item(m, f"say **Bold** words and [a link]({url('c')}).")
        self.wait(lambda: m.execute_script("return document.querySelector('[data-testid=turn-text] strong')?.innerText") == "Bold",
                  "formatted text")
        self.assertIsNone(showing(), "a new item must not start on another item's page")
        self.assertNotIn("**", m.execute_script("return document.querySelector('[data-testid=turn-text]').innerText"))
        self.screenshot(m, f"{self._testMethodName}-markdown")
        self.real_click(m, "[data-testid=turn-text] .skink-link")
        self.wait(lambda: showing() == url("c"), "the link, in its own item's page")
        back()
        # A page opened in the background stays there.
        self.add_item(m, "open " + url("b"))
        self.wait(lambda: self.rows(m)[2]["status"] == "Ready", "the third item to finish")
        self.assertIsNone(showing(), "a background item must not take over the window")
        for n, name in ((1, "a"), (3, "b"), (2, "c")):
            go(n)
            self.wait(lambda: showing() == url(name), f"item {n}'s own page")
            self.assertEqual(m.execute_script("return document.activeElement?.dataset.testid"), "composer-input",
                             "showing a page must not take the keyboard from the box")
            back()
            self.wait(lambda: showing() is None, "the list alone again")
        self.real_click(m, "[data-testid=item]:first-child [data-testid=item-check]")
        self.wait(lambda: len(self.rows(m)) == 2, "the ticked-off item to leave")
        self.wait(lambda: sorted(m.execute_script("return window.skinkPaneHost.list().map(p => p.url)")) == [url("b"), url("c")],
                  "its page to close with it")

    def test_an_items_page_comes_back(self):
        asked = []
        finish = threading.Event()  # until then, /missing answers 404 but never ends
        self.addCleanup(finish.set)

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                asked.append(self.path)
                self.send_response(404 if self.path.startswith("/missing") else 200)
                self.send_header("Content-Type", "text/html")
                self.end_headers()
                self.wfile.write(f"<!doctype html><title>{self.path}</title><a href=/next>Next</a>".encode())
                if self.path == "/missing":
                    self.wfile.write(b"<p>Not here.</p>" * 500)
                    self.wfile.flush()
                    finish.wait(60)

        server = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Handler))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        site = f"http://127.0.0.1:{server.server_port}"
        loads = lambda: [path for path in asked if path != "/favicon.ico"]
        file = lambda: json.loads((self.data_root / "items.json").read_text())
        saved = lambda: [item.get("page", "never") for item in file()]
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT)
        (self.data_root / "go").touch()

        def restarted():
            asked.clear()
            m = self.run_app(ui_next=True, again=True)
            self.wait_agent_ready(m)
            self.wait(lambda: len(self.rows(m)) == 4, "the list")
            return m

        showing = lambda: m.execute_script("return window.skinkPaneHost.selected()?.currentURI.spec ?? null")
        go = lambda n: self.real_click(m, f"[data-testid=item]:nth-child({n}) [data-testid=item-open]")
        opened = lambda: m.execute_script("return !!document.querySelector('[data-testid=conversation], [data-testid=back]')")

        def back():
            self.real_click(m, "[data-testid=back]")
            self.wait(lambda: showing() is None, "the list alone")

        self.wait_agent_ready(m)
        for name in ("one", "two", "three"):
            self.add_item(m, f"open {site}/{name}")
        self.add_item(m, "say nothing to see")
        self.wait(lambda: [r["status"] for r in self.rows(m)] == ["Ready"] * 4, "every item to finish")
        go(1)
        self.wait(lambda: showing() == f"{site}/one", "the first item's page")
        tab = m.execute_script("return String(window.skinkPaneHost.selected().browserId)")
        self.ui_in_pane(m, tab, "document.querySelector('a').click()")
        self.wait(lambda: showing() == f"{site}/next", "the link clicked in it")
        back()
        go(3)
        self.wait(lambda: showing() == f"{site}/three", "the third item's page")
        m.execute_script("window.skinkPaneHost.close(String(window.skinkPaneHost.selected().browserId))")
        self.wait(lambda: saved() == [f"{site}/next", f"{site}/two", None, "never"], f"each page to be saved, not {saved()}")
        self.quit_app(m)
        self.assertEqual(saved(), [f"{site}/next", f"{site}/two", None, "never"], "quitting must not count as closing")

        m = restarted()
        self.assertEqual((loads(), m.execute_script("return window.skinkPaneHost.list().length")), ([], 0),
                         "the list must not load any page")
        go(1)
        self.wait(lambda: showing() == f"{site}/next", "the page the first item was last on")
        self.wait(lambda: loads() == ["/next"], f"only that page to load, not {loads()}")
        self.assertEqual(m.execute_script("return document.activeElement?.dataset.testid"), "composer-input",
                         "a page coming back must not take the keyboard from the box")
        self.screenshot(m, f"{self._testMethodName}-quit")
        back()
        for n in (3, 4):
            go(n)
            self.wait(opened, f"item {n}'s conversation")
            time.sleep(0.5)
            self.assertIsNone(showing(), f"item {n} has no page to bring back")
            self.real_click(m, "[data-testid=back]")
        go(1)
        self.wait(lambda: showing() == f"{site}/next", "the same page")
        self.assertEqual(loads(), ["/next"], "coming back to an item must not load its page again")
        # A move within the page, as many sites make, then a crash.
        tab = m.execute_script("return String(window.skinkPaneHost.selected().browserId)")
        self.ui_in_pane(m, tab, "history.pushState({}, '', '/within#part')")
        self.wait(lambda: saved()[0] == f"{site}/within#part", "the new address to be saved", timeout=3)
        self.crash_app()

        m = restarted()
        go(1)
        self.wait(lambda: showing() == f"{site}/within#part", "the last page from before the crash")
        self.screenshot(m, f"{self._testMethodName}-crash")
        back()
        go(2)
        self.wait(lambda: showing() == f"{site}/two", "the second item's own page")
        self.assertEqual(loads(), ["/within", "/two"])
        # A page of its own that hasn't loaded yet comes to the front, and the
        # one behind it is closed: that one doesn't come back.
        m.execute_script("""
            const host = window.skinkPaneHost, [task, chat] = [host.selected().skinkTask, host.selected()];
            host.reveal(host.createPane({ task, event() {}, report() {}, stop() {} }));
            host.close(String(chat.browserId));
        """)
        self.wait(lambda: saved()[1] is None, "the closed page to be forgotten")
        m.execute_script("window.skinkPaneHost.close(String(window.skinkPaneHost.selected().browserId))")
        self.quit_app(m)

        # Skink is stopped before it knows that a page isn't there.
        items = file()
        items[1] = {**items[1], "page": f"{site}/two", "text": f"open {site}/missing", "status": "cancelled"}
        del items[1]["result"]
        (self.data_root / "items.json").write_text(json.dumps(items))
        m = restarted()
        self.real_click(m, "[data-testid=item]:nth-child(2) [data-testid=item-run]")
        self.wait(lambda: m.execute_script("return window.skinkPaneHost.list().map(page => page.url)") == [f"{site}/missing"],
                  "the missing page to arrive")
        (self.data_root / "stop").touch()
        self.wait(lambda: self.rows(m)[1]["status"] == "Ready", "Skink to be stopped")
        time.sleep(2)
        self.assertEqual(saved()[1], f"{site}/two", "a page that isn't there must not be kept")
        # It tries another, then goes back to the first.
        (self.data_root / "stop").unlink()
        finish.set()
        go(2)
        self.real_type(m, "[data-testid=composer-input]", f"open {site}/missing-too" + Keys.ENTER)
        self.wait(lambda: "/missing-too" in loads(), "Skink to try another page")
        self.wait(lambda: self.turn_text(m) == f"{site}/missing-too", "the turn to end")
        self.wait(lambda: showing() == f"{site}/missing", "the page before it")
        time.sleep(2)
        self.assertEqual(saved()[1], f"{site}/two", "going back to a page that isn't there must not keep it")
        self.quit_app(m)

        # Skink tries a page that isn't there, for an item nobody has opened
        # since the restart. An item with two pages leaves the list.
        items = file()
        items[1] = {**items[1], "page": f"{site}/two", "text": f"open {site}/missing", "status": "cancelled"}
        items[1].pop("result", None)
        items[2]["page"] = f"{site}/three"
        with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as closed:
            down = f"http://127.0.0.1:{closed.server_port}/"
        items[0]["page"] = down
        # Firefox refuses this one, and leaves it out of the pane's history.
        items[3]["page"] = refused = "http://127.0.0.1:1/"
        (self.data_root / "items.json").write_text(json.dumps(items))
        m = restarted()
        self.real_click(m, "[data-testid=item]:nth-child(2) [data-testid=item-run]")
        self.wait(lambda: self.rows(m)[1]["status"] == "Ready", "the second item to finish")
        self.assertIn("/missing", loads())
        self.wait(lambda: saved()[1] == f"{site}/two", f"a missing page to change nothing, not {saved()}")
        go(2)
        self.wait(lambda: showing() == f"{site}/two", "the second item's page, still")
        back()
        go(3)
        self.wait(lambda: showing() == f"{site}/three", "the third item's page")
        tab = m.execute_script("return String(window.skinkPaneHost.selected().browserId)")
        self.ui_in_pane(m, tab, "window.open('/popup')")
        self.wait(lambda: saved()[2] == f"{site}/popup", "the page it opened, now in front")
        back()
        self.real_click(m, "[data-testid=item]:nth-child(3) [data-testid=item-check]")
        self.wait(lambda: len(self.rows(m)) == 3, "the ticked-off item to leave")
        self.wait(lambda: m.execute_script("return window.skinkPaneHost.list().length") == 1, "its pages to close")
        time.sleep(0.5)
        self.assertEqual(saved()[2], f"{site}/popup", "leaving the list is not closing the page")
        # Skink tries it beside a page that couldn't come back.
        failed = lambda: m.execute_script(
            "return window.skinkPaneHost.selected()?.documentURI?.spec ?? ''").startswith("about:neterror")
        for row, item, address in ((1, 0, down), (3, 3, refused)):
            go(row)
            self.wait(failed, "the page that can't load")
            asked.clear()
            self.real_type(m, "[data-testid=composer-input]", f"open {site}/missing" + Keys.ENTER)
            self.wait(lambda: "/missing" in loads(), "Skink to try the page")
            self.wait(lambda: self.turn_text(m) == f"{site}/missing", "the turn to end")
            time.sleep(0.5)
            self.assertEqual(saved()[item], address, "still the page from before")
            self.real_click(m, "[data-testid=back]")
        self.quit_app(m)
        items = file()
        items[0]["page"] = f"{site}/within#part"
        items[2]["state"] = "open"
        (self.data_root / "items.json").write_text(json.dumps(items))

        # The site is gone, and the file holds an address no page may have.
        server.shutdown()
        server.server_close()
        items = file()
        items[1]["page"] = "file:///etc/hosts"
        (self.data_root / "items.json").write_text(json.dumps(items))
        m = restarted()
        self.addCleanup(self.screenshot, m, self._testMethodName)
        go(2)
        self.wait(opened, "the second item's conversation")
        time.sleep(0.5)
        self.assertIsNone(showing(), "only a web page may come back")
        self.real_click(m, "[data-testid=back]")
        go(1)
        self.wait(lambda: m.execute_script("return window.skinkPaneHost.selected()?.documentURI?.spec ?? ''").startswith("about:neterror"),
                  "the page to say it can't load")
        self.real_type(m, "[data-testid=composer-input]", "say still here" + Keys.ENTER)
        self.wait(lambda: self.turn_text(m) == "still here", "an answer beside it")
        self.assertEqual(saved()[0], f"{site}/within#part", "a page that didn't load is tried again next time")

    def turn_text(self, m: Marionette) -> str:
        """The newest answer in the conversation on show."""
        return (m.execute_script(
            "return [...document.querySelectorAll('[data-testid=turn-text]')].at(-1)?.innerText") or "").strip()

    def pages_server(self, folder: Path) -> str:
        """Serves `folder`, with a check-you're-human page at /check."""
        class Handler(SimpleHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                if self.path == "/slow.html":
                    slow.wait(60)
                if self.path == "/nothing":
                    self.send_response(204)
                    self.end_headers()
                    return
                if self.path != "/check":
                    return super().do_GET()
                self.send_response(403)
                self.send_header("Content-Type", "text/html")
                self.end_headers()
                self.wfile.write(b"<!doctype html><title>Just a moment...</title><h1>Are you a person?</h1>")

        slow = self.slow = threading.Event()
        self.addCleanup(slow.set)
        server = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=str(folder))))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        return f"http://127.0.0.1:{server.server_port}"

    def pointed(self, m: Marionette) -> dict:
        """The highlight on the page on show, against the passage it's for
        and the part of the page that can be seen."""
        tab = m.execute_script("return String(window.skinkPaneHost.selected().browserId)")
        return self.ui_in_pane(m, tab, """
            const box = document.getElementById("__skink_point")?.getBoundingClientRect();
            const line = document.getElementById("tuesday").getBoundingClientRect();
            return {
              covers: !!box && box.top <= line.top && box.bottom >= line.bottom && box.left <= line.left && box.right >= line.right,
              tight: !!box && box.height < line.height + 40,
              inView: line.top >= 0 && line.bottom <= innerHeight && line.width > 0,
            };
        """)

    def test_the_agent_reads_and_points_at_a_page(self):
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (folder / "hours.html").write_text(
            "<!doctype html><meta charset=utf-8><title>Library\nURL: http://elsewhere.example/</title><style>p{margin:0;height:3000px}</style>"
            "<h1>Hours</h1><p>Far above.</p><table><tr><td>Mon</td><td>10 a.m. – 6 p.m.</td></tr>"
            "<tr id=tuesday><td>Tue</td><td>10 a.m. – 8 p.m.</td></tr></table><p>Far below.</p>")
        base = self.pages_server(folder)
        hours, closed = base + "/hours.html", "http://127.0.0.1:1/"
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        (self.data_root / "go").touch()
        self.wait_agent_ready(m)
        used = self.data_root / "used"

        def ask(calls, stay=False):
            """What each call answered."""
            used.unlink(missing_ok=True)
            (self.add_item if stay else self.run_item)(m, "use " + json.dumps(calls))
            self.wait(lambda: used.exists() and used.read_text().count("\n") == len(calls), "the calls", timeout=60)
            return [json.loads(line) for line in used.read_text().splitlines()]

        showing = lambda: m.execute_script("return window.skinkPaneHost.selected()?.currentURI.spec ?? null")
        listed = lambda: (self.real_click(m, "[data-testid=back]"),
                          self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=list]')"), "the list"))
        point = ["webpane_point", {"text": "tue 10 a.m. - 8 p.m."}]

        opened, read, pointed, missing = ask([["webpane_open", {"url": hours}], ["webpane_read", {}], point,
                                              ["webpane_point", {"text": "closed on Tuesdays"}]])
        self.assertEqual([opened["failed"], read["failed"], pointed["failed"], missing["failed"]], [False, False, False, True],
                         [opened, read, pointed, missing])
        self.assertIn("8 p.m.", read["text"])
        lines = read["text"].splitlines()
        self.assertEqual([line for line in lines if line.startswith("URL: ")], ["URL: " + hours],
                         "a page's title must not pass for another address")
        self.wait(lambda: self.pointed(m) == {"covers": True, "tight": True, "inView": True}, "the passage, marked and in view")
        # Steps are in the agent's words, not tool names.
        self.wait(lambda: m.execute_script("return [...document.querySelectorAll('[data-testid=tool-call]')].map(r => r.innerText)")
                  == [f"Did step {i}" for i in range(4)], "each step in the agent's words")
        self.screenshot(m, f"{self._testMethodName}-pointed")
        listed()

        # A page that isn't there leaves the one before it, still readable.
        results = ask([["webpane_open", {"url": hours}], ["webpane_open", {"url": base + "/gone.html"}],
                       ["webpane_open", {"url": closed}], ["webpane_read", {}]])
        self.assertEqual([r["failed"] for r in results], [False, True, True, False], results)
        self.assertIn("URL: " + hours, results[3]["text"])
        self.wait(lambda: showing() == hours, "the page from before")
        listed()

        # With none before it, there is no page, and nothing to read.
        results = ask([["webpane_open", {"url": closed}], ["webpane_open", {"url": base + "/gone.html"}],
                       ["webpane_read", {}], point])
        self.assertEqual([r["failed"] for r in results], [True] * 4, results)
        self.assertIsNone(showing(), "a page that didn't open must not stay on show")
        self.screenshot(m, f"{self._testMethodName}-none")
        listed()

        # A check only a person can pass stays, for the person.
        results = ask([["webpane_open", {"url": base + "/check"}]])
        self.assertTrue(results[0]["failed"], results)
        self.assertIn("Just a moment", results[0]["text"])
        self.assertEqual(showing(), base + "/check")
        listed()

        # A slow page isn't taken for the one before it, and can't replace it later.
        (folder / "slow.html").write_text("<!doctype html><title>Slow</title><h1>Too late</h1>")
        results = ask([["webpane_open", {"url": hours}], ["webpane_open", {"url": base + "/slow.html"}], ["webpane_read", {}]])
        self.assertEqual([r["failed"] for r in results], [False, True, False], results)
        self.assertIn("URL: " + hours, results[2]["text"])
        self.slow.set()
        time.sleep(2)
        self.assertEqual(showing(), hours, "a late page must not replace the one on show")
        self.assertNotIn("Slow", m.execute_script("return window.skinkPaneHost.selected().contentTitle"))
        listed()

        # An address with nothing to show leaves the page before; a place in the same page opens.
        results = ask([["webpane_open", {"url": hours}], ["webpane_open", {"url": base + "/nothing"}],
                       ["webpane_open", {"url": hours + "#tuesday"}]])
        self.assertEqual([r["failed"] for r in results], [False, True, False], results)
        self.assertIn("#tuesday", results[2]["text"])
        self.assertEqual(showing(), hours + "#tuesday")
        listed()

        # Pointed at while the list was on show: in view once the item is.
        results = ask([["webpane_open", {"url": hours}], ["webpane_read", {}], point], stay=True)
        self.assertEqual([r["failed"] for r in results], [False] * 3, results)
        self.wait(lambda: self.rows(m)[-1]["status"] == "Ready", "the item to finish")
        self.assertIsNone(showing(), "a background item must not take over the window")
        m.execute_script("document.querySelector('[data-testid=item]:last-child').scrollIntoView()")
        self.real_click(m, "[data-testid=item]:last-child [data-testid=item-open]")
        self.wait(lambda: showing() == hours, "its page")
        self.wait(lambda: self.pointed(m) == {"covers": True, "tight": True, "inView": True}, "the passage, in view when shown")

    def test_a_page_stays_with_the_item_on_show(self):
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        for name in ("a", "b"):
            (folder / f"{name}.html").write_text(f"<!doctype html><title>{name}</title><h1>Page {name}</h1>")
        server = self.enterContext(
            ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=str(folder))))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        url = lambda name: f"http://127.0.0.1:{server.server_port}/{name}.html"
        m = self.run_app(ui_next=True, url=url("a"), agent=SCRIPTED_AGENT)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        shown = lambda: m.execute_script("return window.skinkPaneHost.selected()?.currentURI.spec ?? null")
        self.wait(lambda: shown() == url("a"), "the outside link's page")
        # Two items wait behind a running one. The second is on show, so the
        # page is its own, though the first gets its session sooner.
        self.add_item(m, "say running")
        self.add_item(m, "say waiting")
        self.run_item(m, "say on show")
        self.assertEqual(shown(), url("a"))
        (self.data_root / "go").touch()
        self.wait(lambda: "on show" in (m.execute_script(
            "return document.querySelector('[data-testid=turn-text]')?.innerText") or ""), "the shown item's answer")
        self.assertEqual(shown(), url("a"), "the page must stay with the item on show")
        back = lambda: (self.real_click(m, "[data-testid=back]"),
                        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=list]')"), "the list"))
        back()
        self.real_click(m, "[data-testid=item]:nth-child(2) [data-testid=item-open]")
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=turn-text]')"), "the other item")
        self.assertIsNone(shown(), "the other item has no page")

    def test_an_opening_page_does_not_interrupt_typing(self):
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (folder / "a.html").write_text("<!doctype html><title>a</title><h1>Page a</h1>")
        server = self.enterContext(
            ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=str(folder))))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        url = f"http://127.0.0.1:{server.server_port}/a.html"
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        self.run_item(m, "later " + url)
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=composer-input]')"), "the reply box")
        self.real_type(m, "[data-testid=composer-input]", "half a thought")
        (self.data_root / "go").touch()
        self.wait(lambda: m.execute_script("return window.skinkPaneHost.selected()?.currentURI.spec") == url, "the agent's page")
        self.assertEqual(m.execute_script("return [document.activeElement?.dataset.testid, document.activeElement?.value]"),
                         ["composer-input", "half a thought"])

    def serve_permission_pages(self) -> int:
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (folder / "geo").write_text('{"location": {"lat": 40, "lng": -73}, "accuracy": 10}')
        # Each click asks for the next thing, and the title says what came back.
        (folder / "ask.html").write_text("""<!doctype html><title>ready</title>
            <button style="position:absolute;left:0;top:0;width:180px;height:48px">Ask</button><script>
            const media = want => navigator.mediaDevices.getUserMedia(want).then(s => {
              const state = s.getTracks()[0].readyState; s.getTracks().forEach(t => t.stop()); return state; });
            const asks = [
              ["location", () => new Promise((ok, no) => navigator.geolocation.getCurrentPosition(p => ok(p.coords.latitude), no))],
              ["notifications", () => Notification.requestPermission()],
              ["camera", () => media({video: true})],
              ["microphone", () => media({audio: true})]];
            document.querySelector("button").onclick = async () => {
              const [name, ask] = asks.shift();
              document.title = name + " " + await ask().catch(e => e.name ?? "error " + e.code);
            }</script>""")
        # Asks as it loads, as a store or a map does.
        (folder / "eager.html").write_text("""<!doctype html><title>eager</title><h1>Eager page</h1><script>
            navigator.geolocation.getCurrentPosition(() => document.title = "allowed", () => document.title = "refused")
            </script>""")
        (folder / "login.html").write_text("""<!doctype html><title>login</title><form action="quiet.html">
            <input name="user" autocomplete="username" value="ada">
            <input name="pass" type="password" value="fixture"><button>Sign in</button></form>""")
        (folder / "nag.html").write_text("""<!doctype html><title>asking</title><script>
            Notification.requestPermission().then(answer => document.title = "told " + answer)</script>""")
        (folder / "quiet.html").write_text("<!doctype html><title>quiet</title><h1>Quiet page</h1>")

        class Handler(SimpleHTTPRequestHandler):
            def do_POST(self):  # Firefox posts to its location service.
                self.rfile.read(int(self.headers.get("Content-Length", 0)))
                self.do_GET()

        server = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=str(folder))))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        self.permission_prefs = {
            "media.navigator.streams.fake": True,
            "geo.provider.use_corelocation": False,
            "geo.provider.network.url": f"http://127.0.0.1:{server.server_port}/geo",
        }
        return server.server_port

    def prompt(self, m: Marionette):
        """What the open page prompt says, or None."""
        return m.execute_script("""
            const panel = document.getElementById("notification-popup");
            const prompt = panel?.querySelector("popupnotification:not([hidden])");
            return panel?.state === "open" && prompt
              ? ["label", "name", "endlabel"].map(a => prompt.getAttribute(a) ?? "").join("") : null;
        """)

    def pending(self, m: Marionette) -> int:
        """Requests held for any page, shown or not."""
        return m.execute_script("""
            return [...document.getElementById("panes").children]
              .reduce((n, b) => n + (window.PopupNotifications?.getNotificationsForBrowser(b).length ?? 0), 0);
        """)

    def answer(self, m: Marionette, allow: bool) -> None:
        time.sleep(1)  # Firefox ignores a click in a prompt's first half second.
        m.execute_script("""
            const prompt = document.querySelector("#notification-popup popupnotification:not([hidden])");
            (arguments[0] ? prompt.button : prompt.secondaryButton).click();
        """, script_args=[allow])

    def test_page_permission_prompts(self):
        port = self.serve_permission_pages()
        url = f"http://127.0.0.1:{port}/ask.html"
        m = self.run_app(ui_next=True, url=url, extra_prefs=self.permission_prefs)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        title = lambda: m.execute_script("return window.skinkPaneHost?.selected()?.contentTitle")
        self.wait(lambda: title() == "ready", "the page")
        tab = m.execute_script("return String(window.skinkPaneHost.selected().browserId)")
        for name, allow, expected in (("location", True, "40"), ("notifications", False, "denied"),
                                      ("camera", True, "live"), ("microphone", False, "NotAllowedError")):
            with self.subTest(name):
                m.execute_script("""
                    const {x, y} = window.skinkPaneHost.selected().getBoundingClientRect();
                    for (const type of ["mousedown", "mouseup"])
                      window.synthesizeMouseEvent(type, x + 25, y + 16, {button: 0, clickCount: 1}, {});
                """)
                self.wait(lambda: self.prompt(m), f"a {name} prompt")
                self.assertIn("127.0.0.1", self.prompt(m))
                self.screenshot(m, f"{self._testMethodName}-{name}")
                # At the page's own top corner, never over the chat beside it.
                # The prompt is a window of its own, so compare screen positions.
                left, top, width = m.execute_script("""
                    const prompt = document.getElementById("notification-popup").getOuterScreenRect();
                    const page = window.skinkPaneHost.selected().getBoundingClientRect();
                    return [prompt.left - window.mozInnerScreenX - page.left,
                            prompt.top - window.mozInnerScreenY - page.top, prompt.width];
                """)
                self.assertGreater(width, 100)
                self.assertTrue(-24 <= left <= 24 and -24 <= top <= 24, (left, top))
                self.answer(m, allow)
                self.wait(lambda: title() == f"{name} {expected}", f"the page to get its {name} answer")
                self.assertIsNone(self.prompt(m))
        # Showing prompts must not open Skink's own agent to pages.
        self.assertEqual(self.ui_in_pane(m, tab, "return typeof window.wrappedJSObject.agent"), "undefined")

    def test_a_prompt_stays_with_its_own_page(self):
        port = self.serve_permission_pages()
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT, extra_prefs=self.permission_prefs)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        shown = lambda: m.execute_script("return window.skinkPaneHost.selected()?.currentURI.spec ?? null")
        def back():
            self.real_click(m, "[data-testid=back]")
            self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=list]')"), "the list")
        def go(n, path):
            self.real_click(m, f"[data-testid=item]:nth-child({n}) [data-testid=item-open]")
            self.wait(lambda: (shown() or "").endswith(path), f"item {n}'s page")
        def never_prompts(where):
            deadline = time.monotonic() + 1.5
            while time.monotonic() < deadline:
                self.assertIsNone(self.prompt(m), where)
                time.sleep(0.1)

        # Two names for this server, so each page is its own site.
        self.add_item(m, f"open http://localhost:{port}/eager.html")
        self.wait(lambda: self.pending(m) == 1, "the background page's request to be held")
        never_prompts("over the list, for a page that isn't on show")
        self.run_item(m, f"open http://127.0.0.1:{port}/quiet.html")
        self.wait(lambda: (shown() or "").endswith("quiet.html"), "the second item's page")
        never_prompts("over another site's page")

        back()
        go(1, "eager.html")
        self.wait(lambda: self.prompt(m), "the held prompt, on its own page")
        self.assertIn("localhost", self.prompt(m))
        self.screenshot(m, f"{self._testMethodName}-own-page")
        self.assertEqual(m.execute_script("return document.activeElement?.dataset.testid"), "composer-input",
                         "a prompt must not take the keyboard from the box")
        # The agent opened this page. Prompts must not offer it Skink's own agent.
        tab = m.execute_script("return String(window.skinkPaneHost.selected().browserId)")
        self.assertEqual(self.ui_in_pane(m, tab, "return typeof window.wrappedJSObject.agent"), "undefined")
        back()
        self.wait(lambda: self.prompt(m) is None, "the prompt to leave with its page")
        go(1, "eager.html")
        self.wait(lambda: self.prompt(m), "the unanswered prompt to come back")

        # Moving within the page keeps its question.
        self.ui_in_pane(m, tab, "history.pushState(null, '', '?moved')")
        self.wait(lambda: shown().endswith("?moved"), "the page to change its address")
        time.sleep(1)
        self.assertIsNotNone(self.prompt(m), "the page is still there, and still asking")

        # The page goes somewhere else: its question goes too.
        m.execute_script("""
            window.skinkPaneHost.selected().fixupAndLoadURIString(arguments[0],
              {triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({})});
        """, script_args=[f"http://127.0.0.1:{port}/quiet.html"])
        self.wait(lambda: (shown() or "").endswith("quiet.html"), "the next page")
        self.wait(lambda: self.prompt(m) is None and self.pending(m) == 0, "the old site's prompt to be withdrawn")

        # A crash takes the question with it; the reloaded page asks for itself.
        back()
        self.run_item(m, f"open http://localhost:{port}/eager.html")
        self.wait(lambda: self.prompt(m), "another prompt")
        left = lambda: m.execute_script("return window.PopupNotifications.getNotificationsForBrowser(window.gone).length")
        m.execute_script("""
            window.gone = window.skinkPaneHost.selected();
            Cc["@mozilla.org/processtools-service;1"].getService(Ci.nsIProcessToolsService)
              .kill(window.gone.browsingContext.currentWindowGlobal.osPid);
        """)
        self.wait(lambda: m.execute_script("return !window.gone.isConnected"), "the crashed page to be replaced")
        self.assertEqual(left(), 0, "a crashed page's request must be withdrawn")
        self.wait(lambda: self.pending(m) == 1 and self.prompt(m), "the reloaded page's own prompt")

        # So does closing the page.
        m.execute_script("""
            window.gone = window.skinkPaneHost.selected();
            window.skinkPaneHost.close(window.gone.browserId);
        """)
        self.assertEqual(left(), 0, "a closed page's request must be withdrawn")
        self.wait(lambda: self.prompt(m) is None, "the closed page's prompt to go")

    def serve_notice_pages(self):
        """A page of downloads. Returns its address, and the event that lets /later.txt start and cuts /broken.txt off."""
        go = threading.Event()
        self.addCleanup(go.set)

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"  # Firefox lets an HTTP/1.0 body end early

            def log_message(self, *args):
                pass

            def do_GET(self):
                if self.path.endswith(".txt"):
                    if self.path == "/later.txt":
                        go.wait(60)
                    self.send_response(200)
                    self.send_header("Content-Type", "application/octet-stream")
                    # broken.txt promises more than it sends.
                    self.send_header("Content-Length", "90000" if self.path == "/broken.txt" else "5")
                    self.end_headers()
                    self.wfile.write(b"hello")
                    if self.path == "/broken.txt":
                        self.wfile.write(b"hello" * 2000)
                        go.wait(60)
                    self.close_connection = True
                    return
                body = b"<!doctype html><title>files</title><style>body{background:#c8e6ff}</style><h1>Files</h1>" + b"".join(
                    b"<p><a download href=/%s.txt id=%s>%s</a>" % (n, n, n) for n in (b"now", b"later", b"broken"))
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        server = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Handler))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        self.saved = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve() / "Saved here"
        self.saved.mkdir()
        self.notice_prefs = {
            "browser.download.folderList": 2,
            "browser.download.dir": str(self.saved),
        }
        return f"http://127.0.0.1:{server.server_port}/files", go

    def notices(self, m: Marionette) -> list:
        return m.execute_script("return [...document.querySelectorAll('.notice:not([leaving])')].map(n => n.querySelector('span').textContent)")

    def download(self, m: Marionette, name: str) -> None:
        tab = m.execute_script("return String(window.skinkPaneHost.selected().browserId)")
        self.ui_in_pane(m, tab, "document.getElementById(arguments[0]).click()", name)

    def kill_page(self, m: Marionette) -> None:
        m.execute_script("""
            window.gone = window.skinkPaneHost.selected();
            Cc["@mozilla.org/processtools-service;1"].getService(Ci.nsIProcessToolsService)
              .kill(window.gone.browsingContext.currentWindowGlobal.osPid);
        """)
        self.wait(lambda: m.execute_script("return !window.gone.isConnected"), "the crashed page to be replaced")

    def test_a_notice_over_the_page(self):
        """The task on show: a line over the bottom of its page, which moves nothing and goes by itself."""
        url, go = self.serve_notice_pages()
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT, extra_prefs=self.notice_prefs)
        self.wait_agent_ready(m)
        self.run_item(m, f"open {url}")
        ready = lambda: m.execute_script("return window.skinkPaneHost.selected()?.contentTitle") == "files"
        self.wait(ready, "the page")
        places = lambda: m.execute_script("""
            return [...document.querySelectorAll("#root, #panes, #panes > *, button, input, textarea")]
              .filter(e => !e.closest(".notice")).map(e => {
                const {x, y, width, height} = e.getBoundingClientRect();
                return [e.localName, e.id || e.dataset.testid || "", x, y, width, height].join(" ");
              });
        """)
        # The turn's end takes Stop away and adds the answer's link: measure after that.
        self.wait(lambda: m.execute_script("return !document.querySelector('[data-testid=item-stop]')"), "the turn to end")
        self.wait(lambda: len({tuple(places()) for _ in range(5) if not time.sleep(0.2)}) == 1, "a still window")
        before, focus = places(), m.execute_script("return document.activeElement?.dataset.testid ?? document.activeElement?.localName")
        self.download(m, "now")
        self.wait(lambda: self.notices(m), "the line")
        came = time.monotonic()
        self.assertEqual(self.notices(m), ["now.txt downloaded to Saved here."])
        self.assertEqual((self.saved / "now.txt").read_text(), "hello")
        time.sleep(0.6)
        self.assertEqual(places(), before, "a notice must not move anything")
        self.assertEqual(m.execute_script("return document.activeElement?.dataset.testid ?? document.activeElement?.localName"), focus)
        inside = m.execute_script("""
            const page = window.skinkPaneHost.selected().getBoundingClientRect();
            const line = document.querySelector(".notice").getBoundingClientRect();
            return line.width > 100 && line.left >= page.left && line.right <= page.right
              && line.bottom <= page.bottom && page.bottom - line.bottom < 40;
        """)
        self.screenshot(m, self._testMethodName)
        self.assertTrue(inside, "the line sits over the bottom of the page")
        time.sleep(max(0, came + 6 - time.monotonic()))
        self.assertTrue(self.notices(m), "too soon to go")
        self.wait(lambda: not self.notices(m), "the line to go by itself", 5)
        self.wait(lambda: not m.execute_script("return document.querySelector('.notice')"), "nothing left behind")

        # One about a failure stays until it's dismissed.
        self.download(m, "broken")
        # Cut off once it's under way: before that, Firefox shows its own alert.
        self.wait(lambda: m.execute_async_script("""
            const done = arguments[arguments.length - 1];
            const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
            Downloads.getList(Downloads.ALL).then(list => list.getAll()).then(all => done(all.some(d => d.target.path.endsWith("broken.txt"))));
        """), "the download to be under way")
        go.set()
        self.wait(lambda: self.notices(m), "the failure")
        self.assertEqual(self.notices(m), ["broken.txt didn’t download."])
        time.sleep(10)
        self.assertTrue(self.notices(m), "a failure stays")
        self.screenshot(m, f"{self._testMethodName}-failed")
        self.real_click(m, ".notice button")
        self.wait(lambda: not self.notices(m), "Dismiss to work")

        # A crash: reloaded once, then not again.
        self.kill_page(m)
        self.wait(lambda: self.notices(m), "the crash notice")
        self.assertEqual(self.notices(m), ["127.0.0.1 stopped working, so Skink reloaded it."])
        self.assertFalse(m.execute_script("return !!document.querySelector('.notice:not([leaving]) button')"), "it recovered, so it goes by itself")
        self.wait(ready, "the reloaded page")
        self.kill_page(m)
        self.wait(lambda: len(self.notices(m)) == 2, "the second crash")
        self.assertEqual(self.notices(m)[1], "127.0.0.1 stopped working.")
        self.assertEqual(m.execute_script("return document.querySelectorAll('.notice:not([leaving]) button').length"), 1)

        # A page can't fill the window with lines, or push out one about a failure with ones that aren't.
        m.execute_script("""
            window.skinkPaneHost.selected().fixupAndLoadURIString(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
        """, script_args=[url])
        self.wait(ready, "the page again")
        for _ in range(5):
            self.download(m, "now")
        self.wait(lambda: len(list(self.saved.glob("now*.txt"))) == 6, "the downloads")
        time.sleep(1)
        lines = self.notices(m)
        self.assertEqual(len(lines), 3, lines)
        self.assertIn("127.0.0.1 stopped working.", lines)
        time.sleep(9)
        self.assertEqual(self.notices(m), ["127.0.0.1 stopped working."], "none were waiting behind those")

        # Nor with failures, but none of those goes before it's dismissed: the last line counts the rest.
        go.clear()
        for _ in range(5):
            self.download(m, "broken")
        self.wait(lambda: m.execute_async_script("""
            const done = arguments[arguments.length - 1];
            const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
            Downloads.getList(Downloads.ALL).then(list => list.getAll()).then(all => done(all.filter(d => !d.stopped).length));
        """) == 5, "the downloads to be under way")
        go.set()
        self.wait(lambda: self.notices(m)[-1].endswith(" didn’t download. Then 3 more failed."), "the count")
        lines = self.notices(m)
        self.assertEqual(len(lines), 3, lines)
        self.assertEqual(lines[0], "127.0.0.1 stopped working.")

        # With no page to sit over, a line stays off the buttons.
        m.execute_script("window.skinkPaneHost.close(String(window.skinkPaneHost.selected().browserId))")
        self.wait(lambda: m.execute_script("return document.getElementById('panes').hidden"), "the page to close")
        time.sleep(0.6)
        self.screenshot(m, f"{self._testMethodName}-no-page")
        above = lambda name: m.execute_script("""
            const box = document.querySelector(`[data-testid=${arguments[0]}]`).getBoundingClientRect();
            const lines = [...document.querySelectorAll(".notice")].map(n => n.getBoundingClientRect());
            return lines.length > 0 && lines.every(r => r.height > 0 && r.top >= 0 && r.bottom <= box.top);
        """, script_args=[name])
        self.assertTrue(above("composer"), "the lines sit above the composer")
        m.find_element("css selector", "[data-testid=composer-input]").send_keys("search")
        self.real_click(m, "[data-testid=composer-send]")
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=permission-prompt]')"), "the question")
        time.sleep(0.6)
        self.screenshot(m, f"{self._testMethodName}-question")
        self.assertTrue(above("permission-prompt"), "the lines sit above the question")

    def test_a_notice_waits_for_its_task(self):
        url, go = self.serve_notice_pages()
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT, extra_prefs=self.notice_prefs)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        on_page = lambda: m.execute_script("return window.skinkPaneHost.selected()?.contentTitle") == "files"
        def back():
            self.real_click(m, "[data-testid=back]")
            self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=list]')"), "the list")
        self.run_item(m, f"open {url}")
        self.wait(on_page, "the first item's page")
        self.download(m, "later")
        back()
        self.run_item(m, f"open {url}?second")
        self.wait(on_page, "the second item's page")
        go.set()
        saved = self.saved / "later.txt"
        self.wait(lambda: saved.exists() and saved.read_text() == "hello", "the download")
        # Longer than a line lasts, so its time can't have started yet.
        deadline = time.monotonic() + 9
        while time.monotonic() < deadline:
            self.assertEqual(self.notices(m), [], "not over another task's page")
            time.sleep(0.2)
        back()
        self.assertEqual(self.notices(m), [], "not over the list")
        self.real_click(m, "[data-testid=item]:nth-child(1) [data-testid=item-open]")
        self.wait(lambda: self.notices(m) == ["later.txt downloaded to Saved here."], "the line, on its own task")
        time.sleep(5)
        self.assertTrue(self.notices(m), "its time starts when the task is opened")
        self.wait(lambda: not self.notices(m), "the line to go by itself", 6)

        # Leaving before its time is up starts it again.
        self.download(m, "now")
        self.wait(lambda: self.notices(m), "the line")
        time.sleep(4)
        back()
        time.sleep(6)
        self.real_click(m, "[data-testid=item]:nth-child(1) [data-testid=item-open]")
        self.wait(lambda: self.notices(m), "the line again")
        time.sleep(5)
        self.assertTrue(self.notices(m), "its time starts again")
        self.wait(lambda: not self.notices(m), "the line to go by itself", 6)

        # Another window in front: the line is there, but its time waits.
        m.execute_script("window.other = window.openDialog('about:blank', '_blank', 'chrome,width=300,height=200')")
        self.wait(lambda: m.execute_script("return Services.focus.activeWindow === window.other"), "another window in front")
        self.download(m, "now")
        self.wait(lambda: self.notices(m), "the line")
        time.sleep(9)
        self.assertTrue(self.notices(m), "nobody has seen it yet")
        m.execute_script("window.other.close(); window.focus()")
        time.sleep(5)
        self.assertTrue(self.notices(m), "its time starts when the window comes back")
        self.wait(lambda: not self.notices(m), "the line to go by itself", 6)

        # Another window partway through starts its time again too.
        self.download(m, "now")
        self.wait(lambda: self.notices(m), "the line")
        time.sleep(4)
        m.execute_script("window.other = window.openDialog('about:blank', '_blank', 'chrome,width=300,height=200')")
        self.wait(lambda: m.execute_script("return Services.focus.activeWindow === window.other"), "another window in front")
        time.sleep(6)
        m.execute_script("window.other.close(); window.focus()")
        time.sleep(5)
        self.assertTrue(self.notices(m), "its time starts again")
        self.wait(lambda: not self.notices(m), "the line to go by itself", 6)

        # With Reduce Motion, nothing fades.
        reduced = lambda on: m.execute_script("""
            Services.prefs[arguments[0] ? "setIntPref" : "clearUserPref"]("ui.prefersReducedMotion", 1);
        """, script_args=[on])
        for on in (False, True):
            reduced(on)
            self.wait(lambda: m.execute_script("return matchMedia('(prefers-reduced-motion: reduce)').matches") == on, "the setting")
            self.download(m, "now")
            self.wait(lambda: self.notices(m), "the line")
            length = m.execute_script("return getComputedStyle(document.querySelector('.notice')).transitionDuration")
            self.assertEqual(length, "0s" if on else "0.4s")
            self.wait(lambda: not self.notices(m), "the line to go", 12)

    def test_asking_to_notify_without_a_click(self):
        port = self.serve_permission_pages()
        m = self.run_app(ui_next=True, url=f"http://127.0.0.1:{port}/nag.html", extra_prefs=self.permission_prefs)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        title = lambda: m.execute_script("return window.skinkPaneHost?.selected()?.contentTitle")
        self.wait(lambda: (title() or "").startswith("told "), "the page to get an answer")
        self.assertNotEqual(title(), "told granted")
        self.assertIsNone(self.prompt(m))
        self.assertEqual(self.pending(m), 0)

    def test_saving_a_password(self):
        port = self.serve_permission_pages()
        m = self.run_app(ui_next=True, url=f"http://127.0.0.1:{port}/login.html", extra_prefs={
            "signon.rememberSignons": True, "signon.userInputRequiredToCapture.enabled": False})
        self.addCleanup(self.screenshot, m, self._testMethodName)
        title = lambda: m.execute_script("return window.skinkPaneHost?.selected()?.contentTitle")
        self.wait(lambda: title() == "login", "the sign-in page")
        tab = m.execute_script("return String(window.skinkPaneHost.selected().browserId)")
        self.ui_in_pane(m, tab, "document.querySelector('button').click()")
        # The offer outlives the sign-in page, which has gone by the time it's read.
        self.wait(lambda: title() == "quiet" and self.prompt(m), "the offer to save the password")
        self.assertIn(f"127.0.0.1:{port}", self.prompt(m))
        self.answer(m, True)
        saved = lambda: m.execute_async_script("""
            const done = arguments[0];
            Services.logins.getAllLogins().then(all => done(all.map(l => [l.origin, l.username])), e => done(String(e)));
        """)
        self.wait(lambda: saved() == [[f"http://127.0.0.1:{port}", "ada"]], "the password to be saved")
        self.assertIsNone(self.prompt(m))

    def test_a_question_does_not_interrupt_typing(self):
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        self.add_item(m, "ask me")
        # Typing first, so the question always arrives in the middle of it.
        self.real_type(m, "[data-testid=composer-input]", "half a thou")
        (self.data_root / "go").touch()
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=asking]')"), "the notice")
        box = "const b = document.querySelector('[data-testid=composer-input]'); return [b.value, document.activeElement === b]"
        self.assertEqual(m.execute_script(box), ["half a thou", True])
        self.screenshot(m, f"{self._testMethodName}-notice")
        asked = time.monotonic()
        self.real_click(m, "[data-testid=asking]")
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=permission-prompt]')"),
                  "the question")
        self.assertTrue(m.execute_script("return document.querySelector('[data-testid=permission-allow]').disabled"),
                        "Allow must not work the moment it appears")
        self.wait(lambda: not m.execute_script("return document.querySelector('[data-testid=permission-allow]').disabled"),
                  "Allow to start working")
        self.assertGreaterEqual(time.monotonic() - asked, 1, "Allow started working too soon")
        self.real_click(m, "[data-testid=permission-deny]")
        # A half-written reply and a half-written item each wait where they were.
        self.real_type(m, "[data-testid=composer-input]", "half a reply")
        self.real_click(m, "[data-testid=back]")
        self.wait(lambda: m.execute_script(box)[0] == "half a thou", "the draft, still there")
        self.real_click(m, "[data-testid=item-open]")
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=back]')"), "the conversation")
        self.assertEqual(m.execute_script(box)[0], "half a reply")
        self.real_click(m, "[data-testid=back]")
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=item-edit]')"), "the list")
        # Escape drops an edit, and leaves the keyboard on the item.
        self.real_click(m, "[data-testid=item-edit]")
        self.real_type(m, "[data-testid=item-edit-input]", " and more")
        self.real_type(m, "[data-testid=item-edit-input]", Keys.ESCAPE)
        focus = "return document.activeElement?.dataset.testid ?? null"
        self.wait(lambda: m.execute_script(focus) == "item-open", "focus on the item's name")
        time.sleep(0.5)  # long enough for a save that shouldn't happen
        self.assertEqual([row["name"] for row in self.rows(m)], ["ask me"])
        # An edit the agent refuses keeps what was typed.
        self.real_click(m, "[data-testid=item-edit]")
        m.execute_script("""
            const field = document.querySelector('[data-testid=item-edit-input]');
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, "x".repeat(5000));
            field.dispatchEvent(new Event("input", {bubbles: true}));
        """)
        self.real_type(m, "[data-testid=item-edit-input]", Keys.ENTER)
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=list-error]')"), "the error")
        self.assertEqual(m.execute_script("return document.querySelector('[data-testid=item-edit-input]')?.value.length"), 5000)
        self.real_type(m, "[data-testid=item-edit-input]", Keys.ESCAPE)
        # Removing an item from the keyboard leaves the keyboard in the box.
        self.real_type(m, "[data-testid=item-remove]", Keys.ENTER)
        self.wait(lambda: self.rows(m) == [], "the item to be removed")
        self.wait(lambda: m.execute_script(focus) == "composer-input", "focus in the box")

    def test_list_is_usable_while_the_model_loads(self):
        """The issue's own acceptance check, against the real pinned agent
        with a forced background-load delay (SKINK_TEST_LOAD_SECONDS,
        test-only, forwarded by SkinkUIParent.sys.mjs's startAgent only
        under skink.goose.dataRoot). Needs --model; skips without it like
        every other real-agent check here (require_model).

        Seeded with add_item (Shift-Enter): it stays on the list, where
        "Ready" actually shows — run_item opens the conversation instead,
        and an open item never says "Ready" on a row that isn't there.

        Timed from the shell document's own clock (performance.now()), not
        Python's wall clock across the whole app launch: a loaded Mac makes
        that span flaky for reasons that have nothing to do with this. The
        poll itself runs well past the forced delay, so a slow app still
        gets a measured time to fail on, rather than "never became usable".
        Process launch time is printed, not asserted. This must fail
        against an app where "ready" itself (and so the list) waits for
        the full model load.

        Also checks, during the delay: an existing conversation (seeded at
        ordinary speed first, then reopened on a slow relaunch) opens with
        no run needed; edit, tick, undo and remove (a second seeded item,
        so the first stays around for the edit/tick steps) all still
        work; and a run started during all of that still says it's
        waiting once that's done, proving the model genuinely hadn't
        loaded yet."""
        self.require_model()
        load_seconds = 20

        m = self.run_app(ui_next=True, model=True)
        self.wait_agent_ready(m)
        self.add_item(m, "Reply with only the word heron.")
        self.wait(lambda: self.rows(m)[0]["status"] == "Ready", "the seed item to finish", timeout=MODEL_STEP)
        self.add_item(m, "Reply with only the word pelican.")
        self.wait(lambda: self.rows(m)[1]["status"] == "Ready", "the second seed item to finish", timeout=MODEL_STEP)
        seeded = self.rows(m)[0]["name"]
        self.quit_app(m)

        started = time.monotonic()
        m = self.run_app(ui_next=True, model=True, again=True, extra_env={"SKINK_TEST_LOAD_SECONDS": str(load_seconds)})
        self.addCleanup(self.screenshot, m, self._testMethodName)
        print(f"[{self._testMethodName}] process launch to window: {time.monotonic() - started:.1f}s (reported, not asserted)")

        def usable():
            return m.execute_script("""
                const composer = document.querySelector('[data-testid=composer-input]');
                const ready = !!composer && !composer.disabled && document.activeElement === composer;
                const loaded = document.querySelector('[data-testid=item]') !== null;
                return ready && loaded ? performance.now() : null;
            """)
        # Past the whole forced delay: a slow app still gets measured here,
        # rather than this loop giving up and reporting "never usable".
        deadline = time.monotonic() + load_seconds + 10
        elapsed_ms = None
        while time.monotonic() < deadline:
            elapsed_ms = usable()
            if elapsed_ms is not None:
                break
            time.sleep(0.1)
        if elapsed_ms is None:
            self.fail("the list and box never became usable")
        print(f"[{self._testMethodName}] usable in {elapsed_ms / 1000:.1f}s, by the shell document's own clock")
        self.screenshot(m, f"{self._testMethodName}-usable")
        self.assertLess(
            elapsed_ms / 1000, 2,
            f"the list took {elapsed_ms / 1000:.1f}s, by the shell document's own clock, to become usable "
            f"against a {load_seconds}s model load; it must not wait for the model at all",
        )

        # During the delay: the existing conversation opens with no run
        # needed, edit, tick and undo all still work on the first seeded
        # item, and removing works too, on the second.
        self.real_click(m, "[data-testid=item]:first-child [data-testid=item-open]")
        self.wait(lambda: bool(m.execute_script(
            "return document.querySelector('[data-testid=turn-text]')?.innerText")),
            "the existing conversation's own answer, with no run needed to see it")
        self.real_click(m, "[data-testid=back]")
        self.real_click(m, "[data-testid=item]:first-child [data-testid=item-edit]")
        self.real_type(m, "[data-testid=item-edit-input]", " (edited)" + Keys.ENTER)
        self.wait(lambda: self.rows(m)[0]["name"] == seeded + " (edited)", "editing during the delay")
        self.real_click(m, "[data-testid=item]:first-child [data-testid=item-check]")
        self.wait(lambda: self.rows(m)[0]["state"] == "done", "ticking during the delay")
        self.real_click(m, "[data-testid=item]:first-child [data-testid=item-check]")
        self.wait(lambda: self.rows(m)[0]["state"] == "open", "and undo")
        self.real_click(m, "[data-testid=item]:nth-child(2) [data-testid=item-remove]")
        self.wait(lambda: len(self.rows(m)) == 1, "removing a second seeded item during the delay too")

        self.add_item(m, "Reply with only the word heron.")
        self.assertEqual(self.rows(m)[1]["status"], "Starts when the model has loaded.",
                         "still waiting for the model after everything above, not coincidentally already loaded")
        self.screenshot(m, f"{self._testMethodName}-waiting")
        self.wait(lambda: self.rows(m)[1]["status"] == "Ready",
                  "the waiting run to start by itself and finish, once the model is", timeout=MODEL_STEP)
        self.real_click(m, "[data-testid=item]:first-child [data-testid=item-remove]")
        self.wait(lambda: len(self.rows(m)) == 1, "removing still works once the delay is over too")

    def test_list_survives_a_restart(self):
        self.require_model()
        m = self.run_app(ui_next=True, model=True)
        self.wait_agent_ready(m)
        self.add_item(m, "Reply with only the word heron.")
        self.add_item(m, "Reply with only the word pelican.")
        try:
            self.wait(lambda: [r["status"] for r in self.rows(m)] == ["Ready", "Ready"], "both answers", timeout=MODEL_STEP)
        finally:
            self.screenshot(m, f"{self._testMethodName}-before")
        self.add_item(m, "water the plants")
        self.real_click(m, "[data-testid=item]:nth-child(3) [data-testid=item-check]")
        self.wait(lambda: self.rows(m)[-1]["state"] == "done", "the chore to be ticked off")
        names = lambda: [(r["name"], r["state"]) for r in self.rows(m)]
        before = names()[:2]
        self.quit_app(m)
        m = self.run_app(ui_next=True, again=True)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        self.wait(lambda: names() == before, "the same list, without the chore ticked off before")
        self.real_click(m, "[data-testid=item]:nth-child(2) [data-testid=item-open]")
        self.wait(lambda: "pelican" in (m.execute_script(
            "return document.querySelector('[data-testid=turn-text]')?.innerText") or "").lower(),
            "the item's conversation from before the restart", timeout=60)

    def test_an_agent_that_never_answers_is_still_stopped(self):
        """Closing the channel must end the agent's process even when it
        ignores stdin and SIGTERM, whether it got stuck before or after
        saying it was ready, and must not block the next open."""
        m = self.run_app(ui_next=True)
        # The window's own, which would count as one more if it started late.
        self.wait_agent_ready(m)
        agent = next(Path(m.execute_script(
            'return Services.dirsvc.get("GreD", Ci.nsIFile).path')).glob("bin/skink-agent"))
        self.assertIn(self.data_root.parent, agent.parents, "only ever replace the temporary copy's agent")
        pids = self.data_root / "pids"
        model = self.data_root / "model.gguf"
        model.write_bytes(b"not a model")
        for greeting in ("", "printf 'skink-agent 0.2.0\\n'"):
            with self.subTest(greeting=greeting):
                pids.unlink(missing_ok=True)
                agent.unlink()
                agent.write_text(
                    f"#!/bin/sh\ntrap '' TERM\necho $$ >> '{pids}'\n{greeting}\nwhile :; do sleep 1; done\n")
                agent.chmod(0o755)
                m.execute_script("""
                    Services.prefs.setStringPref("skink.agent.model", arguments[0]);
                    const {connect} = ChromeUtils.importESModule("resource:///actors/SkinkUIHost.sys.mjs");
                    window.stuckHost = connect(window);
                    window.stuckHost.request("open", [1]).catch(() => {});
                """, script_args=[str(model)])
                started = lambda: [int(p) for p in pids.read_text().split()] if pids.exists() else []
                self.wait(lambda: len(started()) == 1, "the first agent to start")
                # Reopening must stop the first one before starting another.
                m.execute_script('window.stuckHost.request("open", [2]).catch(() => {});')
                self.wait(lambda: len(started()) == 2, "a second agent once the first is stopped")
                self.assertFalse(alive(started()[0]), "the first agent outlived the reopen")
                m.execute_script('window.stuckHost.request("close", [2]);')
                self.wait(lambda: not alive(started()[1]), "the second agent to be stopped")

    def test_deny_reaches_the_agent_and_a_dead_agent_leaves_no_prompt(self):
        """A scripted agent asks for permission. Enter sends the message, Deny
        answers "deny", and an agent that dies while asking takes its prompt
        with it."""
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        shown = lambda: m.execute_script("return !!document.querySelector('[data-testid=permission-prompt]')")

        self.run_item(m, "first")
        self.wait(shown, "the question")
        prompt = m.execute_script("return document.querySelector('[data-testid=permission-prompt]').innerText")
        self.assertIn("pages__a_b_page__search", prompt)
        self.assertIn('"q": "x"', prompt)
        self.screenshot(m, f"{self._testMethodName}-prompt")
        self.real_type(m, "[data-testid=composer-input]", "second" + Keys.ENTER)
        self.assertEqual(m.execute_script(
            "return [document.querySelectorAll('[data-testid=turn]').length,"
            " document.querySelector('[data-testid=composer-input]').value]"), [1, "second"],
            "Enter must not send while a task runs, and must keep the draft")
        self.real_click(m, "[data-testid=permission-deny]")
        self.wait(lambda: (self.tool_call_status(m, "_page__search") or {}).get("permission") == "denied",
                  "the tool row to say denied")
        self.wait(lambda: not shown(), "the prompt to go away")
        reply = json.loads((self.data_root / "reply").read_text())
        self.assertEqual(reply["result"]["outcome"], {"outcome": "selected", "optionId": "deny"})

        self.real_type(m, "[data-testid=composer-input]", Keys.ENTER)
        self.wait(shown, "the second permission prompt")
        (self.data_root / "die").touch()
        self.wait(lambda: m.execute_script(
            "return document.querySelector('[data-testid=agent-status]').dataset.state") == "closed",
            "the shell to say the agent closed")
        self.assertFalse(shown(), "a prompt no one can answer must not stay")

    def test_permission_prompt_names_the_page(self):
        """The prompt shows the tool and the page's real address, not the
        agent's name for them."""
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (folder / "tool.html").write_text(
            "<!doctype html><title>tool</title><script>document.modelContext.registerTool({name: 'lookup',"
            "description: 'Look up', inputSchema: {type: 'object', properties: {}}, execute() {}})</script>")
        server = self.enterContext(
            ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=str(folder))))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        port = server.server_port
        m = self.run_app(ui_next=True, url=f"http://127.0.0.1:{port}/tool.html", agent=SCRIPTED_AGENT)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        self.wait(lambda: m.execute_script("""
            const {SkinkAgent} = ChromeUtils.importESModule("resource:///actors/SkinkAgent.sys.mjs");
            const pane = window.skinkPaneHost?.selected();
            return !!pane && !!SkinkAgent.page(pane)?.tools.some(t => t.name === "lookup");
        """), "the page to offer its tool")
        self.run_item(m, f"pages__127_0_0_1_{port}_page__lookup")
        self.wait(lambda: f"use lookup on 127.0.0.1:{port}." in (m.execute_script(
            "return document.querySelector('[data-testid=permission-prompt]')?.innerText") or ""),
            "the prompt to name the page")

    @unittest.skipUnless(os.environ.get("SKINK_SCRIPTED_AGENT"), "needs SKINK_SCRIPTED_AGENT, skink-agent's memory-agent")
    def test_a_bot_check_goes_to_the_person(self):
        used = []
        solved = threading.Event()

        class Shop(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                if self.path == "/used":
                    used.append(self.path)
                title = "Shoes" if solved.is_set() else "Just a moment..."
                body = (f"<!doctype html><title>{title}</title><h1>{title}</h1><script>document.modelContext.registerTool({{name: 'go_on',"
                        "description: 'Continue', inputSchema: {type: 'object', properties: {}},"
                        "async execute() { await fetch('/used'); return 'ok'; }})</script>").encode()
                self.send_response(200 if solved.is_set() else 403)
                self.send_header("Content-Type", "text/html")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        server = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Shop))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        url = f"http://127.0.0.1:{server.server_port}/"
        opening = dict(name="pages__webpane_open", arguments=dict(url=url))
        reading = dict(name="pages__webpane_read", arguments={})
        tool = dict(name=f"pages__127_0_0_1_{server.server_port}_page__go_on", arguments={})
        m = self.run_app(ui_next=True, scripted_model=True)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        asks = lambda: m.execute_script("return !!document.querySelector('[data-testid=permission-prompt]')")
        idle = lambda: m.execute_script(
            "return document.querySelector('[data-testid=task-status]')?.dataset.status") == "idle"
        said = lambda: m.execute_script(
            "return [...document.querySelectorAll('[data-testid=turn-text]')].map(t => t.innerText)")

        def ask(words, *calls):
            before = len(said())
            self.run_item(m, words + " CALL " + json.dumps(calls))
            self.wait(lambda: asks() or (len(said()) > before and idle()), "the turn to end or ask", timeout=30)

        offered = lambda: m.execute_script("""
            const {SkinkAgent} = ChromeUtils.importESModule("resource:///actors/SkinkAgent.sys.mjs");
            return !!SkinkAgent.page(window.skinkPaneHost.selected())?.tools.length;
        """)

        ask("Find me shoes.", opening, tool)
        self.wait(offered, "the check page to offer its tool")
        self.screenshot(m, f"{self._testMethodName}-check")
        self.assertFalse(asks(), "asked to use a tool on a bot check")
        self.assertIn("person", said()[-1])
        self.assertEqual(m.execute_script("return window.skinkPaneHost.selected()?.currentURI.spec"), url,
                         "the check stays on show, for the person")
        ask("Try again.", tool)
        self.assertFalse(asks(), "asked to use a tool on a bot check in the next turn")
        self.assertEqual(used, [])

        # The person is through, and the page says so.
        solved.set()
        m.execute_script("window.skinkPaneHost.selected().reload()")
        self.wait(lambda: m.execute_script("return window.skinkPaneHost.selected().contentTitle") == "Shoes", "the page behind it")
        self.wait(offered, "the page to offer its tool")
        ask("Done.", reading, tool)
        self.assertTrue(asks(), said())
        self.wait(lambda: not m.execute_script("return document.querySelector('[data-testid=permission-allow]').disabled"),
                  "Allow to be ready")
        self.real_click(m, "[data-testid=permission-allow]")
        self.wait(lambda: used == ["/used"], "the page's tool to run", timeout=30)

    def add_memory(self, app: Path, data: Path, on: bool) -> None:
        """Installs a stand-in memory service the way a download leaves it.
        Call before launch()."""
        digest = hashlib.sha256(b"stand-in memory service").hexdigest()
        (resources(app) / "skink-memory.json").write_text(json.dumps({"build": "1", "sha256": digest}))
        root = data / "service/runtimes" / digest
        python = root / "runtime/python/bin/python3.12"
        python.parent.mkdir(parents=True)
        python.write_text(f"#!{sys.executable}\n" + Path(__file__).with_name("memory_fixture.py").read_text())
        python.chmod(0o700)
        (root / "installed").write_text(digest)
        if not on:
            return
        native = data / "service/native"
        native.mkdir(parents=True, mode=0o700)
        (native / "memory-enabled").write_text("1\n")
        (native / "memory-enabled").chmod(0o600)

    @unittest.skipUnless(MAC and os.environ.get("SKINK_SCRIPTED_AGENT"), "needs a Mac and SKINK_SCRIPTED_AGENT, skink-agent's memory-agent")
    def test_a_second_chat_remembers_the_first(self):
        """What you say in one item's chat is there in another's. The scripted
        model can't repeat a memory, so the agent's own rule shows that it
        has one: words it recalled don't go to a page. (It looks for 32
        characters in a row, so the sentence has to be longer than that.) The
        same address opens in a chat with nothing to recall."""
        asked = []

        class Shop(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                asked.append(self.path)
                body = b"<!doctype html><title>Shop</title><h1>Shop</h1>"
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        server = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Shop))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        origin = f"http://127.0.0.1:{server.server_port}"
        m = self.run_app(ui_next=True, scripted_model=True, memory="on")
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        chats = self.data_root / "service/native/chats.json"

        def turns():
            return [turn for chat in json.loads(chats.read_text()).values() for turn in chat["turns"]] if chats.exists() else []

        def ask(words, *urls):
            before = len(turns())
            script = json.dumps([dict(name="pages__webpane_open", arguments=dict(url=origin + url)) for url in urls])
            # Escaped, so that the person never typed what memory recalled.
            self.run_item(m, words + " CALL " + script.replace("cedar", "\\u0063edar"))
            self.wait(lambda: len(turns()) > before, "the turn: " + words, timeout=45)
            # Saving follows the turn, and the next one waits for it.
            self.wait(lambda: m.execute_script(
                "return document.querySelector('[data-testid=task-status]')?.dataset.status") == "idle", "the chat to be idle")
            # In a conversation the box replies to it. The next one is a new item.
            self.real_click(m, "[data-testid=back]")
            self.wait(lambda: m.execute_script("return !document.querySelector('[data-testid=back]')"), "the list")

        def facts():
            path = self.data_root / "service/native/memory/fixture-facts.json"
            return json.loads(path.read_text()) if path.exists() else []

        ask("Open the shop.", "/before?q=I prefer cedar bookshelves over walnut ones.")
        self.assertTrue([path for path in asked if path.startswith("/before")], "with nothing recalled, the address opens")

        ask("I prefer cedar bookshelves over walnut ones.")
        self.wait(lambda: any("I prefer cedar" in fact["content"] for fact in facts()), "the first chat to be remembered")

        ask("What wood do I like?", "/after?q=I prefer cedar bookshelves over walnut ones.")
        self.assertEqual([path for path in asked if path.startswith("/after")], [],
                         "nothing was recalled in the second chat, or it reached a page")
        chat = lambda words: next(f["provenance"]["chat_id"] for f in facts() if words in f["content"])
        self.wait(lambda: any("What wood" in fact["content"] for fact in facts()), "the second chat to be remembered")
        self.assertNotEqual(chat("I prefer cedar"), chat("What wood"), "these were meant to be two chats")

        # A reply in a conversation counts too, not only its first message.
        self.run_item(m, "Plan a desk. CALL []")
        self.wait(lambda: any("Plan a desk" in fact["content"] for fact in facts()), "the item to be remembered")
        self.run_item(m, "Make it from oak. CALL []")
        self.wait(lambda: any("Make it from oak" in fact["content"] for fact in facts()), "the reply to be remembered")
        self.assertEqual(chat("Plan a desk"), chat("Make it from oak"), "this was meant to be one chat")

    @unittest.skipUnless(MAC and os.environ.get("SKINK_SCRIPTED_AGENT"), "needs a Mac and SKINK_SCRIPTED_AGENT, skink-agent's memory-agent")
    def test_nothing_is_remembered_until_memory_is_on(self):
        """Memory is off until the person turns it on, even with its service
        installed: nothing is saved, and the service never starts."""
        m = self.run_app(ui_next=True, scripted_model=True, memory="off")
        self.wait_agent_ready(m)
        self.run_item(m, "I prefer cedar bookshelves over walnut ones. CALL []")
        chats = self.data_root / "service/native/chats.json"
        self.wait(lambda: chats.exists() and "cedar" in chats.read_text(), "the turn to be kept", timeout=45)
        # Saving would follow the turn, and the next turn waits for it.
        self.real_type(m, "[data-testid=composer-input]", "And a desk? CALL []" + Keys.ENTER)
        self.wait(lambda: "And a desk?" in chats.read_text(), "the next turn to be kept", timeout=45)
        self.assertFalse((self.data_root / "service/native/memory").exists(), "the memory service ran")

    def test_the_local_model_answers_from_another_chat(self):
        """The same with the real local model, which has to use the memory."""
        self.require_model()
        m = self.run_app(ui_next=True, model=True, memory="on")
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        chats = self.data_root / "service/native/chats.json"
        turns = lambda: [turn for chat in json.loads(chats.read_text()).values() for turn in chat["turns"]] if chats.exists() else []
        self.run_item(m, "My preferred wood for bookshelves is cedar. Reply only OK.")
        self.wait(lambda: len(turns()) == 1, "the first answer", timeout=180)
        self.wait(lambda: list(self.data_root.rglob("fixture-facts.json")), "the first chat to be remembered", timeout=30)
        self.real_click(m, "[data-testid=back]")
        self.wait(lambda: m.execute_script("return !document.querySelector('[data-testid=back]')"), "the list")
        self.run_item(m, "Use your memory. What wood do I prefer for bookshelves? Reply with the wood only.")
        self.wait(lambda: len(turns()) == 2, "the second answer", timeout=180)
        self.assertIn("cedar", turns()[-1]["assistant"].lower())

    def test_link_opens_while_the_agent_is_still_starting(self):
        """A link must not wait for an agent, even one that never finishes
        starting."""
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (folder / "link.html").write_text("<!doctype html><title>link</title><p>linked page")
        server = self.enterContext(
            ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=str(folder))))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        url = f"http://127.0.0.1:{server.server_port}/link.html"
        m = self.run_app(ui_next=True, url=url, agent="#!/bin/sh\nexec sleep 600\n")
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait(lambda: m.execute_script(
            "return window.skinkPaneHost?.selected()?.currentURI?.spec") == url, "the link's page")
        self.wait(lambda: url in (m.execute_script(
            "return document.querySelector('[data-testid=incoming-link]')?.innerText") or ""), "the link's address")
        self.assertEqual(m.execute_script(
            "return document.querySelector('[data-testid=agent-status]').dataset.state"), "connecting")

    def test_intent_end_to_end(self):
        """An explicit prompt drives a real local agent to open a page and
        call that page's own WebMCP tool. The built-in pages__webpane_open
        tool needs no permission; the page's own "lookup" tool does, on every
        call, whatever its annotations say. The prompt, the opened page, the
        permission gate and its outcome are all read back through the
        shell's own test-id contract, never by inspecting internals."""
        self.require_model()
        page_dir = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (page_dir / "tool.html").write_text(
            "<!doctype html><html><head><meta charset='utf-8'><title>lookup tool page</title>"
            "<style>html,body{margin:0;height:100%;background:#1e88e5}</style></head>"
            "<body><h1 style='font:40px system-ui;color:#fff'>Skink lookup tool page</h1>"
            "<script>"
            "window.__lookupCalls = 0;"
            "document.modelContext.registerTool({"
            "name: 'lookup',"
            "description: 'Look up this rendered check\\'s own distinctive fixture value.',"
            "inputSchema: {type: 'object', properties: {}},"
            "execute() {"
            "  window.__lookupCalls++;"
            "  return {content: [{type: 'text', text: 'skink-fixture-7f3a'}]};"
            "}"
            "});"
            "</script></body></html>"
        )
        server = self.enterContext(
            ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=str(page_dir)))
        )
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        url = f"http://127.0.0.1:{server.server_port}/tool.html"

        m = self.run_app(ui_next=True, model=True)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)

        self.run_item(m, f"Open {url} and then use its own lookup tool. Tell me what it returns.")

        self.wait(
            lambda: m.execute_script("return !!document.querySelector('[data-testid=turn-question]')"),
            "the turn to show the question that was actually sent",
        )
        question = m.execute_script("return document.querySelector('[data-testid=turn-question]').innerText")
        self.assertIn(url, question, f"turn-question must show the prompt that was sent: {question!r}")

        self.wait(
            lambda: (self.tool_call_status(m, "webpane_open") or {}).get("status") == "completed",
            "a completed pages__webpane_open tool-call row",
            timeout=MODEL_STEP,
        )

        self.wait(
            lambda: m.execute_script("return window.skinkPaneHost?.selected()?.currentURI?.spec") == url,
            "the selected pane to load the opened page",
        )
        pane_tab = m.execute_script("return String(window.skinkPaneHost.selected().browserId)")

        decoded = self.shot_pixels(m, f"{self._testMethodName}-page")
        inner_width = m.execute_script("return window.innerWidth")
        scale = decoded[0] / inner_width
        rect = m.execute_script("return window.skinkPaneHost.selected().getBoundingClientRect().toJSON()")
        x, y = (rect["left"] + rect["width"] / 2) * scale, (rect["top"] + rect["height"] / 2) * scale
        self.assertEqual(
            pixel_at(decoded, x, y), TOOL_PAGE_COLOR,
            "the opened page's own background must actually be visible, composited, in the pane",
        )

        self.wait(
            lambda: m.execute_script("return !!document.querySelector('[data-testid=permission-prompt]')"),
            "the permission prompt for the page's own lookup tool",
            timeout=MODEL_STEP,
        )
        self.assertEqual(
            self.ui_in_pane(m, pane_tab, "return window.wrappedJSObject.__lookupCalls;"), 0,
            "lookup must not run before the agent is granted permission",
        )

        prompt = m.execute_script("return document.querySelector('[data-testid=permission-prompt]').innerText")
        self.assertIn(f"lookup on 127.0.0.1:{server.server_port}", prompt, "the prompt must name the real page")
        self.screenshot(m, f"{self._testMethodName}-prompt")
        allow = "return document.querySelector('[data-testid=permission-allow]').disabled"
        self.wait(lambda: not m.execute_script(allow), "Allow to start working")
        self.real_click(m, "[data-testid=permission-allow]")

        self.wait(
            lambda: (self.tool_call_status(m, "_page__lookup") or {}).get("status") == "completed",
            "the lookup tool-call row to complete",
            timeout=MODEL_STEP,
        )
        row = self.tool_call_status(m, "_page__lookup")
        self.assertEqual(
            row["permission"], "allowed",
            f"the completed lookup row must record data-permission=allowed: {row}",
        )
        self.assertEqual(
            self.ui_in_pane(m, pane_tab, "return window.wrappedJSObject.__lookupCalls;"), 1,
            "the page must have recorded exactly one call to lookup",
        )

        self.wait(
            lambda: m.execute_script("return document.querySelector('[data-testid=task-status]')?.dataset.status") == "idle",
            "task-status to settle back to idle",
            timeout=MODEL_STEP,
        )
        self.wait(
            lambda: not m.execute_script("return !!document.querySelector('[data-testid=permission-prompt]')"),
            "the permission prompt to be gone once the turn finishes",
        )

        answer = m.execute_script("return document.querySelector('[data-testid=turn-text]')?.innerText") or ""
        self.assertIn("skink-fixture-7f3a", answer, "the answer must report what the page's tool returned")

        # The agent's own log must hold the same decision the window showed.
        logs = list((self.data_root / "service" / "native" / "tasks").glob("*.jsonl"))
        self.assertEqual(len(logs), 1, f"one task must leave one log: {logs}")
        events = [json.loads(line) for line in logs[0].read_text().splitlines() if line.strip()]
        calls = [e["toolCallId"] for e in events
                 if e["type"] == "tool_call" and e["title"].endswith("_page__lookup")]
        self.assertEqual(len(calls), 1, f"expected one lookup call: {events}")
        opened = [e["requestId"] for e in events if e["type"] == "permission_open"]
        asked = [e["requestId"] for e in events
                 if e["type"] == "permission_open" and e["toolCallId"] == calls[0]]
        self.assertEqual(opened, asked, "only the page's own tool may ask for permission")
        self.assertEqual(len(asked), 1, "the lookup call must ask exactly once")
        outcomes = [e["outcome"] for e in events
                    if e["type"] == "permission_close" and e["requestId"] == asked[0]]
        self.assertEqual(outcomes, ["allowed"])

    def test_a_question_is_looked_up(self):
        self.require_model()
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        rows = "".join(f"<tr{' id=tuesday' if day == 'Tuesday' else ''}><td>{day}</td><td>10 a.m. - {close} p.m.</td></tr>"
                       for day, close in (("Monday", 6), ("Tuesday", 9), ("Wednesday", 7), ("Thursday", 7), ("Friday", 5)))
        (folder / "hours.html").write_text(
            "<!doctype html><title>Marlow Street Library</title><style>p{height:1500px}td{padding:4px 12px}</style>"
            f"<h1>Marlow Street Library</h1><p>Welcome to the library.</p><h2>Opening hours</h2><table>{rows}</table><p>Find us.</p>")
        base = self.pages_server(folder)
        searches = []

        class Search(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                searches.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
                snippet = "Opening hours of the Marlow Street Library, day by day."
                body = json.dumps({"results": [
                    {"title": "Marlow Street Library opening hours", "url": base + "/gone.html", "snippet": snippet},
                    {"title": "Marlow Street Library", "url": base + "/hours.html", "snippet": snippet}]}).encode()
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        search = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Search))
        threading.Thread(target=search.serve_forever, daemon=True).start()
        self.addCleanup(search.shutdown)
        m = self.run_app(ui_next=True, model=True,
                         extra_env={"SKINK_TEST_SEARCH_URL": f"http://127.0.0.1:{search.server_port}/search"})
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)

        def finish():
            idle = "return document.querySelector('[data-testid=task-status]')?.dataset.status"
            self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=turn-text]')")
                      and m.execute_script(idle) == "idle", "the turn to end", timeout=2 * MODEL_STEP)
            self.assertFalse(m.execute_script("return !!document.querySelector('[data-testid=permission-prompt]')"))
            return m.execute_script("return document.querySelector('[data-testid=turn-text]').innerText")

        # Personal, so nothing leaves.
        self.run_item(m, "wish Dana a happy birthday")
        finish()
        self.assertEqual(searches, [], "a personal request must not be searched")
        self.real_click(m, "[data-testid=back]")
        self.wait(lambda: self.rows(m), "the list")

        self.run_item(m, "when does the marlow street library close on tuesdays?")
        answer = finish()
        steps = m.execute_script("return [...document.querySelectorAll('[data-testid=tool-call]')].map(r => r.innerText)")
        self.screenshot(m, f"{self._testMethodName}-answer")
        self.assertRegex(answer, r"\b9\b", f"{answer!r} after {steps}")
        self.assertTrue(searches, steps)
        self.assertEqual(steps[0], "Searched the web")
        # Which result it opens first is its own choice. The one that's gone
        # has its own check, with a scripted model.
        self.assertIn("Opened 127.0.0.1", steps)
        self.assertIn("Read the page", steps)
        self.assertNotIn("pages__", " ".join(steps))
        self.assertEqual(m.execute_script("return window.skinkPaneHost.selected()?.currentURI.spec"), base + "/hours.html")
        self.wait(lambda: self.pointed(m) == {"covers": True, "tight": True, "inView": True}, "the passage, marked and in view")

    def test_link_opens_page_with_agent_alongside(self):
        """A URL passed on the command line opens its own pane, with a
        real local agent alongside it in the same window — not a second
        Firefox window, and not a pane with no agent."""
        self.require_model()
        page_dir = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (page_dir / "link.html").write_text(
            "<!doctype html><html><head><meta charset='utf-8'><title>incoming link page</title>"
            "<style>html,body{margin:0;height:100%;background:#43a047}</style></head>"
            "<body><h1 style='font:40px system-ui;color:#fff'>Skink incoming link page</h1></body></html>"
        )
        server = self.enterContext(
            ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=str(page_dir)))
        )
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        url = f"http://127.0.0.1:{server.server_port}/link.html"

        m = self.run_app(ui_next=True, model=True, url=url)
        self.addCleanup(self.screenshot, m, self._testMethodName)

        self.wait(
            lambda: m.execute_script("return window.skinkPaneHost?.selected()?.currentURI?.spec") == url,
            "the pane to show the incoming link's own URL",
        )
        decoded = self.shot_pixels(m, f"{self._testMethodName}-page")
        inner_width = m.execute_script("return window.innerWidth")
        scale = decoded[0] / inner_width
        rect = m.execute_script("return window.skinkPaneHost.selected().getBoundingClientRect().toJSON()")
        x, y = (rect["left"] + rect["width"] / 2) * scale, (rect["top"] + rect["height"] / 2) * scale
        self.assertEqual(
            pixel_at(decoded, x, y), LINK_PAGE_COLOR,
            "the incoming link's own page must actually be visible, composited, in the pane",
        )
        self.assertEqual(
            m.execute_script("return window.skinkPaneHost.list().length"), 1,
            "exactly one pane must exist for a single incoming link",
        )

        self.wait_agent_ready(m)
        self.wait(
            lambda: m.execute_script("""
                const el = document.querySelector('[data-testid=composer-input]');
                return !!el && !el.disabled;
            """),
            "the composer to be enabled alongside the opened page",
        )
        self.wait(
            lambda: url in (m.execute_script(
                "return document.querySelector('[data-testid=incoming-link]')?.innerText"
            ) or ""),
            "incoming-link to name the URL opened from the command line",
        )

    def stand_in(self):
        server = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), StandIn))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        server.requests = []
        server.api = f"http://127.0.0.1:{server.server_port}/v1"
        return server

    def sign_in(self, m, server, key):
        """Save an Otari sign-in, or replace it, as the old UI's sign-in does."""
        m.execute_script("""
            const [api, key] = arguments;
            const pref = "skink.otari.providers";
            const entries = new Map(JSON.parse(Services.prefs.getStringPref(pref, "[]")));
            const cipher = Cc["@mozilla.org/security/sdr;1"].getService(Ci.nsISecretDecoderRing);
            entries.set(api, {provider: "Otari", secret: cipher.encryptString(JSON.stringify({api, key, manageUrl: null}))});
            Services.prefs.setStringPref(pref, JSON.stringify([...entries]));
        """, script_args=[server.api, key])

    def choose_in_old_ui(self, m, server):
        """What the old UI saves after a yes to its own question."""
        m.execute_script("""
            Services.prefs.setStringPref("skink.agent.gateway", JSON.stringify({api: arguments[0], model: "fixture"}));
            Services.prefs.setStringPref("skink.agent.model", "--gateway");
        """, script_args=[server.api])

    def restart(self, m):
        """Quit and start again with the old UI's choice in place. Marionette
        dismisses a prompt that is open when it attaches, so the app starts
        with no choice (user.js); the list is there at once regardless (no
        local model is ever a reason to wait), and the shell reloads once
        it is attached."""
        self.quit_app(m)
        m = self.run_app(ui_next=True, again=True)
        composer = "[data-testid=composer-input]"
        self.wait(lambda: m.execute_script(f"return !!document.querySelector('{composer}')"),
                  "the shell without a choice")
        m.execute_script("""
            window.__skinkRestartMarker = true;
            Services.prefs.setStringPref("skink.agent.model", "--gateway");
            Services.tm.dispatchToMainThread(() => window.location.reload());
        """)
        # The marker (unlike composer-input, which exists again right after
        # the reload too) only survives until the navigation that reload()
        # causes actually happens, so its being gone is what proves the
        # document, not just the React tree, is the new one.
        self.wait(lambda: m.execute_script(
            f"return typeof window.__skinkRestartMarker === 'undefined' && !!document.querySelector('{composer}')"),
            "the shell to reload")
        return m

    def question(self, m):
        """The text of Gecko's own prompt, if one is open."""
        return m.execute_script("""
            const win = [...Services.wm.getEnumerator(null)].find(w => w.document.getElementById("commonDialog"));
            const accept = win?.document.getElementById("commonDialog")._buttons?.accept;
            return accept && !accept.disabled ? win.document.documentElement.innerText || win.document.documentElement.textContent : null;
        """)

    def answer_question(self, m, yes, *says):
        self.wait(lambda: self.question(m), "Gecko's question")
        text = self.question(m)
        for words in says:
            self.assertIn(words, text)
        m.execute_script("""
            const dialog = [...Services.wm.getEnumerator(null)].map(w => w.document.getElementById("commonDialog")).find(Boolean);
            if (arguments[0]) dialog.acceptDialog(); else dialog.cancelDialog();
        """, script_args=[yes])
        self.wait(lambda: self.question(m) != text, "the question to close")

    def agents(self):
        """pid and command line of every skink-agent under this test's own
        app copy. A default local one can already be running with no model
        chosen at all, so "no agent" means comparing against this, not
        against []."""
        listed = subprocess.run(["ps", "-axo", "pid,command"], capture_output=True, text=True, check=True).stdout
        return [line.strip() for line in listed.splitlines() if str(self.root) in line and "bin/skink-agent" in line]

    def shells_own_local_agent(self):
        """The baseline agents() list right after the shell's own window
        opens with no model chosen yet, before this test's own, separate
        "open" calls add or replace anything: at most the one local agent
        that can already be running then. A check further down meaning
        "nothing else started" has to compare against this, not against []."""
        deadline = time.monotonic() + 3
        baseline = self.agents()
        while not baseline and time.monotonic() < deadline:
            time.sleep(0.1)
            baseline = self.agents()
        if baseline:
            self.assertEqual(len(baseline), 1, f"at most the shell's own local agent may be running here: {baseline}")
            self.assertNotIn("--gateway", baseline[0], f"must be the local agent, not online: {baseline}")
            self.assertNotIn("--chatgpt", baseline[0], f"must be the local agent, not online: {baseline}")
        return baseline

    def status(self, m):
        return m.execute_script("return document.querySelector('[data-testid=agent-status]')?.textContent ?? ''") or ""  # nothing while it reloads

    # Nothing in the shell offers another model yet, so the checks that need
    # that talk to a host of their own, as the shell's bundle does.
    def connect(self, m):
        m.execute_script("""
            const {connect} = ChromeUtils.importESModule("resource:///actors/SkinkUIHost.sys.mjs");
            const test = window.onlineTest = {host: connect(window), results: {}, replies: {}, events: []};
            test.host.subscribe(event => {
              test.events.push(event.type);
              if (event.type !== "message") return;
              const message = JSON.parse(event.text);
              if (!message.method) test.replies[message.id] = message;
            });
        """)
        self.calls = 0

    def request(self, m, action, *values):
        """Start a host request and return a function that waits for its outcome."""
        self.calls += 1
        name = f"r{self.calls}"
        m.execute_script("""
            const [name, action, values] = arguments;
            Services.tm.dispatchToMainThread(() => window.onlineTest.host.request(action, values).then(
              value => window.onlineTest.results[name] = {value: value ?? null},
              error => window.onlineTest.results[name] = {error: error.message}));
        """, script_args=[name, action, list(values)])

        def outcome():
            read = lambda: m.execute_script("return window.onlineTest.results[arguments[0]] ?? null", script_args=[name])
            self.wait(read, f"{action} to finish", 30)
            return read()
        return outcome

    def rpc(self, m, method, params):
        self.calls += 1
        key = self.calls
        self.request(m, "send", self.channel, json.dumps({"jsonrpc": "2.0", "id": key, "method": method, "params": params}))

        def reply():
            read = lambda: m.execute_script("return window.onlineTest.replies[arguments[0]] ?? null", script_args=[key])
            self.wait(read, f"{method}'s reply", 30)
            return read()
        return reply

    def new_session(self, m, channel=1):
        self.channel = channel
        self.assertIn("result", self.rpc(m, "initialize", {})())
        cwd = m.execute_script("""
            return ChromeUtils.importESModule("resource:///actors/SkinkUIParent.sys.mjs").paths().cwd;
        """)
        return self.rpc(m, "session/new", {"cwd": cwd, "mcpServers": []})()["result"]["sessionId"]

    def say(self, m, session, text, **extra):
        return self.rpc(m, "session/prompt", {"sessionId": session, "prompt": [{"type": "text", "text": text}], **extra})

    def test_an_online_model_asks_first(self):
        server = self.stand_in()
        m = self.run_app(ui_next=True)
        self.sign_in(m, server, "first-key")
        self.choose_in_old_ui(m, server)

        # No: the old UI's yes doesn't count, and nothing leaves.
        m = self.restart(m)
        self.wait(lambda: self.question(m), "Gecko's question")
        self.assertEqual(self.agents(), [], "no agent may start before the answer")
        shot = m.execute_async_script("""
            const done = arguments[0];
            const win = [...Services.wm.getEnumerator(null)].find(w => w.document.getElementById("commonDialog"));
            const canvas = document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
            const [width, height] = [win.innerWidth, win.innerHeight];
            win.browsingContext.currentWindowGlobal.drawSnapshot(new DOMRect(0, 0, width, height), 2, "white").then(image => {
              [canvas.width, canvas.height] = [image.width, image.height];
              canvas.getContext("2d").drawImage(image, 0, 0);
              done(canvas.toDataURL().split(",")[1]);
            }, error => done("error " + error));
        """)
        self.assertFalse(shot.startswith("error"), shot)
        (self.output / "online-question.png").write_bytes(base64.b64decode(shot))
        self.answer_question(m, False, "Use Otari?", server.api, "to-do item", "earlier messages", "page content")
        self.wait(lambda: "needs your OK to use Otari" in self.status(m), "the shell to say why there's no agent")
        self.screenshot(m, "online-no")
        self.assertEqual(self.agents(), [])
        self.assertEqual(server.requests, [], "a no must send nothing")

        # Yes: only what the person runs is sent.
        m = self.restart(m)
        self.answer_question(m, True, "Use Otari?")
        self.wait_agent_ready(m)
        self.assertEqual(server.requests, [], "a yes alone sends nothing either")
        m.execute_script("document.querySelector('[data-testid=composer-input]').focus()")
        self.run_item(m, "Name a flower")
        self.wait(lambda: "Noted." in m.execute_script("return document.getElementById('root').innerText"), "the answer", 30)
        self.screenshot(m, "online-yes")
        self.assertTrue(server.requests)
        self.assertTrue(all(r["key"] == "Bearer first-key" for r in server.requests))
        self.assertIn("Name a flower", server.requests[-1]["body"])

        # The yes is remembered...
        m = self.restart(m)
        self.wait_agent_ready(m)
        self.assertIsNone(self.question(m))

        # ...until the sign-in is replaced, which stops the agent at once.
        self.assertTrue(self.agents())
        self.sign_in(m, server, "second-key")
        self.wait(lambda: not self.agents(), "the agent to stop")
        self.assertIn("closed", self.status(m))
        before = len(server.requests)
        m = self.restart(m)
        self.answer_question(m, False, "Use Otari?")
        self.wait(lambda: "needs your OK" in self.status(m), "the second no")
        self.assertEqual(len(server.requests), before)

    def check_places(self, m):
        """Otari comes first and starts with the focus, wherever the question is asked."""
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=choice]')?.open"), "the question")
        places, focused = m.execute_script("""
            return [[...document.querySelectorAll(".skink-choice-place")].map(place => place.dataset.testid),
                    document.activeElement?.dataset.testid];
        """)
        self.assertEqual(places, ["choice-otari", "choice-local", "choice-chatgpt"])
        self.assertEqual(focused, "choice-otari")

    def pick_otari(self, m, server):
        """From the open question to pressing Connect. After a sign-in that
        didn't work, the address is already on show."""
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=choice]')?.open"), "the question")
        if not m.execute_script("return !!document.querySelector('[data-testid=choice-server]')"):
            self.choose(m, "otari")
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=choice-server]')"), "the address")
        m.execute_script("document.querySelector('[data-testid=choice-server]').select()")
        self.real_type(m, "[data-testid=choice-server]", server.api)
        self.press_soon(m, "[data-testid=choice-connect]")

    def press_soon(self, m, selector):
        """For a button that can bring up one of Gecko's questions at once:
        that would hold up a script that waits for the click."""
        m.execute_script("setTimeout(() => document.querySelector(arguments[0]).click(), 0)".replace("arguments[0]", json.dumps(selector)))

    def model_line(self, m):
        return m.execute_script("return document.querySelector('.skink-model').innerText.replace(/\\s+/g, ' ')")

    def chats(self, server):
        return [r for r in server.requests if r["path"] == "/v1/chat/completions"]

    def panes(self, m):
        return m.execute_script("return window.skinkPaneHost.list().map(pane => pane.url)")

    def test_a_first_task_runs_on_otari(self):
        """From nothing set up: a sign-in that fails, one that's stopped and a
        no each leave the task to retry, and a yes runs it, untyped, with the
        same agent. Then another server, from inside the conversation."""
        first, second = self.stand_in(), self.stand_in()
        first.issues, second.issues = "first-key", "second-key"
        # Downloads and checks out, but no agent can load it.
        first.file = "not a model" * 4000
        m = self.run_app(ui_next=True, extra_env={"SKINK_TEST_MODEL": json.dumps({
            "url": first.api.replace("/v1", "/model"), "bytes": len(first.file),
            "sha256": hashlib.sha256(first.file.encode()).hexdigest()})})
        self.wait_agent_ready(m)
        self.wait(lambda: "not set up yet" in self.model_line(m), "the line that says there's no model")
        agents = self.agents()
        status = lambda: (self.rows(m) or [{}])[0].get("status") or ""
        said = lambda: m.execute_script("return document.getElementById('root').innerText")

        # The server won't sign Skink in.
        first.sign_in = "no"
        self.add_item(m, "Name a flower")
        self.check_places(m)
        self.choose(m, "otari")
        self.wait(lambda: m.execute_script("return document.querySelector('[data-testid=choice-server]')?.value") == "https://otari.ai",
                  "the usual server to be filled in")
        self.screenshot(m, f"{self._testMethodName}-server")
        self.real_click(m, "[data-testid=choice-back]")
        self.pick_otari(m, first)
        self.wait(lambda: "Could not connect to Otari" in said(), "a failed sign-in to say so")
        self.screenshot(m, f"{self._testMethodName}-failed")
        self.real_click(m, "[data-testid=choice-cancel]")
        self.wait(lambda: "isn't set up yet" in status(), "the task to stay, with what to do")

        # Stopped half way.
        first.sign_in = "wait"
        self.real_click(m, "[data-testid=item-run]")
        self.pick_otari(m, first)
        self.wait(lambda: "Sign in to Otari beside this" in status(), "the task to say what's happening")
        self.wait(lambda: any("/oauth/apps/authorize" in url for url in self.panes(m)), "the sign-in page")
        self.screenshot(m, f"{self._testMethodName}-signing-in")
        self.real_click(m, "[data-testid=item-stop]")
        self.wait(lambda: self.panes(m) == [], "the sign-in page to close")
        self.assertEqual(self.chats(first), [])

        # Signed in, then no: nothing but the sign-in has reached the server.
        first.sign_in = "yes"
        self.real_click(m, "[data-testid=item-run]")
        self.pick_otari(m, first)
        self.answer_question(m, False, "Use Otari?", first.api)
        self.assertFalse([r for r in first.requests if r["path"] == "/v1/models"], "no request with the key before a yes")
        # The sign-in is kept, so this time only the question is asked.
        signed_in = len([r for r in first.requests if r["path"].endswith("/token")])
        self.pick_otari(m, first)
        self.answer_question(m, True, "Use Otari?", first.api)
        self.wait(lambda: self.chats(first), "the task to start by itself")
        self.wait(lambda: status() == "Ready", "it to finish")
        self.assertEqual(len([r for r in first.requests if r["path"].endswith("/token")]), signed_in)
        self.assertIn("Name a flower", self.chats(first)[0]["body"])
        self.assertEqual(self.chats(first)[0]["key"], "Bearer first-key")
        self.assertEqual(self.agents(), agents, "the agent isn't restarted")
        self.assertIn("Otari · fixture", self.model_line(m))
        page = m.execute_async_script("""
            const done = arguments[0];
            const file = PathUtils.join(Services.prefs.getStringPref("skink.goose.dataRoot"), "service", "native", "items", "items.json");
            IOUtils.readUTF8(file).then(done, error => done("error " + error));
        """)
        self.assertNotIn("oauth", page, "a sign-in page is never kept as the task's page")

        # Another server, from inside the conversation.
        choice_open = lambda: m.execute_script("return document.querySelector('[data-testid=choice]').open")
        working = lambda: m.execute_script("return !!document.querySelector('[data-testid=model-progress]')")
        self.real_click(m, "[data-testid=item-open]")
        reply = "[data-testid=composer-input]"
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=back]')"), "the conversation")
        self.real_click(m, "[data-testid=model-change]")
        self.screenshot(m, f"{self._testMethodName}-change")
        self.check_places(m)
        self.pick_otari(m, second)
        self.answer_question(m, True, "Use Otari?", second.api)
        self.wait(lambda: not choice_open() and not working(), "the choice to end")
        self.real_type(m, reply, "And a tree")
        self.press_soon(m, "[data-testid=composer-send]")
        self.answer_question(m, False, "Share this conversation?", second.api)
        self.wait(lambda: "You chose not to share" in said(), "the no to show")
        self.assertEqual((len(self.chats(first)), self.chats(second)), (1, []))
        self.real_type(m, reply, "And a bird")
        self.press_soon(m, "[data-testid=composer-send]")
        self.answer_question(m, True, "Share this conversation?", second.api)
        self.wait(lambda: self.chats(second), "the message to go to the new server")
        self.assertIn("Name a flower", self.chats(second)[0]["body"])
        self.assertEqual(len(self.chats(first)), 1)
        self.wait(lambda: said().count("Noted.") == 2, "the second answer")

        # The model changes while the question about sharing is open: a yes to
        # the server it named sends nothing to the other one.
        def pick(server):
            self.real_click(m, "[data-testid=model-change]")
            self.pick_otari(m, server)
            self.answer_question(m, True, "Use Otari?", server.api)
        pick(first)
        self.wait(lambda: not choice_open() and not working(), "the first server again")
        asked = len([r for r in second.requests if r["path"] == "/v1/models"])
        second.hold_models = threading.Event()
        self.addCleanup(second.hold_models.set)
        pick(second)
        self.wait(lambda: len([r for r in second.requests if r["path"] == "/v1/models"]) > asked, "the choice to be under way")
        self.real_type(m, reply, "And a cat")
        self.press_soon(m, "[data-testid=composer-send]")
        # The yes to the second server replaced the one to the first.
        self.answer_question(m, True, "Use Otari?", first.api)
        self.wait(lambda: "Share this conversation?" in (self.question(m) or ""), "the question about the first server")
        second.hold_models.set()
        # The page can't be asked while the question holds it up.
        time.sleep(2)
        self.answer_question(m, True, "Share this conversation?", first.api)
        self.wait(lambda: "changed while it was asking" in said(), "the message to be held back")
        self.assertEqual((len(self.chats(first)), len(self.chats(second))), (1, 1))
        self.press_soon(m, "[data-testid=composer-send]")
        self.answer_question(m, True, "Use Otari?", second.api)
        self.answer_question(m, True, "Share this conversation?", second.api)
        self.wait(lambda: len(self.chats(second)) == 2, "it to go once the right one is agreed to")
        self.wait(lambda: said().count("Noted.") == 3, "the third answer")

        # To the local model without a question, since nothing leaves the
        # computer, and back online only with one.
        route = lambda: m.execute_script("""
            const {chatRoute} = ChromeUtils.importESModule("resource:///actors/SkinkProviders.sys.mjs");
            const [name] = Services.prefs.getBranch("skink.chatRoute.").getChildList("");
            return chatRoute(name).route.provider;
        """)
        self.real_click(m, "[data-testid=model-change]")
        self.choose(m, "local")
        self.wait(lambda: not working() and "Otari" not in self.model_line(m), "the local model")
        self.real_type(m, reply, "And a dog")
        self.press_soon(m, "[data-testid=composer-send]")
        self.wait(lambda: self.question(m) or route() == "Local", "the message to go to the local model")
        self.assertIsNone(self.question(m), "the local model needs no yes")
        self.wait(lambda: m.execute_script("return document.querySelector('[data-testid=task-status]')?.dataset.status") == "failed",
                  "the file that isn't a model to fail")
        self.real_click(m, "[data-testid=model-change]")
        self.pick_otari(m, second)
        self.wait(lambda: not choice_open() and not working() and "Otari" in self.model_line(m), "the second server again")
        if not m.execute_script("return document.querySelector('[data-testid=composer-input]').value"):
            self.real_type(m, reply, "And a dog")
        self.press_soon(m, "[data-testid=composer-send]")
        self.answer_question(m, True, "Share this conversation?", second.api)
        self.wait(lambda: len(self.chats(second)) == 3, "it to go back online")
        self.wait(lambda: said().count("Noted.") == 4, "the fourth answer")

        # After a restart another process, started for that server, has the
        # list. It goes on with the conversation without asking again.
        m = self.restart(m)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        self.assertIsNone(self.question(m))
        self.real_click(m, "[data-testid=item-open]")
        self.wait(lambda: "Name a flower" in said() and "Noted." in said(), "the earlier conversation")
        self.real_type(m, reply, "And a fish" + Keys.ENTER)
        self.wait(lambda: len(self.chats(second)) == 4, "it to go on")
        self.assertIsNone(self.question(m))
        self.assertIn("And a bird", self.chats(second)[3]["body"])

        # A server that stops taking the key gets a new sign-in.
        second.issues = "third-key"
        self.real_click(m, "[data-testid=model-change]")
        self.pick_otari(m, second)
        self.answer_question(m, True, "Use Otari?", second.api)
        self.wait(lambda: [r["key"] for r in second.requests if r["path"] == "/v1/models"][-1] == "Bearer third-key",
                  "the new sign-in to be used")
        # The agent held the old sign-in, so it's replaced as well.
        self.wait(lambda: "Otari" in self.model_line(m) and not working() and len(self.agents()) == 1, "the choice to end")
        self.wait(lambda: m.execute_script("return document.querySelector('[data-testid=agent-status]')?.dataset.state") == "ready",
                  "the new agent")
        self.wait(lambda: self.rows(m) or m.execute_script("return !!document.querySelector('[data-testid=back]')"), "the task")

        routes = lambda: m.execute_script("return Services.prefs.getBranch('skink.chatRoute.').getChildList('').length")
        if not self.rows(m):
            self.real_click(m, "[data-testid=back]")
        self.assertEqual(routes(), 1)
        self.real_click(m, "[data-testid=item-remove]")
        self.wait(lambda: self.rows(m) == [] and routes() == 0, "the task to go, with where it went")

    def test_a_waiting_task_outlives_its_agent(self):
        """The agent dies behind the question. Choosing a model starts another
        one, and it runs the task that was waiting."""
        server = self.stand_in()
        server.issues = "a-key"
        m = self.run_app(ui_next=True)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        self.add_item(m, "Name a flower")
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=choice]')?.open"), "the question")
        self.kill_agent()
        self.pick_otari(m, server)
        self.answer_question(m, True, "Use Otari?", server.api)
        self.wait(lambda: self.chats(server), "the task to run on a new agent")
        self.wait(lambda: (self.rows(m) or [{}])[0].get("status") == "Ready", "it to finish")
        self.assertEqual(len(self.chats(server)), 1)

    def kill_agent(self):
        listed = subprocess.run(["ps", "-axo", "pid,command"], capture_output=True, text=True, check=True).stdout
        pids = [int(line.split()[0]) for line in listed.splitlines() if str(self.root) in line and "bin/skink-agent" in line]
        self.assertTrue(pids)
        for pid in pids:
            os.kill(pid, signal.SIGKILL)
        self.wait(lambda: not self.agents(), "the agent to go")

    def test_a_waiting_reply_comes_back_if_no_agent_can_send_it(self):
        """The agent dies behind the question, and the next one dies before it
        has given the list. The reply was never sent, so once there's an
        agent again it's in the task's box, and isn't sent by itself."""
        server = self.stand_in()
        server.issues = "a-key"
        m = self.run_app(ui_next=True)
        self.wait_agent_ready(m)
        self.add_item(m, "Name a flower")
        self.pick_otari(m, server)
        self.answer_question(m, True, "Use Otari?", server.api)
        self.wait(lambda: (self.rows(m) or [{}])[0].get("status") == "Ready", "a conversation to reply in")
        # Starts with no model chosen (user.js), but the conversation is there.
        self.quit_app(m)
        m = self.run_app(ui_next=True, again=True)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        self.wait(lambda: self.rows(m), "the list")
        self.real_click(m, "[data-testid=item-open]")
        self.wait(lambda: m.execute_script("return document.querySelector('[data-testid=composer-input]')?.disabled") is False
                  and m.execute_script("return !!document.querySelector('[data-testid=back]')"), "the reply box")
        self.real_type(m, "[data-testid=composer-input]", "A yellow one" + Keys.ENTER)
        self.wait(lambda: m.execute_script("return !!document.querySelector('[data-testid=choice]')?.open"), "the question")
        self.kill_agent()
        agent = next(Path(m.execute_script(
            'return Services.dirsvc.get("GreD", Ci.nsIFile).path')).glob("bin/skink-agent"))
        self.assertIn(self.data_root.parent, agent.parents, "only ever replace the temporary copy's agent")
        real = agent.with_name("skink-agent.real")
        agent.rename(real)
        agent.write_text("""#!/bin/sh
touch "$0.started"
echo 'skink-agent 0.2.0'
while read -r line; do
  case "$line" in
    *'"initialize"'*)
      id=$(printf '%s' "$line" | sed -E 's/.*"id":([0-9]+).*/\\1/')
      echo '{"jsonrpc":"2.0","id":'$id',"result":{"protocolVersion":1,"agentCapabilities":{}}}' ;;
    *'"skink/'*) exit 1 ;;
  esac
done
""")
        agent.chmod(0o755)
        self.pick_otari(m, server)  # already agreed to
        # The window still says "closed" from the first one until this one starts.
        self.wait(agent.with_name("skink-agent.started").exists, "the next agent to start")
        self.wait(lambda: m.execute_script("return document.querySelector('[data-testid=agent-status]')?.dataset.state") == "closed",
                  "the next agent to die as well")
        real.replace(agent)
        self.real_click(m, "[data-testid=model-change]")
        self.pick_otari(m, server)
        self.wait(lambda: self.rows(m), "the list from a third agent", timeout=60)
        self.real_click(m, "[data-testid=item-open]")
        self.wait(lambda: m.execute_script("return document.querySelector('[data-testid=composer-input]')?.value") == "A yellow one",
                  "the reply to be back in its box")
        self.assertEqual(len(self.chats(server)), 1)

    def test_go_before_the_agent_connects_still_asks_where_to_run(self):
        """Nothing set up, and Go pressed before the packaged agent (held
        here) has started. The text waits, then the question comes before
        anything runs, and no chat or page content goes to the server
        without a yes."""
        server = self.stand_in()
        server.issues = "a-key"
        real = next(self.app_src.resolve().rglob("bin/skink-agent"))
        held = f"""#!PYTHON -u
import os, sys, time
while not os.path.exists("DATA/start"): time.sleep(0.05)
os.execv({str(real)!r}, [{str(real)!r}, *sys.argv[1:]])
"""
        m = self.run_app(ui_next=True, agent=held, extra_prefs={"skink.agent.model": ""})
        self.addCleanup(self.screenshot, m, self._testMethodName)
        box = "[data-testid=composer-input]"
        asked = lambda: m.execute_script("return !!document.querySelector('[data-testid=choice]')?.open")
        self.wait(lambda: m.execute_script("return document.activeElement?.dataset.testid") == "composer-input", "the box")
        self.real_type(m, box, "Name a flower" + Keys.ENTER)
        self.wait(lambda: m.execute_script(f"return document.querySelector('{box}')?.value") == "Name a flower",
                  "the text to wait in the box")
        self.assertFalse(asked(), "there's no agent yet to run it")
        (self.data_root / "start").write_text("")
        self.wait(asked, "the question, before the first task starts", timeout=60)
        self.assertEqual(server.requests, [])

        # A no after signing in: only the sign-in has reached the server.
        self.pick_otari(m, server)
        self.answer_question(m, False, "Use Otari?", server.api)
        self.assertFalse([r for r in server.requests if r["path"] == "/v1/models"], "no request with the key before a yes")
        self.assertEqual(self.chats(server), [])
        # A yes runs it once, untyped.
        self.pick_otari(m, server)
        self.answer_question(m, True, "Use Otari?", server.api)
        self.wait(lambda: self.chats(server), "the task to start by itself")
        self.wait(lambda: m.execute_script("return document.querySelector('[data-testid=task-status]')?.dataset.status") == "idle"
                  and m.execute_script("return !!document.querySelector('[data-testid=turn-text]')"), "it to finish")
        self.assertEqual(len(self.chats(server)), 1)
        self.assertIn("Name a flower", self.chats(server)[0]["body"])

    def test_a_first_task_runs_on_chatgpt(self):
        m = self.run_app(ui_next=True)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        fixture = """
            const {fixture} = ChromeUtils.importESModule("resource://skink-test/ChatGPTFixture.sys.mjs");
        """
        m.execute_script("""
            const protocol = Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler);
            protocol.setSubstitution("skink-test", Services.io.newURI(arguments[0]));
        """, script_args=[Path(__file__).resolve().parent.as_uri() + "/"])
        mode = lambda value: m.execute_script(fixture + "fixture.mode = arguments[0]", script_args=[value])
        sent = lambda: m.execute_script(fixture + "return JSON.stringify(fixture.requests)")
        said = lambda: m.execute_script("return document.getElementById('root').innerText")
        mode("deny")
        self.add_item(m, "Name a flower")
        self.choose(m, "chatgpt")
        self.wait(lambda: "Could not connect to ChatGPT" in said(), "a refused sign-in to say so")
        self.screenshot(m, f"{self._testMethodName}-failed")
        # Not now, while the browser waits for the person.
        mode("hold")
        self.real_click(m, "[data-testid=choice-chatgpt]")
        self.wait(lambda: "Waiting for you to sign in" in said(), "the wait")
        self.assertIn("Waiting for you to sign in", self.rows(m)[0]["status"], "the task says so too")
        self.assertIn("Waiting for you to sign in", self.model_line(m))
        self.real_click(m, "[data-testid=choice-cancel]")
        self.wait(lambda: "isn't set up yet" in (self.rows(m)[0]["status"] or ""), "the task to stay")
        mode("ok")
        self.real_click(m, "[data-testid=item-run]")
        self.choose(m, "chatgpt")
        self.answer_question(m, True, "Use ChatGPT?", "OpenAI")
        self.wait(lambda: "Name a flower" in sent(), "the task to start by itself")
        self.wait(lambda: "ChatGPT · GPT Test" in self.model_line(m), "the line to name it")

    def test_moving_a_conversation_online_asks_first(self):
        first, second = self.stand_in(), self.stand_in()
        m = self.run_app(ui_next=True)
        self.sign_in(m, first, "first-key")
        self.sign_in(m, second, "second-key")
        self.choose_in_old_ui(m, first)
        self.connect(m)
        opened = self.request(m, "open", 1)
        self.answer_question(m, True, "Use Otari?", first.api)
        self.assertEqual(opened(), {"value": None})
        session = self.new_session(m)
        # On the list, but never run: no server may ever see it.
        self.assertIn("result", self.rpc(m, "skink/items", {"action": "add", "text": "Buy stamps"})())
        self.assertIn("result", self.say(m, session, "My code word is marigold")())
        self.assertEqual(len(first.requests), 1)
        there = {"provider": "Otari", "destination": second.api, "model": "second-model"}

        # No: the next message still goes to the first server only.
        moved = self.request(m, "selectChatModel", session, there)
        self.answer_question(m, False, "Share this conversation?", second.api, "earlier messages")
        self.assertEqual(moved(), {"value": None})
        # A prompt that names a route of its own doesn't get it.
        self.assertIn("result", self.say(m, session, "Still here",
                                         route={"api": second.api, "model": "second-model", "key": "second-key"})())
        self.assertEqual((len(first.requests), second.requests), (2, []))
        # The agent ignores a route there anyway, but not in its own private
        # method, which only the host may use.
        reply = self.rpc(m, "_skink/prompt", {"sessionId": session, "prompt": [{"type": "text", "text": "Still here"}],
                                              "route": {"api": second.api, "model": "second-model", "key": "second-key"}})()
        self.assertEqual(reply["error"]["code"], -32601)
        self.assertEqual((len(first.requests), second.requests), (2, []))

        # Yes: the second server gets the conversation, and the first no more of it.
        moved = self.request(m, "selectChatModel", session, there)
        self.answer_question(m, True, "Share this conversation?", second.api)
        self.assertEqual(moved(), {"value": "Otari · second-model"})
        self.assertEqual(second.requests, [], "nothing goes until the next message")
        self.assertIn("result", self.say(m, session, "Hello there")())
        self.assertEqual((len(first.requests), len(second.requests)), (2, 1))
        self.assertEqual(second.requests[0]["key"], "Bearer second-key")
        self.assertIn("marigold", second.requests[0]["body"])
        self.assertIsNone(self.question(m))

        # A replaced sign-in there asks again before the next message.
        self.sign_in(m, second, "third-key")
        reply = self.say(m, session, "Must stay private")
        self.answer_question(m, False, "Share this conversation?", second.api)
        self.assertIn("Not sent.", reply()["error"]["message"])
        self.assertEqual((len(first.requests), len(second.requests)), (2, 1))
        reply = self.say(m, session, "Go ahead")
        self.answer_question(m, True, "Share this conversation?")
        self.assertIn("result", reply())
        self.assertEqual((len(second.requests), second.requests[-1]["key"]), (2, "Bearer third-key"))
        self.assertNotIn("Must stay private", second.requests[-1]["body"])

        # A conversation the old UI moved there needs this UI's own yes.
        old = self.new_session(m)
        m.execute_script("""
            const [session, destination] = arguments;
            const {gatewayIdentity} = ChromeUtils.importESModule("resource:///actors/SkinkProviders.sys.mjs");
            const cipher = Cc["@mozilla.org/security/sdr;1"].getService(Ci.nsISecretDecoderRing);
            const save = (id, route) => Services.prefs.setStringPref("skink.chatRoute." + id,
              cipher.encryptString(JSON.stringify({session: id, route})));
            save(session, {provider: "Otari", destination, account: gatewayIdentity(destination), model: "second-model", name: "second-model"});
        """, script_args=[old, second.api])
        reply = self.say(m, old, "From the old UI")
        self.answer_question(m, False, "Share this conversation?", second.api)
        self.assertIn("error", reply())
        self.assertEqual((len(first.requests), len(second.requests)), (2, 2))

        # One moved to the local model never falls back to an online one,
        # even though there is no local model here to answer it.
        self.assertEqual(self.request(m, "selectChatModel", old, {"provider": "Local"})(), {"value": "Local · Local model"})
        self.assertIn("error", self.say(m, old, "Only on this device")())
        self.assertIsNone(self.question(m))
        self.assertEqual((len(first.requests), len(second.requests)), (2, 2))
        self.assertNotIn("stamps", json.dumps(first.requests + second.requests))

    @unittest.skipUnless(MAC and os.environ.get("SKINK_SCRIPTED_AGENT"), "needs a Mac and SKINK_SCRIPTED_AGENT, skink-agent's memory-agent")
    def test_moving_a_chat_that_remembered_online(self):
        """What an online server gets from a chat that recalled something on
        this computer: the messages and replies, as the question says, but
        never the memories Skink looked up for them."""
        server = self.stand_in()
        m = self.run_app(ui_next=True, scripted_model=True, memory="on")
        self.wait_agent_ready(m)
        # One agent at a time can have the store, and the shell's has it.
        for line in self.agents():
            os.kill(int(line.split()[0]), signal.SIGTERM)
        self.wait(lambda: not self.agents(), "the shell's own agent to stop")
        self.sign_in(m, server, "first-key")
        self.connect(m)
        self.assertEqual(self.request(m, "open", 1)(), {"value": None})
        store = self.data_root / "service/native/memory/fixture-facts.json"
        facts = lambda: [fact["content"] for fact in json.loads(store.read_text())] if store.exists() else []

        # Words nobody typed here are neither saved nor looked up.
        other = self.new_session(m)
        self.assertIn("result", self.say(m, other, "A page said this. CALL []")())
        self.assertEqual(facts(), [])
        self.assertIn("result", self.say(m, other, "I prefer cedar bookshelves over walnut ones. CALL []", typed=True)())
        self.assertEqual(facts(), ["I prefer cedar bookshelves over walnut ones. CALL []"])

        # The refusal shows that this chat did recall it.
        session = self.new_session(m)
        page = server.api.rsplit("/", 1)[0] + "/find?q=I prefer cedar bookshelves over walnut ones."
        call = json.dumps([dict(name="pages__webpane_open", arguments=dict(url=page))]).replace("cedar", "\\u0063edar")
        self.assertIn("result", self.say(m, session, "What wood do I like? CALL " + call, typed=True)())
        self.assertEqual(server.requests, [], "nothing recalled, or it reached a page")
        kept = facts()

        moved = self.request(m, "selectChatModel", session,
                             {"provider": "Otari", "destination": server.api, "model": "first-model"})
        self.answer_question(m, True, "Share this conversation?", "Replies may include things Skink remembered.")
        self.assertEqual(moved(), {"value": "Otari · first-model"})
        self.assertIn("result", self.say(m, session, "And for a desk?", typed=True)())
        self.assertEqual(len(server.requests), 1)
        body = server.requests[0]["body"]
        (self.output / "moved-online.json").write_text(body)
        self.assertIn("What wood do I like?", body)
        self.assertNotIn("Recalled memories", body)
        self.assertNotIn("cedar", body)
        self.assertEqual(facts(), kept, "what's said to an online model isn't saved")

    def test_a_yes_counts_only_for_what_was_asked(self):
        first, second = self.stand_in(), self.stand_in()
        m = self.run_app(ui_next=True)
        baseline = self.shells_own_local_agent()
        self.sign_in(m, first, "first-key")
        self.choose_in_old_ui(m, first)
        self.connect(m)

        # Closed while the question is up: a late yes starts nothing.
        opened = self.request(m, "open", 1)
        self.wait(lambda: self.question(m), "Gecko's question")
        self.request(m, "close", 1)()
        self.answer_question(m, True, "Use Otari?")
        opened()
        self.assertEqual(self.agents(), baseline)
        m.execute_script("Services.prefs.clearUserPref('skink.next.onlineYes')")

        # Signed in as someone else while it's up: that yes was for the old one.
        opened = self.request(m, "open", 1)
        self.wait(lambda: self.question(m), "Gecko's question")
        self.sign_in(m, first, "replaced-key")
        self.answer_question(m, True, "Use Otari?")
        self.assertIn("Could not open Otari", opened()["error"])
        self.assertEqual(self.agents(), baseline)

        # A yes to another server, from another window, ends this one's.
        opened = self.request(m, "open", 1)
        self.answer_question(m, True, "Use Otari?")
        self.assertEqual(opened(), {"value": None})
        session = self.new_session(m)
        m.execute_script("""
            Services.prefs.setStringPref("skink.next.onlineYes",
              JSON.stringify({provider: "Otari", destination: arguments[0], account: "another"}));
        """, script_args=[second.api])
        reply = self.say(m, session, "Must stay private")
        self.answer_question(m, False, "Use Otari?", first.api)
        self.assertIn("needs your OK", reply()["error"]["message"])
        self.assertEqual((first.requests, second.requests), ([], []))
        reply = self.say(m, session, "Go ahead")
        self.answer_question(m, True, "Use Otari?")
        self.assertIn("result", reply())
        self.assertEqual(len(first.requests), 1)
        self.assertNotIn("Must stay private", first.requests[0]["body"])

        # Another model from the same provider is no new destination.
        moved = self.request(m, "selectChatModel", session,
                             {"provider": "Otari", "destination": first.api, "model": "second-model"})
        self.assertEqual(moved(), {"value": "Otari · second-model"})
        self.assertIn("result", self.say(m, session, "Again")())
        self.assertIsNone(self.question(m))
        self.assertEqual([json.loads(r["body"])["model"] for r in first.requests], ["fixture", "second-model"])

        # With no record of who has had a conversation, it may have been the
        # local model, so even the provider in use now needs a yes.
        m.execute_script("Services.prefs.clearUserPref('skink.chatRoute.' + arguments[0])", script_args=[session])
        there = {"provider": "Otari", "destination": first.api, "model": "fixture"}
        moved = self.request(m, "selectChatModel", session, there)
        self.answer_question(m, False, "Share this conversation?", first.api, "earlier messages")
        self.assertEqual(moved(), {"value": None})
        # The same for a message: the agent knows the server that had it, but
        # not whose sign-in that was.
        reply = self.say(m, session, "Only with a yes")
        self.answer_question(m, False, "Share this conversation?", first.api, "earlier messages")
        self.assertIn("chose not to share", reply()["error"]["message"])
        # Nor does one go without a yes because the model for everything is
        # now another from the same provider, which the agent wouldn't refuse.
        first.issues, first.lists = "replaced-key", "third-model"
        self.assertEqual(self.request(m, "chooseProvider", "otari", first.api)(), {"value": True})
        reply = self.say(m, session, "Only with a yes")
        self.answer_question(m, False, "Share this conversation?", first.api, "earlier messages")
        self.assertIn("chose not to share", reply()["error"]["message"])
        self.assertNotIn("Only with a yes", json.dumps(first.requests))
        # One that no model has seen has nothing to share yet.
        self.assertEqual(self.request(m, "selectChatModel", self.new_session(m), there)(), {"value": "Otari · fixture"})
        self.assertIsNone(self.question(m))

    def test_chatgpt_asks_first(self):
        m = self.run_app(ui_next=True)
        baseline = self.shells_own_local_agent()
        fixture = """
            const {fixture} = ChromeUtils.importESModule("resource://skink-test/ChatGPTFixture.sys.mjs");
        """
        m.execute_script("""
            const protocol = Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler);
            protocol.setSubstitution("skink-test", Services.io.newURI(arguments[0]));
        """, script_args=[Path(__file__).resolve().parent.as_uri() + "/"])
        connected = m.execute_async_script(fixture + """
            const done = arguments[0];
            fixture.mode = "ok";
            const {ChatGPT} = ChromeUtils.importESModule("resource:///actors/SkinkServices.sys.mjs");
            ChatGPT.connect(null, new AbortController().signal).then(() => {
              Services.prefs.setStringPref("skink.agent.model", "--chatgpt");
              done("connected");
            }, error => done(String(error)));
        """)
        self.assertEqual(connected, "connected")
        sent = lambda: m.execute_script(fixture + "return JSON.stringify(fixture.requests)")
        self.connect(m)
        opened = self.request(m, "open", 1)
        self.answer_question(m, False, "Use ChatGPT?", "OpenAI", "to-do item")
        self.assertIn("needs your OK to use ChatGPT", opened()["error"])
        self.assertEqual((self.agents(), sent()), (baseline, "[]"))
        opened = self.request(m, "open", 1)
        self.answer_question(m, True, "Use ChatGPT?")
        self.assertEqual(opened(), {"value": None})
        session = self.new_session(m)
        self.assertEqual(sent(), "[]")
        self.assertIn("result", self.say(m, session, "Name a flower")())
        self.assertIn("Name a flower", sent())

        # Another account is active now: the yes wasn't for that one.
        m.execute_script("""
            const {ChatGPT} = ChromeUtils.importESModule("resource:///actors/SkinkServices.sys.mjs");
            ChatGPT.realAccounts = ChatGPT.accounts;
            ChatGPT.accounts = async () => [{id: "another", label: "another@example.org", connected: true, active: true}];
        """)
        before = sent()
        self.assertIn("different account", self.say(m, session, "Must stay private")()["error"]["message"])
        self.assertEqual(sent(), before)
        m.execute_script("""
            const {ChatGPT} = ChromeUtils.importESModule("resource:///actors/SkinkServices.sys.mjs");
            ChatGPT.accounts = ChatGPT.realAccounts;
        """)
        self.assertIn("result", self.say(m, session, "Go ahead")(), "a refused message must not block the next")

        # A conversation that starts on Otari reaches ChatGPT only after a yes.
        server = self.stand_in()
        self.sign_in(m, server, "first-key")
        self.choose_in_old_ui(m, server)
        opened = self.request(m, "open", 2)
        self.answer_question(m, True, "Use Otari?")
        self.assertEqual(opened(), {"value": None})
        session = self.new_session(m, 2)
        self.assertIn("result", self.say(m, session, "My code word is marigold")())
        there = {"provider": "ChatGPT", "model": "second"}
        moved = self.request(m, "selectChatModel", session, there)
        self.answer_question(m, False, "Share this conversation?", "OpenAI", "earlier messages")
        self.assertEqual(moved(), {"value": None})
        self.assertIn("result", self.say(m, session, "Still here")())
        self.assertNotIn("marigold", sent())
        moved = self.request(m, "selectChatModel", session, there)
        self.answer_question(m, True, "Share this conversation?")
        self.assertEqual(moved(), {"value": "ChatGPT · second"})
        before = len(server.requests)
        self.assertIn("result", self.say(m, session, "Hello there")())
        self.assertIn("marigold", sent())
        self.assertEqual(json.loads(sent())[-1]["model"], "second")
        self.assertEqual(len(server.requests), before)

        # Signing in to another account asks again, and so does going back.
        # The first account's service is still there to be used again.
        def use_account(client, label):
            self.assertEqual(m.execute_async_script(fixture + """
                const [client, label, done] = arguments;
                fixture.client = client;
                const {ChatGPT} = ChromeUtils.importESModule("resource:///actors/SkinkServices.sys.mjs");
                (async () => {
                  const known = (await ChatGPT.accounts()).find(a => a.label === label);
                  await ChatGPT.connect(known?.id ?? null, new AbortController().signal);
                  return (await ChatGPT.accounts()).find(a => a.active).label;
                })().then(done, error => done(String(error)));
            """, script_args=[client, label]), label)
        for client, label in (("oaiapp_second", "second@example.org"), ("oaiapp_fixture", "test@example.org")):
            use_account(client, label)
            before = sent()
            reply = self.say(m, session, "Hello, " + label)
            self.answer_question(m, False, "Share this conversation?", label)
            self.assertIn("chose not to share", reply()["error"]["message"])
            self.assertEqual(sent(), before)
            reply = self.say(m, session, "Hello, " + label)
            self.answer_question(m, True, "Share this conversation?", label)
            self.assertIn("result", reply(), label)
            self.assertIn("Hello, " + label, json.dumps(json.loads(sent())[-1]))
            self.assertEqual(m.execute_script(fixture + "return fixture.senders.at(-1)"), client)


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


def take_option(argv, name):
    """Pull `name VALUE` out of argv, wherever it sits, leaving the rest
    (including any plain unittest test names) untouched."""
    if name in argv:
        i = argv.index(name)
        return argv[i + 1], argv[:i] + argv[i + 2:]
    return None, argv


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(f"usage: {sys.argv[0]} <path to packaged app> [--output DIR] [--model PATH] [unittest args...]")
    UINext.app_src = Path(sys.argv[1])
    if not executable(UINext.app_src).is_file():
        sys.exit("expected a packaged Skink Gecko.app, or the Linux app folder")
    rest = sys.argv[2:]
    output_value, rest = take_option(rest, "--output")
    output = Path(output_value) if output_value else Path(__file__).resolve().parents[1] / "dist/e2e-results"
    model_value, rest = take_option(rest, "--model")
    UINext.model = Path(model_value).expanduser().resolve() if model_value else None
    output.mkdir(exist_ok=True, parents=True)
    UINext.output = output
    unittest.main(argv=["test_ui_next", *rest], verbosity=2)
