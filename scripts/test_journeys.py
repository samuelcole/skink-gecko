"""Everyday journeys, in the new UI with the real local model.

  test_journeys.py APP MODEL OUTPUT [Journeys.test_walden ...]

parity.py runs these too. Each uses local pages and a stand-in search service.
"""

import sys
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from marionette_driver.keys import Keys

from test_ui_next import MODEL_STEP, UINext

FIXTURES = Path(__file__).resolve().with_name("fixtures")


class Journeys(UINext):
    def search_server(self):
        """A search service that finds nothing. Returns its address and what it was asked."""
        asked = []

        class Search(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                asked.append(self.rfile.read(int(self.headers["Content-Length"])).decode())
                body = b'{"results": []}'
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        server = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Search))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        return f"http://127.0.0.1:{server.server_port}/search", asked

    def ask(self, m, question):
        """Type a question and wait for its answer. Returns the answer and
        the steps taken for every question so far."""
        turns = """return {
            idle: document.querySelector('[data-testid=task-status]')?.dataset.status === "idle",
            asks: !!document.querySelector('[data-testid=permission-prompt]'),
            answers: [...document.querySelectorAll('[data-testid=turn-text]')].map(e => e.innerText),
            steps: [...document.querySelectorAll('[data-testid=tool-call]')].map(e => e.dataset.tool)}"""
        before = len(m.execute_script(turns)["answers"])
        if before:
            self.real_type(m, "[data-testid=composer-input]", question + Keys.ENTER)
        else:  # no chat yet: the list's own box starts one, which takes the open page
            self.run_item(m, question)

        def done():
            now = m.execute_script(turns)
            self.assertFalse(now["asks"], f"{question!r} must not need permission: {now}")
            return now["idle"] and len(now["answers"]) > before
        self.wait(done, f"an answer to {question!r}", timeout=2 * MODEL_STEP)
        now = m.execute_script(turns)
        return now["answers"][-1], now["steps"]

    def highlight(self, m, passage):
        """The highlight on the page on show: the words it's on, whether they
        are inside `passage`, and whether they can be seen. Only the browser
        can see the highlight, so this asks as the browser."""
        result = m.execute_async_script("""
            const [passage, done] = arguments;
            const page = window.skinkPaneHost.selected().browsingContext.currentWindowGlobal;
            page.getActor("MarionetteCommands").executeScript(`
                const marks = window.docShell.QueryInterface(Ci.nsIInterfaceRequestor).getInterface(Ci.nsISelectionDisplay)
                  .QueryInterface(Ci.nsISelectionController).getSelection(Ci.nsISelectionController.SELECTION_FIND);
                if (marks.rangeCount !== 1) return {words: "", inside: false, inView: false};
                const range = marks.getRangeAt(0), box = range.getBoundingClientRect();
                return {
                  words: String(range),
                  inside: !range.collapsed && !!document.querySelector(arguments[0])?.contains(range.commonAncestorContainer),
                  inView: box.width > 0 && box.top >= 0 && box.top < innerHeight - 20,
                };
            `, [passage], {sandboxName: "system", newSandbox: true, timeout: 5000})
              .then(value => done({value}), e => done({error: String(e)}));
        """, script_args=[passage])
        if "error" in result:
            self.fail(f"reading the highlight failed: {result['error']}")
        return result["value"]

    def test_walden(self):
        """With a chapter of Walden open, a question about it and a follow-up
        are answered from that page, with the passage highlighted. Each step
        reports its own failure, so a wrong highlight doesn't hide the rest."""
        self.require_model()
        url = self.pages_server(FIXTURES) + "/walden.html"
        search, searches = self.search_server()
        m = self.run_app(ui_next=True, model=True, url=url, extra_env={"SKINK_TEST_SEARCH_URL": search})
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait(lambda: self.page(m) == url, "Walden to open")
        self.wait_agent_ready(m)

        def still_reading(steps):
            self.assertEqual(searches, [], f"the page is open, so nothing needs a search: {steps}")
            self.assertEqual(self.page(m), url, f"Walden must stay open: {steps}")
            self.assertEqual(m.execute_script("return window.skinkPaneHost.list().length"), 1, steps)

        # The agent only keeps an exact quotation. Record the argument as well
        # as the actual selection so a missing button can be diagnosed.
        m.execute_script("""
            const actor = window.skinkPaneHost.selected().browsingContext.currentWindowGlobal.getActor('SkinkPage');
            const send = actor.sendQuery;
            window.points = [];
            actor.sendQuery = function(name, data) {
                const result = send.call(this, name, data);
                if (name === 'Skink:Point' && !data.requireWhole) {
                    result.then(r => { if (r?.ok) window.points.push(data.quote); }, () => {});
                }
                return result;
            };
        """)
        answer, steps = self.ask(m, "What does Thoreau mean by sucking out all the marrow of life?")
        self.screenshot(m, f"{self._testMethodName}-passage")
        with self.subTest("answered from the open page"):
            still_reading(steps)
            self.assertTrue([s for s in steps if s.endswith("webpane_read")], f"{answer!r} after {steps}")
            self.assertRegex(answer, r"\w+ \w+ \w+", steps)
        with self.subTest("passage highlighted"):
            def marked():
                mark = self.highlight(m, "#woods")
                return mark["inside"] and mark["inView"] and "marrow" in mark["words"].lower()
            try:
                self.wait(marked, "the passage, highlighted and in view")
            except AssertionError as error:
                self.fail(f"{error}: {self.highlight(m, '#woods')} after {answer!r}")
            print("asked to mark:", m.execute_script('return window.points'),
                  "highlighted:", self.highlight(m, "#woods")["words"])

        with self.subTest("return to the passage from the answer"):
            quotes = self.passages(m)
            matches = [i for i, (words, _) in enumerate(quotes) if "marrow" in words.lower()]
            self.assertTrue(matches, quotes)
            tab = m.execute_script("return String(window.skinkPaneHost.selected().browserId)")
            time.sleep(0.6)  # Let the initial scroll settle before moving away.
            self.ui_in_pane(m, tab, "scrollTo(0, 0)")
            self.wait(lambda: not self.highlight(m, "#woods")["inView"], "the passage out of view")
            self.click_passage(m, matches[0])
            self.wait(marked, "the quotation to bring the highlighted passage back")
            still_reading(steps)
            self.screenshot(m, f"{self._testMethodName}-returned")

        answer, steps = self.ask(m, "Is he saying we should do more things, or fewer?")
        with self.subTest("follow-up"):
            still_reading(steps)
            self.assertRegex(answer, r"(?i)\b(fewer|less)\b", steps)

    def page(self, m):
        return m.execute_script("return window.skinkPaneHost?.selected()?.currentURI?.spec")


if __name__ == "__main__":
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    app, model, output, *names = sys.argv[1:]
    UINext.app_src, UINext.model, UINext.output = Path(app), Path(model).resolve(), Path(output)
    UINext.output.mkdir(parents=True, exist_ok=True)
    unittest.main(argv=["test_journeys", *(names or ["Journeys.test_walden"])], verbosity=2)
