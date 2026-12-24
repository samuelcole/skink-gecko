"""Rendered check for the right-click menu on pages in the new UI (skink.ui.next).

Same app, helpers and arguments as test_ui_next.py; needs no model. Each check
picks items and looks at what they did, not only at the menu:

- test_the_page_and_its_links: back, forward, reload, copy a link, copy the
  selected words, in a frame from another site too, and nothing to press that
  can't do anything.
- test_a_field: cut, copy, paste, select all, a spelling suggestion, and a
  password that can't be copied.
- test_a_picture: it's saved to the download folder, and copied. A page can't
  have one of the person's own files saved as one.
- test_a_page_with_its_own_menu: Skink's stays away. The keyboard's menu key
  opens it elsewhere, and it closes when another page comes to the front.
"""

import base64
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from marionette_driver.marionette import Marionette

from test_ui_next import MAC, UINext, executable, take_option

STYLE = b"<!doctype html><meta charset=utf-8><style>body{font:16px sans-serif;margin:20px}body>*{display:block;margin:0 0 20px}</style>"
PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
PAGES = {
    "/first": STYLE + b"<title>first</title><p id=words>Some words to copy.</p><a id=link href='/second?a=1&amp;b=2'>The second page</a>",
    "/second": STYLE + b"<title>second</title><p id=words>The second page.</p>",
    "/field": STYLE + b"""<title>field</title><input id=text value="alpha beta" spellcheck=false>
        <textarea id=wrong lang=en spellcheck=true rows=2 cols=30>teh</textarea><input id=secret type=password value=hunter2>
        <input id=fixed readonly value="can't change">""",
    "/picture": STYLE + b"<title>picture</title><img id=image src='/dot.png' width=120 height=80>",
    "/file": STYLE + b"<title>file</title><img id=image src='file:///etc/hosts' alt='A picture that is a file' width=120 height=80>",
    "/note": STYLE + b"<title>note</title><div id=note contenteditable spellcheck=false>a note</div>",
    "/inside": STYLE + b"""<title>inside</title><style>body{margin:0}</style><p id=words>Words in a frame.</p>
        <script>getSelection().selectAllChildren(document.getElementById("words"))</script>""",
    "/outside": STYLE + b"""<title>outside</title><iframe id=frame width=300 height=100></iframe>
        <script>document.getElementById("frame").src = location.href.replace("127.0.0.1", "localhost").replace("outside", "inside")</script>""",
    "/own": STYLE + b"<title>own</title><p id=words>Its own menu.</p><script>oncontextmenu=e=>{e.preventDefault();document.title='mine'}</script>",
}


