"""Can a page go on when Skink's window is closed? A trial, not a test of the app.

Run with the Firefox checkout's ./mach python, or any Python with marionette_driver.
The pages are watched from the server they post to, never from Firefox."""

import argparse
import json
import math
import os
import queue
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from marionette_driver.marionette import Marionette

HERE = Path(__file__).resolve().parent
MAC, WINDOWS = sys.platform == "darwin", sys.platform == "win32"
WORDS = "half a form"

FIRST = "<!doctype html><meta charset=utf-8><title>First</title><h1>The page before</h1>"
PAGE = """<!doctype html><meta charset=utf-8><title>Counter</title><h1>Counter</h1>
<p>Count <output id=n>0</output></p>
<label>Name <input id=who type=text></label> <label>Notes <textarea id=notes></textarea></label>
<button id=press>Press me</button>SOUND
<script>
const id = Math.random().toString(36).slice(2), name = location.pathname.split("/").pop();
let n = 0, pressed = 0, frames = 0;
const sound = document.querySelector("audio");
if (sound) { sound.volume = 1; sound.play().catch(e => sound.dataset.error = e.name); }
const post = why => fetch("/beat", { method: "POST", body: JSON.stringify({ why, id, name, n, pressed, frames,
  hidden: document.hidden, who: who.value, notes: notes.value,
  sound: sound && { at: sound.currentTime, loops: sound.dataset.loops | 0, paused: sound.paused, error: sound.dataset.error } }) });
press.onclick = e => { pressed++; post(e.isTrusted ? "press" : "fake press"); };
(function frame() { frames++; requestAnimationFrame(frame); })();
setInterval(() => { document.getElementById("n").value = ++n; post("beat"); }, 1000);
post("load");
</script>"""


def tone(seconds=600, rate=8000):
    data = b"".join(struct.pack("<h", int(9000 * math.sin(2 * math.pi * 440 * i / rate))) for i in range(rate)) * seconds
    return b"RIFF" + struct.pack("<I", 36 + len(data)) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 1, rate, rate * 2, 2, 16) + b"data" + struct.pack("<I", len(data)) + data


class Witness(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self):
        super().__init__(("127.0.0.1", 0), Handler)
        self.beats, self.loads, self.jobs, self.answers, self.tone = [], [], queue.Queue(), {}, tone()
        self.origin = f"http://127.0.0.1:{self.server_port}"
        threading.Thread(target=self.serve_forever, daemon=True).start()

    def handle_error(self, *args):
        pass  # the app went away in the middle of a request

    def of(self, name, since=0, until=None):
        return [b for b in list(self.beats) if b["name"] == name and since <= b["t"] <= (until or time.time())]


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def reply(self, body=b"{}", kind="application/json", status=200, extra={}):
        self.send_response(status)
        for key, value in {"Content-Type": kind, "Content-Length": len(body), "Cache-Control": "no-store", **extra}.items():
            self.send_header(key, str(value))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/tone.wav":
            data, wanted = self.server.tone, self.headers.get("Range")
            if not wanted:
                return self.reply(data, "audio/wav", extra={"Accept-Ranges": "bytes"})
            start, end = wanted.removeprefix("bytes=").split("-")
            start, end = int(start), min(int(end or len(data)), len(data) - 1)
            return self.reply(data[start:end + 1], "audio/wav", 206, {"Content-Range": f"bytes {start}-{end}/{len(data)}"})
        if self.path.startswith("/first/"):
            self.server.loads.append((time.time(), self.path))
            return self.reply(FIRST.encode(), "text/html")
        if self.path.startswith("/page/"):
            self.server.loads.append((time.time(), self.path))
            sound = '<audio src="/tone.wav" loop></audio>' if "sound" in self.path else ""
            return self.reply(PAGE.replace("SOUND", sound).encode(), "text/html")
        self.reply(b"", "text/plain", 404)

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        if self.path == "/beat":
            self.server.beats.append({"t": time.time(), **json.loads(body)})
        elif self.path == "/job":
            try:
                return self.reply(json.dumps(self.server.jobs.get(timeout=5)).encode())
            except queue.Empty:
                pass
        elif self.path.startswith("/done/"):
            self.server.answers[self.path.rsplit("/", 1)[1]].put(json.loads(body or b"{}"))
        self.reply()


