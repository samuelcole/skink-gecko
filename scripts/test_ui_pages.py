"""Rendered check for what pages get from the new UI's window (skink.ui.next).

Same app, helpers and arguments as test_ui_next.py; needs no model:

- test_pages_server_auth and test_pages_server_auth_several: the server
  accepts only a live task's exact token and refuses web origins. Starting
  another task retires the old token only in single-task mode; deleting a
  task retires its own token.
- test_a_form_offers_earlier_entries: a field offers what was typed there
  before, by keyboard and by mouse, and an entry can be deleted.
- test_a_form_offers_saved_passwords: a sign-in form offers the saved names,
  fills in the one chosen, can delete one, and offers nothing that leads
  nowhere.
- test_an_unencrypted_sign_in_warns: its warning is on the list, and its link
  opens a page beside the task.
- test_the_list_goes_with_its_page: it closes when another page or task comes to
  the front, even if its page won't close it, and a page that isn't on show
  can't open one.
- test_a_download_whose_page_closed: its notice still goes to the task it's from.
- test_page_keys_do_not_answer_a_pending_question: the page and its inline
  frame can receive keys without answering Skink's question.
- test_a_crashed_page_loads_again_with_a_notice: a new pane restores the page.
- test_http_sign_in_cancel_and_beforeunload: HTTP auth and leave-page dialogs.
"""

import json
import sys
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from marionette_driver.keys import Keys
from marionette_driver.marionette import Marionette

import e2e
from test_ui_next import SCRIPTED_AGENT, UINext, executable, take_option


