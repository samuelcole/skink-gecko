"""Rendered check for the new UI's own bundle (skink.ui.next).

Starts a fresh copy of the packaged app, headless, each test with its own
profile, skink.goose.dataRoot and Marionette port (never the maintainer's own
app or profile; see AGENTS.md's "Rendered checks" section). Three checks:

- test_pref_on_loads_the_new_shell_and_completes_the_in_process_config_round_trip:
  the skink:app window is the new shell, it reaches `data-ready="true"`, and
  the in-process config round trip (SkinkUIHost.sys.mjs -> computeSkinkConfig())
  actually ran, with the host refusing every other caller and every action
  beyond "config".
- test_pref_off_loads_the_old_skink_xhtml: with the pref off (the default),
  nothing changed — the window is still the old skink.xhtml, and the host
  refuses it outright.
- test_pref_on_page_pane_and_overlays_stack_over_it: the shell hosts a web
  page as its own remote pane beside the chat (SKK-438), a chrome-level
  overlay (dialog, popover, dropdown, toast, tooltip) actually paints over
  that pane (checked by decoding screenshot pixels, not just comparing
  rects), a page's own popups (target="_blank", window.open()) open as
  panes in this window rather than a new Firefox window, and a popup pane
  closes via window.close().

Run with the Firefox checkout's ./mach python, from a build slot, with
absolute paths:

  scripts/slot.sh run -- ./mach python "$PWD/scripts/test_ui_next.py" \\
      "<path>/Skink Gecko.app" [--output DIR] [unittest args...]
"""

import json
import os
import signal
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import zlib
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from marionette_driver.marionette import Marionette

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


class UINext(unittest.TestCase):
    app_src: Path
    output: Path

    def run_app(self, ui_next: bool) -> Marionette:
        root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        app = root / APP_NAME
        subprocess.run(
            ["ditto", str(self.app_src.resolve()), str(app)] if MAC else ["cp", "-a", str(self.app_src.resolve()), str(app)],
            check=True,
        )
        profile = root / "profile"
        profile.mkdir()
        data = root / "goose"
        data.mkdir()
        prefs = {
            "marionette.port": 0,
            "skink.goose.dataRoot": str(data),
            "skink.ui.next": ui_next,
            # No provider chosen ("--setup"): this check never needs a live
            # agent, and must not hang waiting for one.
            "skink.agent.model": "",
            "browser.crashReports.onDemand": False,
            "browser.crashReports.unsubmittedCheck.enabled": False,
            "browser.crashReports.cleanupCheck.enabled": False,
            "toolkit.crashreporter.enabled": False,
            # AGENTS.md pitfall: Firefox blocks window.open while a page is
            # still loading. Harmless for the other checks in this file.
            "dom.disable_open_during_load": False,
        }
        (profile / "user.js").write_text(
            "".join(f'user_pref("{key}", {json.dumps(value)});\n' for key, value in prefs.items())
        )
        env = {
            "HOME": str(root),
            "PATH": "/usr/bin:/bin",
            "TMPDIR": str(root),
            "GOOSE_DISABLE_KEYRING": "1",
            "GOOSE_PATH_ROOT": str(data),
            "MOZ_REMOTE_ALLOW_SYSTEM_ACCESS": "1",
            "MOZ_CRASHREPORTER_DISABLE": "1",
            "MOZ_HEADLESS": "1",
        }
        log = self.enterContext((self.output / f"{self._testMethodName}.log").open("a"))
        proc = subprocess.Popen(
            [executable(app), "--marionette", "--profile", profile, "--no-remote"],
            env=env,
            stdout=log,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        self.addCleanup(self.stop, proc)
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
        # The host serves only this document, and only "config".
        probe = m.execute_async_script("""
            const [done] = arguments;
            const { connect } = ChromeUtils.importESModule("resource:///actors/SkinkUIHost.sys.mjs");
            const outcome = f => { try { f(); return "connected"; } catch (e) { return "refused: " + e.message; } };
            const other = outcome(() => connect(Services.appShell.hiddenDOMWindow));
            const host = connect(window);
            host.request("permissions.load", []).then(
              () => done({other, unsupported: "served"}),
              e => done({other, unsupported: "rejected: " + e.message}));
        """)
        self.assertTrue(probe["other"].startswith("refused"), f"another chrome window got a host: {probe}")
        self.assertTrue(probe["unsupported"].startswith("rejected"), f"the host served an action beyond config: {probe}")
        self.assertFalse(
            m.execute_script("return document.documentElement.dataset.localMemory === 'true'"),
            "the shell has no memory service, so config must report localMemory off",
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

    def test_pref_on_page_pane_and_overlays_stack_over_it(self):
        """SKK-438: the new shell hosts a web page as a remote pane beside the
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
            "<body><h1 style='font:48px system-ui;color:#fff'>SKK-438 pane page</h1>"
            "<a id='blank-link' href='popup.html' target='_blank'>open blank</a>"
            "<button id='open-button' onclick=\"window.open('popup2.html?via=open','_blank')\">open via window.open</button>"
            "<script>let n=0;function tick(){n++;document.title='pane '+n;requestAnimationFrame(tick);}requestAnimationFrame(tick);</script>"
            "</body></html>"
        )
        (page_dir / "popup.html").write_text(
            "<!doctype html><html><head><meta charset='utf-8'><title>popup page</title>"
            "<style>html,body{margin:0;height:100%;background:#33ccff}</style></head>"
            "<body><h1 style='font:36px system-ui;color:#000'>SKK-438 popup page</h1>"
            "<button id='close-button' onclick='window.close()'>close</button></body></html>"
        )
        (page_dir / "popup2.html").write_text(
            "<!doctype html><html><head><meta charset='utf-8'><title>popup2 page</title></head>"
            "<body>SKK-438 popup2 page</body></html>"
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


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(f"usage: {sys.argv[0]} <path to packaged app> [--output DIR] [unittest args...]")
    UINext.app_src = Path(sys.argv[1])
    if not executable(UINext.app_src).is_file():
        sys.exit("expected a packaged Skink Gecko.app, or the Linux app folder")
    rest = sys.argv[2:]
    output = Path(__file__).resolve().parents[1] / "dist/e2e-results"
    if rest[:1] == ["--output"]:
        output = Path(rest[1])
        rest = rest[2:]
    output.mkdir(exist_ok=True, parents=True)
    UINext.output = output
    unittest.main(argv=["test_ui_next", *rest], verbosity=2)
