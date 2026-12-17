"""Run with the Firefox checkout's ./mach python (see README)."""

import argparse
import json
import os
import signal
import subprocess
import tempfile
import threading
import time
import unittest
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from marionette_driver.keys import Keys
from marionette_driver.marionette import Marionette

AGENT = 'const { SkinkAgent: agent } = ChromeUtils.importESModule("resource:///actors/SkinkAgent.sys.mjs");'
QUESTION = "What is six times seven?"


class Site(SimpleHTTPRequestHandler):
    """Serve loopback pages and stream a fixed reply only for the submitted question."""

    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path != "/auth":
            return super().do_GET()
        self.send_response(401)
        self.send_header("WWW-Authenticate", 'Basic realm="Test"')
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(b"<title>Unauthorized</title>")

    def do_POST(self):
        if self.path in ("/geo", "/done.html"):
            return self.do_GET()
        if self.path != "/v1/chat/completions":
            return self.send_error(404)
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if not any(m["role"] == "user" and QUESTION in str(m["content"]) for m in body["messages"]):
            return self.send_error(400)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for text, finish in [("The answer is ", None), ("42.", None), ("", "stop")]:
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
        self.url = f"http://127.0.0.1:{server.server_port}"
        self.launch()
        self.wait(self.window, "Skink window")
        self.addCleanup(self.screenshot)
        self.wait(
            lambda: self.js("return document.querySelector('[data-onboarding]')?.checkVisibility()"),
            "first launch onboarding",
            20,
        )

    def launch(self):
        profile = self.root / "profile"
        data = self.root / "goose"
        profile.mkdir()
        data.mkdir()
        app = self.root / "Skink Gecko.app"
        subprocess.run(["ditto", args.app.resolve(), app], check=True)
        prefs = {
            "marionette.port": 0,
            "skink.goose.dataRoot": str(data),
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
        }
        # macOS suspends native fullscreen transitions when the screen locks.
        if self._testMethodName == "test_fullscreen":
            env["MOZ_HEADLESS"] = "1"
        log = self.enterContext((args.output / f"{self._testMethodName}.log").open("w"))
        # Each copy owns its process group, including the bundled agent.
        self.app = subprocess.Popen(
            [app / "Contents/MacOS/skink", "--marionette", "--profile", profile, "--no-remote"],
            env=env,
            stdout=log,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        self.addCleanup(self.stop)
        active_port = profile / "MarionetteActivePort"
        self.wait(lambda: active_port.exists() and active_port.read_text().isdigit(), "Marionette port", 30)
        self.m = Marionette(host="127.0.0.1", port=int(active_port.read_text()), socket_timeout=30)
        # The app has a skink:app window, not a Firefox tab for WebDriver to select.
        self.m.start_session(capabilities={"moz:windowless": True})
        self.addCleanup(self.m.delete_session, send_request=False)
        self.m.set_context(self.m.CONTEXT_CHROME)

    def stop(self):
        try:
            os.killpg(self.app.pid, signal.SIGTERM)
            self.app.wait(timeout=8)
        except subprocess.TimeoutExpired:
            os.killpg(self.app.pid, signal.SIGKILL)
            self.app.wait()
        except ProcessLookupError:
            self.app.wait()

    def window(self):
        for handle in self.m.chrome_window_handles:
            self.m.switch_to_window(handle)
            if self.js("return document.documentElement.getAttribute('windowtype')") == "skink:app":
                return True

    def js(self, code, *values):
        return self.m.execute_script(code, script_args=list(values))

    def wait(self, condition, label, timeout=7):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if self.app.poll() is not None:
                self.fail(f"Skink exited with {self.app.returncode} while waiting for {label}")
            if condition():
                return
            time.sleep(0.1)
        self.fail(f"Timed out waiting for {label}. See {args.output / self._testMethodName}.*")

    def wait_js(self, label, code, *values):
        self.wait(lambda: self.js(code, *values), label)

    def screenshot(self):
        (args.output / f"{self._testMethodName}.png").write_bytes(
            self.m.screenshot(format="binary", full=False)
        )

    def test_chat(self):
        result = self.m.execute_async_script(
            AGENT
            + """
            const [url, done] = arguments;
            agent.goose.useGateway({displayName: 'Local Test', apiUrl: url + '/v1',
                apiKey: 'fixture', models: ['fixture'], model: 'fixture'})
                .then(() => done('ready'), err => done(String(err)));
        """,
            script_args=[self.url],
        )
        self.assertEqual(result, "ready")
        field = self.js(
            "return document.querySelector('#chat moz-input-text').shadowRoot.querySelector('input')"
        )
        self.js("arguments[0].focus()", field)
        field.send_keys(QUESTION)
        field.send_keys(Keys.ENTER)
        self.wait_js(
            "completed chat reply",
            """
            return document.querySelector('#chat .log').innerText.includes('The answer is 42.')
                && !!document.querySelector('[data-l10n-id=skink-chat-send]');
        """,
        )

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
        self.js("""
            const {event} = ChromeUtils.importESModule('chrome://remote/content/shared/webdriver/Event.sys.mjs');
            event.sendSingleKey({key:'f',code:'KeyF',location:0,printable:true,metaKey:true},window);
        """)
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
            "return document.querySelector('#chat .log').innerText.includes('Downloaded note.txt')",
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
            return document.querySelector('#chat .log').innerText.includes('Skink reloaded it')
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

    def accept_dialog(self, cancel=False):
        self.wait_js(
            "dialog",
            """
            const dlg = [...Services.wm.getEnumerator(null)]
                .map(w => w.document.getElementById('commonDialog')).find(Boolean);
            if (!dlg?.acceptDialog) return false;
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
    args, tests = parser.parse_known_args()
    if not (args.app / "Contents/MacOS/skink").is_file():
        parser.error("expected a packaged Skink Gecko.app")
    args.output.mkdir(exist_ok=True, parents=True)
    unittest.main(argv=["e2e", *tests], verbosity=2)