class App:
    def __init__(self, binary, root, server, headless, prefs={}):
        self.server, self.root = server, root
        profile, data = root / "profile", root / "goose"
        profile.mkdir(), data.mkdir()
        prefs = {
            "marionette.port": 0, "skink.goose.dataRoot": str(data), "skink.ui.next": True, "skink.agent.model": "",
            "browser.crashReports.unsubmittedCheck.enabled": False, "toolkit.crashreporter.enabled": False,
            "app.update.disabledForTesting": True, "media.autoplay.default": 0, "media.autoplay.blocking_policy": 0,
            "media.volume_scale": "0.0",  # plays, and makes no sound
            **prefs,
        }
        (profile / "user.js").write_text("".join(f"user_pref({json.dumps(k)}, {json.dumps(v)});\n" for k, v in prefs.items()))
        env = {"HOME": str(root), "PATH": "/usr/bin:/bin", "TMPDIR": str(root), "GOOSE_DISABLE_KEYRING": "1",
               "GOOSE_PATH_ROOT": str(data), "MOZ_REMOTE_ALLOW_SYSTEM_ACCESS": "1", "MOZ_CRASHREPORTER_DISABLE": "1",
               "SKINK_TEST_SEARCH_URL": "http://127.0.0.1:9/search"}
        for key in ("DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR", "LANG"):
            if os.environ.get(key):
                env[key] = os.environ[key]
        command = [str(binary), "--marionette", "--profile", str(profile), "--no-remote"]
        if headless:
            env["MOZ_HEADLESS"] = "1"
        if WINDOWS:
            env = {**os.environ, **env, "PATH": os.environ["SystemRoot"] + r"\System32", "USERPROFILE": str(root), "TEMP": str(root), "TMP": str(root)}
            command.append("--wait-for-browser")
        self.log = (root / "app.log").open("w")
        self.proc = subprocess.Popen(command, env=env, stdout=self.log, stderr=subprocess.STDOUT, start_new_session=True)
        port = profile / "MarionetteActivePort"
        for _ in range(900):
            if self.proc.poll() is not None:
                raise RuntimeError(f"Skink exited with {self.proc.returncode}")
            if port.exists() and port.read_text().isdigit():
                break
            time.sleep(0.1)
        else:
            raise RuntimeError("Marionette never answered")
        m = self.m = Marionette(host="127.0.0.1", port=int(port.read_text()), socket_timeout=30)
        m.start_session(capabilities={"moz:windowless": True})
        m.set_context(m.CONTEXT_CHROME)
        for _ in range(300):
            try:
                found = False
                for handle in m.chrome_window_handles:
                    m.switch_to_window(handle)
                    if m.execute_script("return document.documentElement?.getAttribute('windowtype') === 'skink:app' && document.readyState === 'complete' && !!window.browserDOMWindow"):
                        found = True
                        break
                if found:
                    break
            except Exception:  # a window closed between the two calls
                pass
            time.sleep(0.1)
        else:
            raise RuntimeError("No Skink window")
        m.execute_script("""
            const box = Cu.Sandbox(Services.scriptSecurityManager.getSystemPrincipal(),
              { wantGlobalProperties: ["fetch", "ChromeUtils"], sandboxName: "hold" });
            box.ORIGIN = arguments[0];
            ChromeUtils.importESModule("resource:///actors/SkinkAgent.sys.mjs").SkinkAgent.trialHold = box;
            Cu.evalInSandbox(arguments[1], box, null, "chrome://browser/content/hold.js", 1);
        """, script_args=(server.origin, (HERE / "hold.js").read_text()))

    def js(self, code, timeout=60):
        key = uuid.uuid4().hex
        self.server.answers[key] = answers = queue.Queue()
        self.server.jobs.put({"id": key, "code": code})
        try:
            answer = answers.get(timeout=timeout)
        except queue.Empty:
            raise RuntimeError(f"No answer from the app (exit code {self.proc.poll()}): {code[:80]}")
        if "error" in answer:
            raise RuntimeError(answer["error"])
        return answer.get("value")

    def alive(self):
        return self.proc.poll() is None

    def stop(self):
        if self.alive():
            if WINDOWS:
                subprocess.run(["taskkill", "/F", "/T", "/PID", str(self.proc.pid)], capture_output=True)
            else:
                try:
                    os.killpg(self.proc.pid, signal.SIGTERM)
                    self.proc.wait(10)
                except subprocess.TimeoutExpired:
                    os.killpg(self.proc.pid, signal.SIGKILL)
        self.proc.wait(20)
        self.log.close()


