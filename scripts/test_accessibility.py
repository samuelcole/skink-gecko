#!/usr/bin/env python3
"""Rendered check, Mac only: what another app's accessibility finds in a page
that Skink has read.

Skink reads a page through Firefox's accessibility tree, which it switches on
in the page's process alone. A screen reader or a password manager switches it
on in the main process, and must then find the page, whichever came first.

The "other app" here is Firefox's own Mac accessibility objects, asked from
inside the app: the same objects macOS hands to VoiceOver, but not through
macOS. Nothing on the Mac is switched on or changed, so VoiceOver itself is
still to be tried by hand.

    scripts/slot.sh tool -- ./mach python "$PWD"/scripts/test_accessibility.py "$app" --output "$(mktemp -d)"

Same app, helpers and arguments as test_ui_next.py; needs no model. The pages are
made up and served from this computer. Every result is also written to
results.jsonl in the output folder, and each Skink read to a file of its own.
"""

import json
import re
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from test_ui_next import UINext, executable, take_option

SECRETS = ("made-up-password", "made-up-shown-password", "made-up-fill")
FIELDS = ["code", "pass", "shown", "user"]

LOGIN = b"""<!doctype html><title>Test sign in</title><h1>Test sign in</h1>
<form><label>Email <input id=user type=email autocomplete=username></label>
<label>Password <input id=pass type=password autocomplete=current-password value=made-up-password></label>
<label>Code <input id=code autocomplete=one-time-code></label>
<label>Shown password <input id=shown type=password value=made-up-shown-password></label>
<button>Next</button></form>
<script>document.querySelector('#shown').type = 'text'; // as "Show password" does
window.seen = []; for (const type of ['input', 'change']) {
  addEventListener(type, e => seen.push([e.type, e.target.id, e.isTrusted]));
}</script>"""

# One frame from this page's own site, so in its process, and one from
# another site, in a process of its own.
FRAMES = b"""<!doctype html><title>Test frames</title><h1>Test frames</h1>
<label>Top <input id=user></label>
<iframe src=/inner></iframe><iframe src="http://localhost:PORT/outer"></iframe>"""
INNER = b"<!doctype html><title>Inner</title><label>Inner <input id=inner></label>"
OUTER = b"<!doctype html><title>Outer</title><label>Outer <input id=outer></label>"

ROWS = 40_000
BIG = (b"<!doctype html><title>Test long page</title><h1>Test long page</h1><label>Email <input id=user></label>"
       + b"".join(b'<p>Row %d <a href="#%d">link %d</a></p>' % (i, i, i) for i in range(ROWS)))

PAGES = {"/login": LOGIN, "/frames": FRAMES, "/inner": INNER, "/outer": OUTER, "/big": BIG}

# Runs in the window. BODY is the check's own lines; its value goes back.
#   shown()            the page on show
#   ask(name, data)    asks that page's Skink actor, as Skink does
#   content(script)    runs a script in that page's process, or with `frame`
#                      in the process of that frame of the page
#   look(want, fill, focus)
#                      what another app finds: the page's role and the ids of
#                      its text boxes. Waits until the boxes in `want` are
#                      there. Writes `fill` into the password box, and puts
#                      the keyboard in the box called `focus`.
PRELUDE = r"""
const args = [...arguments], done = args.pop();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const shown = () => window.skinkPaneHost.selected();
const actor = (name, frame) => (frame == null ? shown().browsingContext : shown().browsingContext.children[frame])
  .currentWindowGlobal.getActor(name);
const ask = (name, data = {}) => actor("SkinkPage").sendQuery(name, data);
const content = (script, values = [], frame) => actor("MarionetteCommands", frame)
  .executeScript(script, values, { sandboxName: "system", newSandbox: true, timeout: 25000 });
const look = async (want, fill, focus) => {
  const service = Cc["@mozilla.org/accessibilityService;1"].getService(Ci.nsIAccessibilityService);
  const get = (node, name) => { try { return node.getAttributeValue(name); } catch { return null; } };
  let root, fields;
  const walk = (node, depth) => {
    if (get(node, "AXRole") === "AXTextField") fields.set(get(node, "AXDOMIdentifier"), node);
    if (depth > 40) return;
    for (const child of get(node, "AXChildren") || []) {
      if (want.length && want.every(id => fields.has(id))) return; // a long page isn't walked to its end
      walk(child, depth + 1);
    }
  };
  for (const until = Date.now() + 8000; ;) {
    const web = service.getAccessibleFor(shown())?.firstChild;
    root = web ? web.nativeInterface.QueryInterface(Ci.nsIAccessibleMacInterface) : null;
    fields = new Map();
    if (root) walk(root, 0);
    if ((root && want.every(id => fields.has(id))) || Date.now() > until) break;
    await sleep(50);
  }
  const box = fields.get("pass");
  if (fill && box?.isAttributeSettable("AXValue")) {
    box.setAttributeValue("AXFocused", true);
    box.setAttributeValue("AXValue", fill);
  }
  if (focus) fields.get(focus).setAttributeValue("AXFocused", true);
  return { role: root ? get(root, "AXRole") : null, fields: [...fields.keys()].sort(), secure: box ? get(box, "AXSubrole") : null };
};
(async () => { BODY })().then(done, e => done({ error: String(e), stack: e.stack }));
"""