class UIMenu(UINext):
    def serve(self) -> str:
        loads = self.loads = []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                path = self.path.split("?")[0]
                loads.append(path)
                body = PNG if path == "/dot.png" else PAGES.get(path)
                self.send_response(200 if body else 404)
                self.send_header("Content-Type", "image/png" if path == "/dot.png" else "text/html")
                self.send_header("Content-Length", str(len(body or b"")))
                self.end_headers()
                self.wfile.write(body or b"")

        server = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Handler))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        self.site = f"http://127.0.0.1:{server.server_port}"
        return self.site

    def start(self, url: str, **prefs) -> Marionette:
        m = self.run_app(ui_next=True, url=url, extra_prefs=prefs)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.arrived(m, url)
        return m

    def arrived(self, m: Marionette, url: str) -> None:
        self.wait(lambda: m.execute_script("""
            const b = window.skinkPaneHost.selected();
            return b?.currentURI.spec === arguments[0] && !b.webProgress.isLoadingDocument && !!b.contentTitle;
        """, script_args=[url]), url)

    def in_page(self, m: Marionette, code: str, *values):
        tab = m.execute_script("return String(window.skinkPaneHost.selected().browserId)")
        return self.ui_in_pane(m, tab, code, *values)

    def go(self, m: Marionette, url: str) -> None:
        m.execute_script("""window.skinkPaneHost.selected().fixupAndLoadURIString(arguments[0],
            {triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({})})""", script_args=[url])
        self.arrived(m, url)

    def mouse(self, m: Marionette, selector: str, button: int, *types: str) -> None:
        """Real mouse events near the start of something in the page."""
        x, y = self.in_page(m, """
            const r = document.querySelector(arguments[0]).getBoundingClientRect();
            return [r.x + 14, r.y + Math.min(12, r.height / 2)];""", selector)
        m.execute_script("""
            const [dx, dy, button, types] = arguments;
            const {x, y} = window.skinkPaneHost.selected().getBoundingClientRect();
            for (const type of types)
              window.synthesizeMouseEvent(type, x + dx, y + dy, {button, clickCount: 1}, {});
        """, script_args=[x, y, button, list(types)])

    def items(self, m: Marionette):
        """The open menu: the items that can be pressed, and those that can't. None when it's closed."""
        return m.execute_script("""
            const popup = document.getElementById("contentAreaContextMenu");
            if (popup?.state !== "open") return null;
            const items = [...popup.querySelectorAll("menuitem")].filter(i => i.getBoundingClientRect().height);
            const named = off => items.filter(i => i.disabled === off).map(i => i.label);
            return [named(false), named(true)];
        """)

    def frame_menu(self, m: Marionette, selector: str) -> None:
        """Right-click in the page's first frame, from its own process: a made-up
        event sent through the window goes to the page around it instead."""
        error = m.execute_async_script("""
            const [selector, done] = arguments;
            window.skinkPaneHost.selected().browsingContext.children[0].currentWindowGlobal
              .getActor("MarionetteCommands").executeScript(`
                const r = document.querySelector(arguments[0]).getBoundingClientRect();
                for (const type of ["mousemove", "mousedown", "contextmenu", "mouseup"])
                  window.synthesizeMouseEvent(type, r.x + 14, r.y + r.height / 2, {button: 2, clickCount: 1}, {});
              `, [selector], {sandboxName: "system", newSandbox: true, timeout: 5000})
              .then(() => done(null), e => done(String(e)));
        """, script_args=[selector])
        self.assertIsNone(error)

    def menu(self, m: Marionette, selector: str, frame: bool = False):
        if frame:
            self.frame_menu(m, selector)
        else:
            self.mouse(m, selector, 2, "mousemove", "mousedown", "contextmenu", "mouseup")
        self.wait(lambda: self.items(m) is not None, f"the menu on {selector}")
        return self.items(m)

    def has(self, m: Marionette, selector: str, expected: list) -> None:
        """Right-click, and the menu comes to say this: what works there arrives just after it opens."""
        self.menu(m, selector)
        deadline = time.monotonic() + 5
        while self.items(m) != expected and time.monotonic() < deadline:
            time.sleep(0.1)
        self.assertEqual(self.items(m), expected)

    def close(self, m: Marionette) -> None:
        m.execute_script("document.getElementById('contentAreaContextMenu').hidePopup()")
        self.wait(lambda: self.items(m) is None, "the menu to close")

    def pick(self, m: Marionette, selector: str, label: str, frame: bool = False) -> None:
        """Right-click, then the item."""
        self.menu(m, selector, frame)
        self.wait(lambda: label in self.items(m)[0], f"{label!r} to press", 5)
        m.execute_script("""
            const popup = document.getElementById("contentAreaContextMenu");
            popup.activateItem([...popup.querySelectorAll("menuitem")].find(i => i.label === arguments[0]));
        """, script_args=[label])
        self.wait(lambda: self.items(m) is None, "the menu to close")

    def clipboard(self, m: Marionette, kind: str = "text/plain"):
        return m.execute_script("""
            const [kind] = arguments;
            const board = Services.clipboard;
            if (!board.hasDataMatchingFlavors([kind], board.kGlobalClipboard)) return null;
            if (kind !== "text/plain") return true;
            const t = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
            t.init(null);
            t.addDataFlavor(kind);
            board.getData(t, board.kGlobalClipboard);
            const data = {};
            t.getTransferData(kind, data);
            return data.value.QueryInterface(Ci.nsISupportsString).data;
        """, script_args=[kind])

    def copied(self, m: Marionette, text: str) -> None:
        self.wait(lambda: self.clipboard(m) == text, f"{text!r} on the clipboard, not {self.clipboard(m)!r}")

    def test_the_page_and_its_links(self):
        site = self.serve()
        m = self.start(site + "/first")
        # A right-click selects the word under it on a Mac, as everywhere there.
        copy = ["Copy"] if MAC else []
        self.has(m, "#words", [[*copy, "Reload"], ["Back", "Forward"]])
        self.close(m)
        self.has(m, "#link", [["Copy link", *copy, "Reload"], ["Back", "Forward"]])
        self.screenshot(m, "menu-link")
        self.close(m)
        self.pick(m, "#link", "Copy link")
        self.copied(m, site + "/second?a=1&b=2")
        self.in_page(m, "getSelection().selectAllChildren(document.getElementById('words'))")
        self.pick(m, "#words", "Copy")
        self.copied(m, "Some words to copy.")

        self.go(m, site + "/second")
        self.has(m, "#words", [[*copy, "Back", "Reload"], ["Forward"]])
        self.close(m)
        self.pick(m, "#words", "Back")
        self.arrived(m, site + "/first")
        self.pick(m, "#words", "Forward")
        self.arrived(m, site + "/second")
        before = self.loads.count("/second")
        self.pick(m, "#words", "Reload")
        self.wait(lambda: self.loads.count("/second") > before, "the page to load again")

        # A frame from another site, in its own process.
        self.go(m, site + "/outside")
        self.wait(lambda: "/inside" in self.loads, "the frame")
        self.pick(m, "#words", "Copy", frame=True)
        self.copied(m, "Words in a frame.")

    def test_a_field(self):
        m = self.start(self.serve() + "/field")
        value = lambda field: self.in_page(m, "return document.querySelector(arguments[0]).value", field)
        self.mouse(m, "#text", 0, "mousemove", "mousedown", "mouseup")
        self.pick(m, "#text", "Select all")
        self.wait(lambda: self.in_page(m, """
            const f = document.getElementById("text"); return f.selectionEnd - f.selectionStart;""") == 10, "all of it selected")
        self.pick(m, "#text", "Copy")
        self.copied(m, "alpha beta")
        self.pick(m, "#text", "Cut")
        self.wait(lambda: value("#text") == "", "the field to empty")
        self.pick(m, "#text", "Paste")
        self.wait(lambda: value("#text") == "alpha beta", "the words back")

        self.mouse(m, "#secret", 0, "mousemove", "mousedown", "mouseup")
        self.in_page(m, "document.getElementById('secret').select()")
        self.has(m, "#secret", [["Paste", "Select all", "Reload"], ["Cut", "Copy", "Back", "Forward"]])
        self.close(m)
        self.mouse(m, "#fixed", 0, "mousemove", "mousedown", "mouseup")
        self.has(m, "#fixed", [["Select all", "Reload"], ["Copy", "Back", "Forward"]])
        self.close(m)
        self.go(m, self.site + "/note")
        self.mouse(m, "#note", 0, "mousemove", "mousedown", "mouseup")
        self.pick(m, "#note", "Select all")
        self.pick(m, "#note", "Cut")
        self.wait(lambda: self.in_page(m, "return document.getElementById('note').textContent") == "", "the note to empty")
        self.copied(m, "a note")
        self.go(m, self.site + "/field")

        # The checker looks at a field once it has the keyboard.
        self.mouse(m, "#wrong", 0, "mousemove", "mousedown", "mouseup")
        def suggested():
            can, _ = self.menu(m, "#wrong")
            self.close(m)
            return "the" in can and "Add to dictionary" in can
        self.wait(suggested, "a suggestion for teh")
        self.menu(m, "#wrong")
        self.screenshot(m, "menu-spelling")
        self.close(m)
        self.pick(m, "#wrong", "the")
        self.wait(lambda: value("#wrong") == "the", "the word put right")

    def test_a_picture(self):
        site = self.serve()
        folder = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        m = self.start(site + "/picture", **{"browser.download.folderList": 2, "browser.download.dir": str(folder)})
        self.has(m, "#image", [["Copy image", "Save image", "Reload"], ["Back", "Forward"]])
        self.close(m)
        self.pick(m, "#image", "Save image")
        self.wait(lambda: (folder / "dot.png").exists() and (folder / "dot.png").read_bytes() == PNG, "the picture in the folder")
        self.wait(lambda: "dot.png downloaded to" in m.execute_script("return document.getElementById('notices').textContent"),
                  "the line about it")
        self.pick(m, "#image", "Copy image")
        self.wait(lambda: self.clipboard(m, "image/png"), "the picture on the clipboard")

        self.go(m, site + "/file")
        self.pick(m, "#image", "Save image")
        time.sleep(1)  # nothing says a save was refused
        self.assertEqual([p.name for p in folder.iterdir()], ["dot.png"])

    def test_a_page_with_its_own_menu(self):
        site = self.serve()
        m = self.start(site + "/own")
        self.mouse(m, "#words", 2, "mousemove", "mousedown", "contextmenu", "mouseup")
        self.wait(lambda: self.in_page(m, "return document.title") == "mine", "the page's own menu")
        self.assertIsNone(self.items(m))
        self.go(m, site + "/first")
        self.mouse(m, "#words", 0, "mousemove", "mousedown", "mouseup")
        # What the system sends for that key: a menu event with no button, for what has the keyboard.
        m.execute_script("window.synthesizeMouseEvent('contextmenu', 0, 0, {button: 0, clickCount: 0}, {})")
        self.wait(lambda: self.items(m) is not None, "the menu from the keyboard")
        self.assertEqual(self.items(m)[0][-2:], ["Back", "Reload"])
        m.execute_script("window.skinkPaneHost.open(arguments[0], {window: true})", script_args=[site + "/second"])
        self.arrived(m, site + "/second")
        self.assertIsNone(self.items(m), "the menu was about the page behind")

        # A page that goes away just before its menu opens gets none, and not the last one's.
        self.menu(m, "#words")
        self.close(m)
        state = m.execute_script("""
            const popup = document.getElementById("contentAreaContextMenu");
            window.skinkPaneHost.close(String(window.skinkPaneHost.selected().browserId));
            popup.openPopupAtScreen(100, 100, true);
            return [popup.state, popup.childElementCount];
        """)
        self.assertEqual(state, ["closed", 0])


def load_tests(loader, tests, pattern):
    """Only this file's checks, not the ones UINext has."""
    return unittest.TestSuite(UIMenu(name) for name in loader.getTestCaseNames(UIMenu) if name in UIMenu.__dict__)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(f"usage: {sys.argv[0]} <path to packaged app> [--output DIR] [unittest args...]")
    UIMenu.app_src = Path(sys.argv[1])
    if not executable(UIMenu.app_src).is_file():
        sys.exit("expected a packaged Skink Gecko.app, or the Linux app folder")
    output, rest = take_option(sys.argv[2:], "--output")
    UIMenu.output = Path(output) if output else Path(__file__).resolve().parents[1] / "dist/e2e-results"
    UIMenu.output.mkdir(exist_ok=True, parents=True)
    unittest.main(argv=["test_ui_menu", *rest], verbosity=2)