def ran(server, name, start, end):
    """From the server's side: how the page ran between two moments."""
    beats = [b for b in server.of(name, start, end) if b["why"] == "beat"]
    times = [start, *(b["t"] for b in beats), end]
    sounds = [b["sound"] for b in beats if b["sound"]]
    return {"seconds": round(end - start, 1), "beats": len(beats), "longest_gap": round(max(b - a for a, b in zip(times, times[1:])), 2),
            "ids": sorted({b["id"] for b in beats}), "counted": beats[-1]["n"] - beats[0]["n"] if beats else 0,
            "hidden": sorted({b["hidden"] for b in beats}), "frames": beats[-1]["frames"] - beats[0]["frames"] if beats else 0,
            **({"sound_moved": round(sounds[-1]["at"] - sounds[0]["at"], 1), "sound_paused": any(s["paused"] for s in sounds)} if sounds else {})}


def case(binary, root, way, names, hold, idle, headless=True, screen=None, keys=False, reset=False):
    """One launch. `screen` sees the system's own windows, and closes Skink's as a person does."""
    server, out = Witness(), {"way": way, "pages": names}
    app = App(binary, root, server, headless)
    outside = None
    try:
        js = app.js
        if screen:
            screen.js = js
            screen.watch(app.proc.pid)
            outside = screen.look
            time.sleep(2)
            was = len(screen.changes)
            js("return flash(60)")
            time.sleep(1)
            out["flash_seen"] = screen.changes[was:]
        out["version"] = js("return [Services.appinfo.version, Services.appinfo.appBuildID, Services.appinfo.OS]")
        for name in names:
            js(f"return open({name!r}, '{server.origin}/first/{name}', '{server.origin}/page/{name}')")
            typed = js(f"return step({name!r}, 'Name', {{ do: 'type', text: {WORDS!r} }})")
            assert typed["ok"], typed
        out["tools_before"] = {name: js(f"return useTools({name!r})") for name in names}
        if way == "T":  # the same wait, in the background of a window that's open
            js(f"pages.get({names[0]!r}).docShellIsActive = false")
            time.sleep(hold)
            out["tools_open_after_a_wait"] = js(f"return useTools({names[0]!r})")
            js(f"pages.get({names[0]!r}).docShellIsActive = true")
        js(f"hold({way!r})")
        time.sleep(3)
        before = {name: server.of(name)[-1] for name in names}
        assert all(b["who"] == WORDS for b in before.values()), before
        out["before"] = {name: js(f"return state({name!r})") for name in names}
        time.sleep(idle)
        out["memory_open"] = js("return memory()")
        out["windows_open"] = js("return windows()")
        if outside:
            out["outside_open"] = outside("open", True)
        start = time.time()
        if screen:
            out["closed_by"] = screen.close(keys)
        else:
            js("setTimeout(pretendClose, 0)")
        time.sleep(4)
        closed = time.time()
        out["alive"] = app.alive()
        if app.alive():
            out["windows_closed"] = js("return windows()")
            out["held"] = {name: js(f"return state({name!r})") for name in names}
        if outside:
            out["outside_closed"] = outside("closed", False)
        time.sleep(hold)
        end = time.time()
        out["ran"] = {name: ran(server, name, closed, end) for name in names}
        out["around_the_close"] = {name: ran(server, name, start, closed) for name in names}
        out["alive_after"] = app.alive()
        if not app.alive():
            out["exit"] = app.proc.returncode
            return out
        out["memory_closed"] = js("return memory()")
        out["tools"] = {}
        for name in names:
            try:
                used = js(f"return useTools({name!r})")
                seen = [b for b in server.of(name, end) if b["why"] == "press"]
                out["tools"][name] = {**used, "server_saw": len(seen), "same_page": [b["id"] == before[name]["id"] for b in seen]}
            except RuntimeError as error:
                out["tools"][name] = {"error": str(error)[:300]}
        if outside:
            out["outside_still_closed"] = outside("still-closed", False)
        if way != "T":
            if screen:
                out["changes_while_closed"] = [c for c in screen.changes if c["t"] > closed]
            js(f"return back({way!r}, {str(reset).lower()})")
            time.sleep(3)
            if outside:
                out["outside_back"] = outside("back", True)
            if MAC and screen:
                try:
                    out["own_picture"] = js(f"return ownPicture({str(screen.place) + '-own.png'!r})")
                except RuntimeError as error:
                    out["own_picture"] = str(error)[:300]
            out["windows_back"] = js("return windows()")
            out["after"] = {}
            for name in names:
                shown = [b for b in server.of(name, time.time() - 2.5) if b["why"] == "beat"]
                beat, state = server.of(name)[-1], js(f"return state({name!r})")
                was = time.time()
                js(f"pages.get({name!r}).goBack(false)")
                time.sleep(2)
                went = js(f"return state({name!r})")
                out["after"][name] = {"fresh": time.time() - beat["t"] < 6, "same_page": beat["id"] == before[name]["id"], "form": beat["who"],
                                      "hidden": beat["hidden"], "frames": shown[-1]["frames"] - shown[0]["frames"] if shown else None,
                                      "state": state, "back_went_to": went["url"], "back_loaded": [p for t, p in server.loads if t >= was]}
        out["closes"], out["log"] = js("return [closes, log]")
        return out
    except Exception as error:
        out["failed"] = str(error)[:1500]
        try:
            out["log"] = app.js("return log", 5)
        except Exception:
            pass
        return out
    finally:
        if screen:
            out["changes"] = screen.changes
            screen.stop()
        app.stop()
        server.shutdown()