# In the page's process: the longest time its main thread didn't answer, and
# all its pauses over 50 ms together, over `ms`. A timer asks every millisecond.
PAUSES = """
const [ms] = arguments;
const { setInterval, clearInterval, setTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
return new Promise(resolve => {
  const now = () => ChromeUtils.now();
  let last = now(), longest = 0, busy = 0;
  const timer = setInterval(() => {
    const gap = now() - last;
    last += gap;
    if (gap > longest) longest = gap;
    if (gap > 50) busy += gap;
  }, 1);
  setTimeout(() => { clearInterval(timer); resolve({ longest: Math.round(longest), busy: Math.round(busy) }); }, ms);
});
"""

# Keeps accessibility on in the page's process, as a read under way does.
HOLD = """
const service = Components.classes["@mozilla.org/accessibilityService;1"].getService(Components.interfaces.nsIAccessibilityService);
Services.obs.addObserver({ service, observe() {}, QueryInterface: ChromeUtils.generateQI(["nsIObserver"]) }, "skink-test-hold");
return Services.appinfo.accessibilityEnabled;
"""
CONSUMERS = """
return Components.classes["@mozilla.org/accessibilityService;1"].getService(Components.interfaces.nsIAccessibilityService).getConsumers();
"""


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        body = PAGES.get(self.path.split("?")[0], b"<!doctype html><title>None</title>")
        body = body.replace(b"PORT", str(self.server.server_port).encode())
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