class UIPages(UINext):
    def list_shown(self, m: Marionette):
        """The words on each row of the open list, or None."""
        return m.execute_script("""
            const popup = document.getElementById("PopupAutoComplete");
            if (popup?.state !== "open") return null;
            return [...popup.richlistbox.children].filter(r => !r.collapsed && r.getBoundingClientRect().height)
              .map(r => r.querySelector("autocomplete-row-item")?.label || r.getAttribute("ac-label") || r.textContent.trim());
        """)

    def click_page(self, m: Marionette, selector: str, frame: str | None = None) -> None:
        """A real click on something in the page on show, or in its inline frame."""
        tab = m.execute_script("return String(window.skinkPaneHost.selected().browserId)")
        x, y = self.ui_in_pane(m, tab, """
            const [selector, frame] = arguments;
            const child = frame ? document.querySelector(frame) : null;
            const outer = child?.getBoundingClientRect();
            const r = (child?.contentDocument ?? document).querySelector(selector).getBoundingClientRect();
            return [r.x + r.width / 2 + (outer ? outer.x + child.clientLeft : 0),
                    r.y + r.height / 2 + (outer ? outer.y + child.clientTop : 0)];""", selector, frame)
        m.execute_script("""
            const {x, y} = window.skinkPaneHost.selected().getBoundingClientRect();
            for (const type of ["mousemove", "mousedown", "mouseup"])
              window.synthesizeMouseEvent(type, x + arguments[0], y + arguments[1], {button: 0, clickCount: 1}, {});
        """, script_args=[x, y])
        self.clicked_at = y

    def press(self, m: Marionette, *keys: str) -> None:
        """Real keys, to whatever has the keyboard."""
        m.execute_script("""
            const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
            if (!tip.beginInputTransactionForTests(window)) throw new Error("no keyboard");
            const codes = {ArrowDown: 40, ArrowUp: 38, Enter: 13, Escape: 27, Tab: 9, ' ': 32};
            for (const key of arguments[0]) {
              const event = new KeyboardEvent("", {key, keyCode: codes[key] ?? key.toUpperCase().charCodeAt(0)});
              tip.keydown(event);
              tip.keyup(event);
            }
        """, script_args=[list(keys)])

    def value(self, m: Marionette, selector: str) -> str:
        tab = m.execute_script("return String(window.skinkPaneHost.selected().browserId)")
        return self.ui_in_pane(m, tab, "return document.querySelector(arguments[0]).value", selector)

    def click_row(self, m: Marionette, index: int, part: str = None) -> None:
        """A real click on a row of the list, or on its own button."""
        def mouse(*types: str):
            """Where the mouse is over what's to be clicked, or None while the
            list isn't under its field yet: it counts as open before that. A
            row's button shows only once the mouse is on the row."""
            return m.execute_script("""
                const [index, part, below, types] = arguments;
                const popup = document.getElementById("PopupAutoComplete");
                const pane = window.skinkPaneHost.selected().getBoundingClientRect();
                if (popup.getBoundingClientRect().top < pane.top + below) return null;
                const row = popup.richlistbox.children[index].querySelector("autocomplete-row-item");
                const el = part ? row.shadowRoot.querySelector(part) : row;
                const r = el.getBoundingClientRect();
                for (const type of types)
                  window.synthesizeMouseEvent(type, r.x + r.width / 2, r.y + r.height / 2, {button: 0, clickCount: 1}, {});
                return getComputedStyle(el).visibility;
            """, script_args=[index, part, self.clicked_at, list(types)])

        self.wait(lambda: mouse("mousemove") == "visible", "the row under the mouse")
        mouse("mousedown", "mouseup")

    def open_list(self, m: Marionette, selector: str) -> None:
        """Click an empty field, then Down for its list, unless the click opened it."""
        self.click_page(m, selector)
        time.sleep(0.5)
        for _ in range(10):
            if self.list_shown(m):
                return
            self.press(m, "ArrowDown")
            time.sleep(1)
        self.fail(f"no list under {selector}")

    def confirm(self, m: Marionette) -> None:
        """Press the first button of Firefox's "Delete this?" question."""
        find = """[...Services.wm.getEnumerator(null)].map(w => w.document.getElementById("commonDialog")).find(Boolean)"""
        self.wait(lambda: m.execute_script(f"return !!{find}?._buttons"), "the question")
        m.execute_script(f"{find}.acceptDialog()")

    form_page = b"""<!doctype html><title>form</title><style>input{display:block;margin:12px;width:260px;font:16px sans-serif}</style>
        <form action="/sent"><input id=city name=city><button>Send</button></form>
        <input id=fruit list=fruits><datalist id=fruits><option>Apple<option>Pear</datalist>"""
    login_page = b"""<!doctype html><title>login</title><style>input{display:block;margin:12px;width:260px;font:16px sans-serif}</style>
        <form action="/sent"><input id=user name=user autocomplete=username><input id=pass name=pass type=password><button>Sign in</button></form>"""

    # Marionette turns saved passwords off.
    login_prefs = {"signon.rememberSignons": True, "signon.autofillForms": True}

    def serve(self, **pages: bytes) -> str:
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                body = pages.get(self.path.strip("/").split("?")[0], b"<!doctype html><title>sent</title><h1>Sent</h1>")
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        server = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Handler))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        return f"http://127.0.0.1:{server.server_port}"

    def remember(self, m: Marionette, field: str, *values: str) -> None:
        problem = m.execute_async_script("""
            const [field, values, done] = arguments;
            const {FormHistory} = ChromeUtils.importESModule("resource://gre/modules/FormHistory.sys.mjs");
            FormHistory.update(values.map(value => ({op: "add", fieldname: field, value}))).then(() => done(null), e => done(String(e)));
        """, script_args=[field, list(values)])
        self.assertIsNone(problem)

    def remembered(self, m: Marionette, field: str) -> list:
        return sorted(m.execute_async_script("""
            const [field, done] = arguments;
            const {FormHistory} = ChromeUtils.importESModule("resource://gre/modules/FormHistory.sys.mjs");
            FormHistory.search(["value"], {fieldname: field}).then(all => done(all.map(r => r.value)), e => done([String(e)]));
        """, script_args=[field]))

    def on(self, m: Marionette, title: str) -> None:
        self.wait(lambda: m.execute_script("return window.skinkPaneHost?.selected()?.contentTitle") == title, f"the {title} page")

    @unittest.skipIf(e2e.WINDOWS, "needs the Python scripted-agent launcher")
    def test_page_keys_do_not_answer_a_pending_question(self):
        url = self.serve(keys=b'''<!doctype html><title>keys</title><input id="top">
            <iframe title="Inline" srcdoc="<input id='inside'>"></iframe>''') + "/keys"
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT,
                         files={"search.json": {"query": "fixture query"}})
        self.wait_agent_ready(m)
        self.run_item(m, f"open {url}")
        self.on(m, "keys")
        self.wait(lambda: not m.execute_script("return !!document.querySelector('[data-testid=item-stop]')"),
                  "the page-opening turn to finish")
        self.real_type(m, "[data-testid=composer-input]", "pages__web_search" + Keys.ENTER)
        allow = "[data-testid=permission-allow]"
        self.wait(lambda: m.execute_script("return document.querySelector(arguments[0])?.disabled === false",
                                           script_args=[allow]), "the question and its enabled Allow button")
        reply = self.data_root / "reply"
        tab = m.execute_script("return String(window.skinkPaneHost.selected().browserId)")
        self.wait(lambda: self.ui_in_pane(m, tab, """
            return !!document.querySelector('iframe')?.contentDocument?.querySelector('#inside');
        """), "the inline input to load")
        for frame in (None, "iframe"):
            with self.subTest(inline_frame=bool(frame)):
                self.ui_in_pane(m, tab, """
                    const d = arguments[0] ? document.querySelector(arguments[0]).contentDocument : document;
                    const field = d.querySelector('input');
                    field.onkeydown = event => field.dataset.lastKey = event.key;
                """, frame)
                self.click_page(m, "input", frame)
                for key in ("Enter", " "):
                    self.press(m, key)
                    self.wait(lambda: self.ui_in_pane(m, tab, """
                        const d = arguments[0] ? document.querySelector('iframe').contentDocument : document;
                        return d.querySelector('input').dataset.lastKey;
                    """, frame) == key, "the key to reach the intended page input")
                    self.assertFalse(reply.exists(), "a page key did not answer the question")
                    self.assertTrue(m.execute_script("return !!document.querySelector(arguments[0])", script_args=[allow]))
        self.real_click(m, "[data-testid=permission-deny]")
        self.wait(lambda: reply.is_file() and reply.read_text().endswith("\n"),
                  "only the actual Deny button to answer the question")
        self.assertEqual(json.loads(reply.read_text())["result"]["outcome"],
                         {"outcome": "selected", "optionId": "deny"})

    def test_a_crashed_page_loads_again_with_a_notice(self):
        url = self.serve(recover=b"<!doctype html><title>Recovery page</title><p>Still here</p>") + "/recover"
        m = self.run_app(ui_next=True, url=url)
        self.on(m, "Recovery page")
        remote = m.execute_script("""
            const b = window.skinkPaneHost.selected();
            const pid = b.browsingContext.currentWindowGlobal.osPid;
            return b.isRemoteBrowser && pid > 0 && pid !== Services.appinfo.processID;
        """)
        self.assertTrue(remote, "the packaged page must be in a separate content process before the test can terminate it")
        self.kill_page(m)
        self.wait(lambda: "127.0.0.1 stopped working, so Skink reloaded it." in self.notices(m),
                  "the visible reload notice")
        self.on(m, "Recovery page")
        self.assertEqual(m.execute_script("return window.skinkPaneHost.selected().currentURI.spec"), url)

    def test_http_sign_in_cancel_and_beforeunload(self):
        class Pages(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                if self.path == "/auth":
                    self.send_response(401)
                    self.send_header("WWW-Authenticate", 'Basic realm="fixture"')
                    body = b"<!doctype html><title>Unauthorized</title>"
                else:
                    self.send_response(200)
                    body = {
                        "/": b'<!doctype html><title>Start</title><a href="/auth">Sign in</a> <a href="/leave">Leave test</a>',
                        "/leave": b'''<!doctype html><title>Leave test</title><button onclick="window.onbeforeunload = e => {e.preventDefault(); e.returnValue = true}">Edit</button> <a href="/away">Leave</a>''',
                        "/away": b"<!doctype html><title>Destination</title>",
                    }.get(self.path, b"")
                self.send_header("Content-Type", "text/html")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        server = self.stand_in(Pages)
        url = server.api.removesuffix("/v1")
        m = self.run_app(ui_next=True, url=url + "/", extra_prefs={"dom.disable_beforeunload": False})

        def answer(button):
            self.wait(lambda: m.execute_script("""
                const d = [...Services.wm.getEnumerator(null)]
                  .map(w => w.document.getElementById('commonDialog')).find(d => d?._buttons);
                const button = arguments[0];
                if (!d?._buttons[button] || d._buttons[button].disabled) return false;
                if (button === 'cancel') d.cancelDialog(); else d.acceptDialog();
                return true;
            """, script_args=[button]), f"the browser dialog to accept {button}")

        self.on(m, "Start")
        self.click_page(m, 'a[href="/auth"]')
        answer("cancel")
        self.on(m, "Unauthorized")
        m.execute_script("window.skinkPaneHost.selected().goBack()")
        self.on(m, "Start")
        self.click_page(m, 'a[href="/leave"]')
        self.on(m, "Leave test")
        self.click_page(m, "button")  # trusted interaction gives beforeunload its user activation
        self.click_page(m, 'a[href="/away"]')
        answer("accept")
        self.on(m, "Destination")

    def test_pages_server_auth(self):
        self.check_pages_server_auth(several=False)

    def test_pages_server_auth_several(self):
        self.check_pages_server_auth(several=True)

    def check_pages_server_auth(self, *, several):
        agent = SCRIPTED_AGENT
        if several:
            agent = agent.replace('"agentCapabilities": {}}',
                                  '"agentCapabilities": {}, "_meta": {"skink": {"severalTasks": True}}}')
        m = self.run_app(ui_next=True, agent=agent, extra_prefs={"skink.tasks.several": several})
        self.wait_agent_ready(m)
        m.execute_script("""
            const {SkinkPagesServer} = ChromeUtils.importESModule("resource:///actors/SkinkPagesServer.sys.mjs");
            const bind = SkinkPagesServer.bindRegistry;
            window.testBindings = [];
            SkinkPagesServer.bindRegistry = function (...args) {
              const bound = bind.apply(this, args);
              window.testBindings.push([bound.url, bound.token]);
              return bound;
            };
        """)

        def task(words, count):
            self.run_item(m, f"say {words}")
            self.wait(lambda: m.execute_script("return window.testBindings.length") == count, "the task's page server")
            self.wait(lambda: m.execute_script(
                "return document.querySelector('[data-testid=turn-text]')?.innerText") == words,
                "the task's answer")
            return m.execute_script("return window.testBindings.at(-1)")

        # Send Origin on the wire: the browser's fetch strips this header.
        client = urllib.request.build_opener(urllib.request.ProxyHandler({}))

        def ping(url, token=None, origin=None):
            headers = {"Content-Type": "application/json"}
            if token:
                headers["Authorization"] = "Bearer " + token
            if origin:
                headers["Origin"] = origin
            request = urllib.request.Request(url, b'{"jsonrpc":"2.0","id":1,"method":"ping"}', headers)
            try:
                with client.open(request, timeout=5) as reply:
                    return reply.status
            except urllib.error.HTTPError as error:
                error.close()
                return error.code

        # Give the scripted agent two completed turns, not a pending approval
        # that would keep the second task in the queue.
        (self.data_root / "go").touch()
        first = task("First task", 1)
        self.assertEqual(ping(*first), 200)
        self.assertEqual(ping(first[0]), 401)
        self.assertEqual(ping(first[0], "unknown"), 401)
        self.assertEqual(ping(first[0], first[1] + "-not-it"), 401)
        self.assertEqual(ping(*first, origin="https://example.org"), 403)
        second = task("Second task", 2)
        self.assertEqual(ping(*second), 200)
        self.assertEqual(ping(*first), 200 if several else 401)
        opened = lambda: m.execute_script(
            "return document.querySelector('[data-testid=item-open][aria-current=true]')?.textContent")
        if not several:
            # A reply to the first task loads its session again.
            self.real_click(m, "[data-testid=item] [data-testid=item-open]")
            self.wait(lambda: opened() == "say First task", "the first task to open again")
            self.real_type(m, "[data-testid=composer-input]", "say Follow-up" + Keys.ENTER)
            self.wait(lambda: m.execute_script("return window.testBindings.length") == 3,
                      "the reloaded task's page server")
            reloaded = m.execute_script("return window.testBindings.at(-1)")
            self.assertEqual(ping(*reloaded), 200)
            self.assertEqual(ping(*first), 401)
            self.assertEqual(ping(*second), 401)
            return

        # Open the completed task, then switch away with the search still on
        # screen. Closing the pane must not revoke the key; deleting must.
        self.assertEqual(self.rows(m)[0]["name"], "say First task")
        self.complete_item(m)
        self.wait(lambda: all(row["name"] != "say First task" for row in self.rows(m)),
                  "the completed task to leave the list")
        self.real_type(m, "[data-testid=add-input]", "say First task")
        found = lambda: [row["name"] for row in m.execute_script(self.FOUND)]
        self.wait(lambda: found() == ["say First task"], "the completed task in search")
        self.real_click(m, "[data-testid=found] [data-testid=item-open]")
        self.wait(lambda: opened() == "say First task", "the completed task to open")
        m.execute_script("""
            const host = window.skinkPaneHost;
            const close = host.closeTask;
            window.closedTasks = [];
            host.closeTask = function (task) {
              window.closedTasks.push(task);
              return close.call(this, task);
            };
        """)
        self.real_click(m, "[data-testid=item] [data-testid=item-open]")
        self.wait(lambda: opened() == "say Second task", "the other task to open")
        items = json.loads((self.data_root / "items.json").read_text())
        first_session = next(item["sessionId"] for item in items if item["text"] == "say First task")
        self.wait(lambda: first_session in m.execute_script("return window.closedTasks"),
                  "the completed task's pane to close")
        self.assertEqual(found(), ["say First task"])
        self.assertEqual(ping(*first), 200)
        self.remove_item(m)
        self.wait(lambda: not found(), "the deleted task to leave search")
        self.assertEqual(ping(*first), 401, "the deleted task's page key")
        self.assertEqual(ping(*second), 200, "the other task's page key")

    def test_a_form_offers_earlier_entries(self):
        url = self.serve(form=self.form_page)
        m = self.run_app(ui_next=True, url=f"{url}/form")
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.on(m, "form")
        self.remember(m, "city", "Lisbon", "Lima", "Oslo")
        self.open_list(m, "#city")
        self.assertEqual(sorted(self.list_shown(m)), ["Lima", "Lisbon", "Oslo"])
        self.press(m, "L")
        self.wait(lambda: sorted(self.list_shown(m) or []) == ["Lima", "Lisbon"], "the earlier entries")
        # Right under its field, inside the page.
        place = m.execute_script("""
            const p = document.getElementById("PopupAutoComplete").getOuterScreenRect();
            const b = window.skinkPaneHost.selected().getBoundingClientRect();
            return {left: p.left - window.mozInnerScreenX - b.left, top: p.top - window.mozInnerScreenY - b.top, width: p.width, page: b.width};
        """)
        self.assertTrue(0 <= place["left"] <= 40 and 20 <= place["top"] <= 80 and place["width"] <= place["page"], place)
        self.press(m, "ArrowDown", "Enter")
        self.wait(lambda: self.value(m, "#city") in ("Lima", "Lisbon"), "the one chosen by keyboard")
        self.assertIsNone(self.list_shown(m))
        # The mouse, and a site's own suggestions.
        self.open_list(m, "#fruit")
        self.press(m, "P")
        self.wait(lambda: self.list_shown(m), "the site's own suggestions")
        self.assertIn("Pear", self.list_shown(m))
        row = self.list_shown(m).index("Pear")
        self.click_row(m, row)
        self.wait(lambda: self.value(m, "#fruit") == "Pear", "the one clicked")
        # An entry nobody wants any more.
        tab = m.execute_script("return String(window.skinkPaneHost.selected().browserId)")
        self.ui_in_pane(m, tab, "document.querySelector('#city').value = ''; document.activeElement.blur()")
        self.open_list(m, "#city")
        self.press(m, "O")
        self.wait(lambda: self.list_shown(m) == ["Oslo"], "the entry to delete")
        self.click_row(m, 0, ".secondary-action")
        self.wait(lambda: "Oslo" not in self.remembered(m, "city"), "the entry to be deleted")
        self.assertEqual(self.remembered(m, "city"), ["Lima", "Lisbon"])
        # Sending a form remembers it.
        self.ui_in_pane(m, tab, "const c = document.querySelector('#city'); c.value = ''; c.focus()")
        self.press(m, *"Quito")
        self.wait(lambda: self.list_shown(m) is None, "the list, which covers the button, to close")
        self.click_page(m, "button")
        self.on(m, "sent")
        self.wait(lambda: "Quito" in self.remembered(m, "city"), "the entry to be remembered")

    def save_logins(self, m: Marionette, origin: str, *names: str) -> None:
        problem = m.execute_async_script("""
            const [origin, names, done] = arguments;
            const make = name => { const l = Cc["@mozilla.org/login-manager/loginInfo;1"].createInstance(Ci.nsILoginInfo);
              l.init(origin, origin, null, name, "fixture-" + name, "user", "pass"); return l; };
            Services.logins.addLogins(names.map(make)).then(() => done(null), e => done(String(e)));
        """, script_args=[origin, list(names)])
        self.assertIsNone(problem)

    def test_a_form_offers_saved_passwords(self):
        url = self.serve(login=self.login_page, start=b"<!doctype html><title>start</title>")
        m = self.run_app(ui_next=True, url=f"{url}/start", extra_prefs=self.login_prefs)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.on(m, "start")
        self.save_logins(m, url, "ada", "grace")
        m.execute_script("window.skinkPaneHost.selected().fixupAndLoadURIString(arguments[0], {triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({})})", script_args=[f"{url}/login"])
        self.on(m, "login")
        self.click_page(m, "#user")
        self.wait(lambda: self.list_shown(m), "the saved names")
        self.assertEqual(sorted(self.list_shown(m)), ["ada", "grace"], "and nothing that leads nowhere")
        row = self.list_shown(m).index("grace")
        self.click_row(m, row)
        self.wait(lambda: self.value(m, "#pass") == "fixture-grace", "the password")
        self.assertEqual(self.value(m, "#user"), "grace")
        # A saved name's own menu: delete works, and there's no Edit, which would do nothing.
        tab = m.execute_script("return String(window.skinkPaneHost.selected().browserId)")
        self.ui_in_pane(m, tab, "for (const i of document.querySelectorAll('input')) i.value = ''; document.activeElement.blur()")
        self.click_page(m, "#user")
        self.wait(lambda: self.list_shown(m), "the saved names again")
        self.click_row(m, self.list_shown(m).index("ada"), ".secondary-action")
        menu = """[...document.querySelectorAll("#PopupAutoComplete > menupopup > menuitem")].filter(i => i.getBoundingClientRect().height)"""
        self.wait(lambda: m.execute_script(f"return {menu}.length"), "the name's menu")
        self.assertEqual(m.execute_script(f"return {menu}.map(i => i.label)"), ["Delete this password"])
        m.execute_script(f"{menu}[0].doCommand()")
        self.confirm(m)
        names = lambda: m.execute_async_script("const done = arguments[0]; Services.logins.getAllLogins().then(l => done(l.map(x => x.username)))")
        self.wait(lambda: names() == ["grace"], "the password to be deleted")

    def test_an_unencrypted_sign_in_warns(self):
        url = self.serve(login=self.login_page)
        # Firefox trusts 127.0.0.1 itself, so the page needs a name.
        port = url.rsplit(":", 1)[1]
        m = self.run_app(ui_next=True, url=f"http://signin.test:{port}/login", extra_prefs={
            **self.login_prefs, "network.dns.localDomains": "signin.test", "dom.security.https_first": False,
            "app.support.baseURL": f"{url}/help/"})
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.on(m, "login")
        task = m.execute_script("return window.skinkPaneHost.selected().skinkTask")
        self.click_page(m, "#pass")
        self.wait(lambda: self.list_shown(m), "the warning")
        self.click_row(m, 0)
        self.wait(lambda: m.execute_script("return window.skinkPaneHost.selected().currentURI.spec") == f"{url}/help/insecure-password", "what the warning links to")
        self.assertEqual(m.execute_script("return window.skinkPaneHost.selected().skinkTask"), task)
        self.assertEqual(len(m.execute_script("return window.skinkPaneHost.list()")), 2, "the sign-in page is still there")
        # Clicks and keys in a page are noted without an error.
        self.assertNotIn("userActed", (self.output / f"{self._testMethodName}.log").read_text(errors="replace"))

    def test_the_list_goes_with_its_page(self):
        url = self.serve(form=self.form_page, other=b"<!doctype html><title>other</title><h1>Other</h1>")
        m = self.run_app(ui_next=True, url=f"{url}/form")
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.on(m, "form")
        self.remember(m, "city", "Lisbon", "Lima")
        tab = m.execute_script("return String(window.skinkPaneHost.selected().browserId)")
        self.open_list(m, "#city")
        # As when the agent opens a page: nobody clicked, so nothing else closes it.
        m.execute_script("window.skinkPaneHost.open(arguments[0], {window: true})", script_args=[f"{url}/other"])
        self.on(m, "other")
        self.assertIsNone(self.list_shown(m), "not over another page")
        # A page behind it can't put one up, whatever its own process says.
        ask = """
            const b = window.skinkPaneHost.find(arguments[0]);
            b.browsingContext.currentWindowGlobal.getActor("AutoComplete").showPopupWithResults({
              rect: {left: 450, top: 40, width: 200, height: 20}, dir: "ltr", isDarkBackground: false, selectedIndex: -1,
              inputElementIdentifier: null, results: [{value: "from a page", label: "from a page", comment: "", style: "", image: ""}]});
        """
        m.execute_script(ask, script_args=[tab])
        time.sleep(1)
        self.assertIsNone(self.list_shown(m), "only the page on show has one")
        self.click_page(m, "h1")
        m.execute_script(ask, script_args=[m.execute_script("return String(window.skinkPaneHost.selected().browserId)")])
        self.wait(lambda: self.list_shown(m), "the same request, from the page on show")
        # Nor leave one behind over another task: this one has no field, so its page never closes it.
        task = m.execute_script("return window.skinkPaneHost.selected().skinkTask")
        m.execute_script("window.skinkPaneHost.view('another task')")
        self.assertIsNone(self.list_shown(m), "not over another task")
        m.execute_script("window.skinkPaneHost.view(arguments[0])", script_args=[task])
        # And it works again when the page is back.
        m.execute_script("window.skinkPaneHost.focus(arguments[0])", script_args=[tab])
        self.open_list(m, "#city")
        # Another task chosen from the list, which leaves the keyboard where it was.
        m.execute_script("window.skinkPaneHost.view('another task')")
        time.sleep(1)
        self.assertIsNone(self.list_shown(m), "not over another task")
        m.execute_script("window.skinkPaneHost.view(arguments[0])", script_args=[task])
        self.open_list(m, "#city")
        # A page that closes takes it along.
        m.execute_script("window.skinkPaneHost.close(arguments[0])", script_args=[tab])
        self.wait(lambda: self.list_shown(m) is None, "the list to go with its page")

    def test_a_download_whose_page_closed(self):
        url, go = self.serve_notice_pages()
        go.set()
        m = self.run_app(ui_next=True, agent=SCRIPTED_AGENT, extra_prefs=self.notice_prefs)
        self.addCleanup(self.screenshot, m, self._testMethodName)
        self.wait_agent_ready(m)
        self.run_item(m, f"open {url}")
        self.on(m, "files")
        # The page closes as the server answers. Sooner, and there's no download;
        # later, and Firefox has already listed it.
        task = m.execute_script("""
            const pane = window.skinkPaneHost.selected();
            Services.obs.addObserver(function closing(channel) {
              if (!channel.QueryInterface(Ci.nsIHttpChannel).URI.spec.endsWith("now.txt")) return;
              Services.obs.removeObserver(closing, "http-on-examine-response");
              Services.tm.dispatchToMainThread(() => window.skinkPaneHost.close(String(pane.browserId)));
            }, "http-on-examine-response");
            return pane.skinkTask;
        """)
        self.download(m, "now")
        self.wait(lambda: self.notices(m), "the line, on its own task")
        self.assertEqual(m.execute_script("return window.skinkPaneHost.list()"), [], "its page is gone")
        m.execute_script("window.skinkPaneHost.view('another task')")
        self.assertEqual(self.notices(m), [], "not on another task")
        m.execute_script("window.skinkPaneHost.view(arguments[0])", script_args=[task])
        self.assertEqual(self.notices(m), ["now.txt downloaded to Saved here."])


def load_tests(loader, tests, pattern):
    """Only this file's own checks, not the ones UINext brings along."""
    return unittest.TestSuite(UIPages(name) for name in loader.getTestCaseNames(UIPages) if name in UIPages.__dict__)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(f"usage: {sys.argv[0]} <path to packaged app> [--output DIR] [unittest args...]")
    UIPages.app_src = Path(sys.argv[1])
    if not executable(UIPages.app_src).is_file():
        sys.exit("expected a packaged Skink Gecko.app, or the Linux app folder")
    output, rest = take_option(sys.argv[2:], "--output")
    UIPages.output = Path(output) if output else Path(__file__).resolve().parents[1] / "dist/e2e-results"
    UIPages.output.mkdir(exist_ok=True, parents=True)
    unittest.main(argv=["test_ui_pages", *rest], verbosity=2)