CASES = {"one": ["counter"], "sound": ["sound"], "two": ["left", "right"]}


def main():
    args = argparse.ArgumentParser()
    args.add_argument("binary", type=Path)
    args.add_argument("output", type=Path)
    args.add_argument("--runs", default="T:one,H:one,N:one,H:sound,N:sound,H:two,N:two")
    args.add_argument("--hold", type=float, default=65)
    args.add_argument("--idle", type=float, default=20)
    args.add_argument("--root", type=Path)
    args.add_argument("--screen", action="store_true", help="a real window, on a screen nobody is using")
    args = args.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    for run in args.runs.split(","):
        way, pages, *how = run.split(":")
        root = Path(tempfile.mkdtemp(prefix="hold-", dir=args.root)).resolve()
        try:
            name = run.replace(":", "-")
            screen = None
            if args.screen:
                import screens
                screen = screens.Screen(args.output / name)
            result = case(args.binary, root, way, CASES[pages], 300 if "long" in how else args.hold, args.idle, not args.screen, screen, "keys" in how, "reset" in how)
        except Exception as error:
            result = {"way": way, "pages": pages, "failed": str(error)}
        (args.output / f"{name}.json").write_text(json.dumps(result, indent=1))
        shutil.copy(root / "app.log", args.output / f"{name}.log")
        shutil.rmtree(root, ignore_errors=True)
        print(run, json.dumps(result), flush=True)


if __name__ == "__main__":
    main()