class Accessibility(UINext):
    def js(self, body: str, *args):
        result = self.m.execute_async_script(PRELUDE.replace("BODY", body), script_args=list(args))
        self.assertFalse(isinstance(result, dict) and "error" in result, result)
        return result

    def state(self) -> tuple:
        """Whether accessibility is on in the main process, and in the page's."""
        return (self.m.execute_script("return Services.appinfo.accessibilityEnabled"),
                self.js("return content('return Services.appinfo.accessibilityEnabled')"))

    def note(self, what: str, **result) -> None:
        line = json.dumps({"test": self._testMethodName, "what": what, **result})
        print(line, flush=True)
        with (self.output / "results.jsonl").open("a") as out:
            out.write(line + "\n")

    def open(self, path: str, title: str, host: str = "127.0.0.1") -> None:
        self.js("await window.skinkPaneHost.open(args[0], { window: true })", f"http://{host}:{self.port}{path}")
        self.wait(lambda: self.m.execute_script("return window.skinkPaneHost.selected()?.contentTitle") == title,
                  f"the {title} page", timeout=60)

    def start(self, path: str = "/login", title: str = "Test sign in") -> None:
        server = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Handler))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        self.port = server.server_port
        self.m = self.run_app(ui_next=True, extra_prefs={
            **self.NO_DOWNLOADS, "network.proxy.http": "127.0.0.1", "network.proxy.http_port": 1,
            "network.proxy.no_proxies_on": "127.0.0.1, localhost"})
        self.m.timeout.script = 28  # under the socket's own 30
        self.open(path, title)
        self.assertEqual(self.state(), (False, False), "accessibility was on before anything asked for it")

    def read(self, name: str = "") -> str:
        """A Skink read of the page on show. Saved, with what changes from run to run taken out."""
        result = self.js("return ask('Skink:Outline')")
        self.assertIsInstance(result, dict, result)
        return self.without_secrets(result, name)

    def without_secrets(self, result: dict, name: str = "") -> str:
        outline = result.get("outline", "")
        for secret in SECRETS:
            self.assertNotIn(secret, outline)
        same = re.sub(r"\[ref=e\d+\]", "[ref]", re.sub(r"(127\.0\.0\.1|localhost):\d+", r"\1", outline))
        if name:
            (self.output / f"{self._testMethodName}-{name}.txt").write_text(same)
        return same

    def found(self, what: str, want: list = FIELDS, fill: str = None, focus: str = None) -> dict:
        result = self.js("return look(args[0], args[1], args[2])", want, fill, focus)
        self.note(what, **result, on=self.state())
        return result

    def sign_in_found(self, what: str, fill: str = "made-up-fill") -> None:
        """Another app finds the sign-in page and its four boxes, and fills the password in."""
        self.js("return content('document.querySelector(\"#pass\").value = \"made-up-password\"; window.wrappedJSObject.seen.length = 0')")
        self.assertEqual(self.found(what, fill=fill), {"role": "AXWebArea", "fields": FIELDS, "secure": "AXSecureTextField"})
        self.wait(lambda: self.js("return content('return document.querySelector(\"#pass\").value')") == fill,
                  "what the other app wrote to reach the page")
        self.assertIn(["input", "pass", True], self.js("return content('return window.wrappedJSObject.seen')"))

    def main_off(self) -> None:
        """The other app goes: nothing in the main process uses accessibility any more."""
        def off():
            self.m.execute_script("window.windowUtils.garbageCollect(); window.windowUtils.garbageCollect()")
            return not self.m.execute_script("return Services.appinfo.accessibilityEnabled")
        self.wait(off, "accessibility to go off in the main process", timeout=40)

    def test_another_app_first(self):
        """The control: with no Skink read, the page is found. Then Skink reads it."""
        self.start()
        self.sign_in_found("no read before")
        outline = self.read("after")
        self.assertIn("Test sign in", outline)
        self.assertIn("Shown password", outline)

    def test_after_a_skink_read(self):
        """What the issue is about. Skink's own read says the same before and after."""
        self.start()
        before = self.read("before")
        self.assertIn("Test sign in", before)
        self.assertIn("Shown password", before)
        self.assertEqual(self.state(), (False, True), "the read should leave accessibility on in the page's process only")
        self.sign_in_found("after a read")
        self.assertEqual(self.read("after"), before)

    def test_on_off_and_on_again(self):
        """The other app comes and goes six times, while the page's process keeps accessibility on. Each time it
        fills the password in, which leaves the keyboard in that box."""
        self.start()
        self.read()
        self.assertTrue(self.js("return content(args[0])", HOLD))
        for turn in ("first", "second", "third", "fourth", "fifth", "sixth"):
            self.assertEqual(self.state(), (False, True), f"before the {turn} time")
            self.sign_in_found(f"{turn} time on", fill=f"made-up-fill-{turn}")
            self.assertTrue(json.loads(self.js("return content(args[0])", CONSUMERS))["MainProcess"])
            self.main_off()
            self.wait(lambda: not json.loads(self.js("return content(args[0])", CONSUMERS))["MainProcess"],
                      "the page's process to hear that the other app went")
            self.assertIn("Test sign in", self.read())

    def test_a_read_under_way(self):
        """Accessibility comes on in the main process while Skink is reading: the read is whole, and so is the page."""
        self.start()
        whole = None
        for delay in (0, 5, 20, 60, 150, 300):
            result = self.js("""
                const reading = ask("Skink:Outline");
                await sleep(args[0]);
                const found = await look(args[1]);
                return { found, read: await reading, consumers: await content(args[2]) };
            """, delay, FIELDS, CONSUMERS)
            self.note(f"other app {delay} ms into a read", **result["found"], stopped=result["read"]["stopped"])
            self.assertEqual(result["found"]["fields"], FIELDS)
            self.assertTrue(json.loads(result["consumers"])["MainProcess"])
            outline = self.without_secrets(result["read"], f"{delay}ms")
            self.assertIn("Shown password", outline)
            self.assertEqual(result["read"]["stopped"], "")
            whole = whole or outline
            self.assertEqual(outline, whole)
            # A new page, with accessibility off everywhere, for the next one.
            self.open(f"/login?{delay}", "Test sign in")
            self.main_off()
            self.wait(lambda: (self.js("return content('Components.utils.forceGC(); Components.utils.forceCC()')"),
                               self.state() == (False, False))[1], "accessibility to go off everywhere", timeout=60)

    def test_a_press_after_the_page_was_built_again(self):
        """Between a Skink read and its typing, the other app comes. Skink finds the same boxes, types into the right
        one, and still refuses the password box and a box that isn't as it was."""
        self.start()
        outline = self.js("return ask('Skink:Outline')")["outline"]
        refs = {name: re.search(rf"{name}[^\n]*\[ref=(e\d+)\]", outline) for name in ("Email", "Password", "Next")}
        self.assertTrue(all(refs.values()), outline)
        refs = [refs[name].group(1) for name in ("Email", "Password", "Next")]
        before = self.js("return ask('Skink:ActTargets', { refs: args[0], options: [] })", refs)
        self.assertTrue(all(before["targets"]), before)
        self.sign_in_found("between a read and typing")
        after = self.js("return ask('Skink:ActTargets', { refs: args[0], options: [] })", refs)
        self.assertEqual(after, before)
        email, password, _ = before["targets"]
        step = "return ask('Skink:ActStep', { step: args[0], expect: args[1], approved: true })"
        self.assertEqual(self.js(step, {"ref": refs[0], "do": "type", "text": "made-up@example.test"}, {**email, "name": "Other"}),
                         {"ok": False, "reason": "changed"})
        self.assertEqual(self.js(step, {"ref": refs[1], "do": "type", "text": "made-up"}, password), {"ok": False, "reason": "private"})
        self.assertEqual(self.js("return content('return document.querySelector(\"#user\").value')"), "")
        self.assertEqual(self.js(step, {"ref": refs[0], "do": "type", "text": "made-up@example.test"}, email), {"ok": True})
        self.assertEqual(self.js("return content('return [...document.querySelectorAll(\"input\")].map(box => box.value)')"),
                         ["made-up@example.test", "made-up-fill", "", "made-up-shown-password"])
        pressed = self.js(step, {"ref": refs[2], "do": "click"}, before["targets"][2])
        self.assertTrue(pressed["ok"], pressed)

    def test_a_page_with_frames(self):
        """A frame in the page's own process and one in another: all three boxes are found."""
        self.start("/frames", "Test frames")
        outline = self.read("before")
        self.assertIn("Inner", outline)
        want = ["inner", "outer", "user"]
        self.assertEqual(self.found("frames, after a read", want)["fields"], want)
        self.assertEqual(self.read("after"), outline)
        # Again, with the keyboard in the other site's frame, and accessibility kept on in both processes.
        pids = [self.js("return content('return Services.appinfo.processID', [], args[0])", frame) for frame in (None, 0, 1)]
        self.assertEqual(pids[0], pids[1], "the page's own frame should be in its process")
        self.assertNotEqual(pids[0], pids[2], "the other site's frame shares the page's process, so this checks nothing")
        for frame in (None, 1):
            self.assertTrue(self.js("return content(args[0], [], args[1])", HOLD, frame))
        for turn in ("second", "third"):
            self.assertEqual(self.found(f"frames, keyboard in the other site's frame, {turn} time", want, focus="outer")["fields"], want)
            self.wait(lambda: self.js("return content('return document.activeElement?.id', [], 1)") == "outer", "the keyboard in the frame")
            self.main_off()
            for frame in (None, 1):
                self.wait(lambda: not json.loads(self.js("return content(args[0], [], args[1])", CONSUMERS, frame))["MainProcess"],
                          "the page's processes to hear that the other app went")
        self.assertEqual(self.found("frames, at the end", want)["fields"], want)
        self.assertEqual(self.read("end"), outline)

    def test_pages_in_two_processes(self):
        """Skink reads two pages, each in a process of its own, and then the other app comes."""
        self.start()
        first = self.m.execute_script("const page = window.skinkPaneHost.selected(); return [page.browserId, page.browsingContext.currentWindowGlobal.osPid]")
        self.read()
        self.open("/login", "Test sign in", host="localhost")
        second = self.m.execute_script("const page = window.skinkPaneHost.selected(); return [page.browserId, page.browsingContext.currentWindowGlobal.osPid]")
        self.assertNotEqual(first[1], second[1], "the two pages share a process, so this checks nothing")
        self.read()
        self.assertFalse(self.m.execute_script("return Services.appinfo.accessibilityEnabled"))
        self.sign_in_found("second page, in front")
        self.m.execute_script("window.skinkPaneHost.focus(arguments[0])", script_args=[first[0]])
        self.wait(lambda: self.m.execute_script("return window.skinkPaneHost.selected().browserId") == first[0], "the first page")
        self.sign_in_found("first page, brought back")

    def test_closing_and_quitting_right_after(self):
        """The other app comes to two pages Skink has read, and one is closed at once. Accessibility still goes
        off everywhere when the other app goes, comes back, and the app quits cleanly straight after that."""
        self.start()
        first = self.m.execute_script("return window.skinkPaneHost.selected().browserId")
        self.read()
        self.open("/login?2", "Test sign in")
        self.read()
        self.assertEqual(self.state(), (False, True))
        closed = self.js("""
            const second = shown();
            const found = await look(args[0], "made-up-fill", "pass");
            window.skinkPaneHost.close(second.browserId);
            window.skinkPaneHost.focus(args[1]);
            return found;
        """, FIELDS, first)
        self.note("second page, closed at once", **closed)
        self.assertEqual(closed["fields"], FIELDS)
        self.wait(lambda: self.m.execute_script("return window.skinkPaneHost.selected().browserId") == first, "the first page")
        self.sign_in_found("first page, after the other closed")
        self.main_off()
        self.wait(lambda: (self.js("return content('Components.utils.forceGC(); Components.utils.forceCC()')"),
                           self.state() == (False, False))[1], "accessibility to go off everywhere", timeout=60)
        self.read()
        self.sign_in_found("first page, when the other app is back")
        self.quit_app(self.m)
        self.assertEqual(self.proc.returncode, 0, "the app didn't quit cleanly")

    def timed(self, path: str, title: str, read: bool) -> None:
        """How long the page's main thread is held when the other app comes."""
        self.start(path, title)
        result = self.js("""
            const [read, ms, pauses] = args;
            if (read) await ask("Skink:Outline");
            await sleep(1000);
            const held = content(pauses, [ms]);
            await sleep(500);
            const start = performance.now();
            const found = await look(["user"]);
            return { found, until_found: Math.round(performance.now() - start), ...(await held) };
        """, read, 4000 if path == "/login" else 12000, PAUSES)
        self.assertIn("user", result["found"]["fields"])
        self.note(f"{title}, {'after a Skink read' if read else 'no read before'}: ms",
                  until_found=result["until_found"], longest_pause=result["longest"], all_pauses=result["busy"])

    def test_time_small_page_no_read(self):
        self.timed("/login", "Test sign in", False)

    def test_time_small_page_after_a_read(self):
        self.timed("/login", "Test sign in", True)

    def test_time_long_page_no_read(self):
        self.timed("/big", "Test long page", False)

    def test_time_long_page_after_a_read(self):
        self.timed("/big", "Test long page", True)


def load_tests(loader, tests, pattern):
    """Only this file's own checks, not the ones UINext brings along."""
    return unittest.TestSuite(Accessibility(name) for name in loader.getTestCaseNames(Accessibility) if name in Accessibility.__dict__)


if __name__ == "__main__":
    if sys.platform != "darwin" or len(sys.argv) < 2:
        sys.exit(f"usage, on a Mac: {sys.argv[0]} <path to packaged app> [--output DIR] [unittest args...]")
    Accessibility.app_src = Path(sys.argv[1])
    if not executable(Accessibility.app_src).is_file():
        sys.exit("expected a packaged Skink Gecko.app")
    output, rest = take_option(sys.argv[2:], "--output")
    Accessibility.output = Path(output) if output else Path(__file__).resolve().parents[1] / "dist/e2e-results"
    Accessibility.output.mkdir(exist_ok=True, parents=True)
    unittest.main(argv=["test_accessibility", *rest], verbosity=2)
