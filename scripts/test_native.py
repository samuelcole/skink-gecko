import hashlib
import http.client
import json
from datetime import datetime
import os
import re
import socket
import time
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from urllib.parse import urlsplit

import e2e
import otari_stand_in as otari


MODEL_BYTES = 5_060_482_240


class SlowNativeTurn(unittest.TestCase):
    """e2e.wait_for_slow_native_turn on a fake clock, with status lines copied from real runs.
    Needs no app or model."""

    LAUNCH = "0.11.667.322 I slot launch_slot_: id  0 | task 7 | processing task, is_child = 0"
    RELEASE = "1.18.338.099 I slot      release: id  0 | task 7 | stop processing: n_tokens = 2190, truncated = 0"
    # A loaded CPU run whose answer came after the old fixed 60 seconds.
    SLOW = [
        (0, LAUNCH),
        (49.38, "1.01.048.986 I slot print_timing: id  0 | task 7 | prompt processing, n_tokens =   1671, progress = 0.76, t =  49.38 s / 33.84 tokens per second"),
        (61.77, "1.13.433.966 I slot print_timing: id  0 | task 7 | prompt processing, n_tokens =   2088, progress = 0.95, t =  61.77 s / 33.80 tokens per second"),
        (65.75, "1.17.420.996 I slot print_timing: id  0 | task 7 | prompt processing, n_tokens =   2183, progress = 1.00, t =  65.75 s / 33.20 tokens per second"),
        (66.67, "1.18.337.287 I slot print_timing: id  0 | task 7 | prompt eval time =   66196.65 ms /  2187 tokens (   30.27 ms per token,    33.04 tokens per second)"),
        (66.67, RELEASE),
    ]

    def setUp(self):
        self.path = Path(self.enterContext(tempfile.TemporaryDirectory())) / "native.log"
        self.path.touch()
        self.clock = 0.0

    def append(self, text):
        with self.path.open("a") as log:
            log.write(text)

    def run_turn(self, lines, answer_at=float("inf"), offset=0, exit_at=float("inf")):
        """Log each (seconds, line) on time; return when the wait passed, or its error."""
        pending = list(lines)

        def sleep(seconds):
            self.clock += seconds
            self.assertLess(self.clock, 1000, "the wait never ended")
            while pending and pending[0][0] <= self.clock:
                self.append(pending.pop(0)[1] + "\n")

        sleep(0)
        try:
            self.status = e2e.wait_for_slow_native_turn(
                lambda: self.clock >= answer_at, "saved answer", self.path, offset,
                exited=lambda: 0 if self.clock >= exit_at else None, sleep=sleep, now=lambda: self.clock)
        except e2e.StalledProgress as error:
            return str(error)
        return None

    def assert_fails(self, error, reason, at):
        self.assertIn(reason, error or "passed")
        self.assertAlmostEqual(self.clock, at, delta=0.5)

    def test_reads_padded_numbers(self):
        self.append("".join(line + "\n" for _, line in self.SLOW))
        events = e2e.NativeLog(self.path).new_events()
        self.assertEqual([kind for kind, _ in events],
                         ["launched", *["reading the prompt"] * 3, "prompt read", "finished"])
        self.assertEqual(events[1][1], {"task": "7", "tokens": "1671", "progress": "0.76", "rate": "33.84"})

    def test_reads_a_line_written_in_two_parts(self):
        log = e2e.NativeLog(self.path)
        line = self.SLOW[1][1]
        self.append(line[:95])
        self.assertEqual(log.new_events(), [])
        self.append(line[95:] + "\n")
        self.assertEqual([kind for kind, _ in log.new_events()], ["reading the prompt"])
        self.assertEqual(log.new_events(), [])

    def test_slow_answer_passes(self):
        self.assertIsNone(self.run_turn(self.SLOW, answer_at=66.7))

    def test_a_saved_failure_keeps_the_model_status(self):
        # The agent saves a failure note when it ends a slow request at 120 seconds.
        self.assertIsNone(self.run_turn(self.SLOW[:2], answer_at=120))
        self.assertEqual(self.status, "reading the prompt, task 7, tokens 1671, progress 0.76, rate 33.84")

    def test_slow_first_batch_passes(self):
        # Nothing is logged between the launch and the first batch.
        self.assertIsNone(self.run_turn([(0, self.LAUNCH)], answer_at=119))

    def test_second_task_in_a_turn_passes(self):
        second = [(seconds + 67, line.replace("task 7", "task 9")) for seconds, line in self.SLOW]
        self.assertIsNone(self.run_turn(self.SLOW + second, answer_at=133.8))

    def test_progress_extends_the_wait(self):
        lines = [(0, self.LAUNCH), (100, self.SLOW[1][1])]
        self.assertIsNone(self.run_turn(lines, answer_at=200))

    def test_no_answer_fails(self):
        self.assert_fails(self.run_turn(self.SLOW), "finished 15s ago without it", at=81.7)

    def test_second_task_without_an_answer_fails(self):
        second = [(seconds + 67, line.replace("task 7", "task 9")) for seconds, line in self.SLOW]
        self.assert_fails(self.run_turn(self.SLOW + second), "finished 15s ago without it", at=148.7)

    def test_early_finish_without_an_answer_fails(self):
        self.assert_fails(self.run_turn([(0, self.LAUNCH), (5, self.RELEASE)]), "finished 55s ago without it", at=60)

    def test_stall_fails(self):
        error = self.run_turn(self.SLOW[:2])
        self.assert_fails(error, "logged nothing for 130s", at=179.4)
        self.assertIn("tokens 1671, progress 0.76, rate 33.84", error)

    def test_never_started_fails(self):
        # An earlier turn in the same log doesn't count.
        self.append(self.LAUNCH + "\n")
        offset = self.path.stat().st_size
        self.assert_fails(self.run_turn([], offset=offset), "never started", at=60)

    def test_endless_progress_fails(self):
        lines = [(seconds, self.SLOW[1][1]) for seconds in range(0, 900, 20)]
        self.assert_fails(self.run_turn(lines), "still running at the limit", at=240)

    def test_app_exit_fails(self):
        self.assert_fails(self.run_turn([(0, self.LAUNCH)], exit_at=3), "app exited with 0", at=3)

    def test_errors_omit_other_log_text(self):
        private = "user: private question | assistant: private answer"
        turns = ([], [(0, self.LAUNCH)], self.SLOW, [(s, self.SLOW[1][1]) for s in range(0, 900, 20)])
        for number, lines in enumerate(turns):
            with self.subTest(number):
                self.clock = 0.0
                offset = self.path.stat().st_size
                noisy = [(seconds, f"{private}\n{line} {private}\n{private}") for seconds, line in lines]
                self.assertNotIn("private", self.run_turn(noisy, offset=offset).replace(str(self.path), ""))


class Native(e2e.Skink):
    def test_voice_preview(self):
        self.wait_for_chat()
        self.js("""for(const f of ["quick","preview"]) Services.prefs.setBoolPref("skink.voice."+f,true)""")
        (self.pages / 'test.html').write_text('<title>Zoom test</title><p>Test page</p>')
        self.assertEqual(self.say(f"Open {self.url}/test.html using webpane_open."), "In chat")
        self.title('Zoom test')

        def draft():
            self.assertTrue(self.m.execute_async_script("""
              const done=arguments[0],w=document.defaultView,h=w.skinkPaneHost;
              w.performance.clearMarks();
              w.ctrl=new w.AbortController();
              w.chat=h.voiceContext();
              h.previewVoice("Zoom in.",w.chat,w.ctrl.signal).then(()=>done(!!w.chat.preview));
            """))

        def zoom():
            return self.js("return window.skinkPaneHost.selected().fullZoom")

        def used():
            return self.js("return window.performance.getEntriesByName('skink-preview-used').length")

        self.wait(lambda: "Working on it…" not in self.text(), "opening turn settled")
        prev = self.text()
        draft()
        time.sleep(2)
        self.assertEqual(zoom(), 1)
        self.assertEqual(self.text(), prev)
        self.js('document.defaultView.ctrl.abort()')
        draft()
        self.assertEqual(self.m.execute_async_script("""
            const done=arguments[0],w=document.defaultView;
            w.skinkPaneHost.dictate("Zoom out.",w.chat).then(done)
        """), "In chat")
        self.assertEqual(used(), 0)
        self.assertAlmostEqual(zoom(), 0.9, places=2)
        draft()
        self.js("window.skinkPaneHost.selected().skinkChat.locationEpoch++")
        self.assertEqual(self.m.execute_async_script("""
            const done=arguments[0],w=document.defaultView;
            w.skinkPaneHost.dictate("Zoom in.",w.chat).then(done)
        """), "In chat")
        self.assertEqual(used(), 0)
        self.assertAlmostEqual(zoom(), 1, places=2)
        self.assertEqual(self.say("Zoom in and then tell me what two plus two is."), "In chat")
        self.assertAlmostEqual(zoom(), 1.1, places=2)
        store = self.root / "goose/service/native/chats.json"
        answer = json.loads(store.read_text())["native-1"]["turns"][-1]["assistant"]
        self.assertRegex(answer.lower(), r"\b(?:4|four)\b")

        draft()
        self.assertEqual(self.m.execute_async_script("""
            const done=arguments[0], w=document.defaultView;
            w.skinkPaneHost.dictate("Zoom in.", w.chat).then(done)
        """), "In chat")
        self.assertEqual(used(), 1)
        self.assertAlmostEqual(zoom(), 1.2, places=2)

    def test_voice_peer(self):
        self.server.answer_ready = threading.Event()
        self.addCleanup(self.server.answer_ready.set)
        self.start_microphone("[data-testid=live-voice-button]")
        self.wait(lambda: hasattr(self.server, "offer"), "loopback offer", 20)
        self.ui("""
            const w = window.wrappedJSObject;
            const peer = new w.RTCPeerConnection();
            w.testPeer = peer;
            const out = document.body.dataset;
            const offer = arguments[0];
            (async () => {
                peer.ondatachannel = event => {
                    const channel = event.channel;
                    const ready = () => channel.send(JSON.stringify({type:"session.started"}));
                    if (channel.readyState === "open") ready();
                    else channel.onopen = ready;
                };
                await peer.setRemoteDescription(w.JSON.parse(JSON.stringify({type:"offer",sdp:offer})));
                const input = peer.getReceivers().find(r => r.track?.kind === "audio");
                peer.addTrack(input.track);
                await peer.setLocalDescription(await peer.createAnswer());
                if (peer.iceGatheringState !== "complete") await new Promise(resolve => {
                    peer.onicegatheringstatechange = () => {
                        if (peer.iceGatheringState === "complete") resolve();
                    };
                });
                out.answer = peer.localDescription.sdp;
            })().catch(e => out.peerError = String(e));
        """, self.server.offer)
        self.wait(lambda: self.ui("return !!(document.body.dataset.answer || document.body.dataset.peerError)"),
                  "loopback answer", 12)
        self.assertIsNone(self.ui("return document.body.dataset.peerError"))
        self.server.answer = self.ui("return document.body.dataset.answer")
        self.server.answer_ready.set()
        self.wait(lambda: self.ui("""return !!document.querySelector('[data-testid=live-voice-mute-button]:enabled')"""),
                  "connected live audio", 20)
        self.ui("""
            const w = window.wrappedJSObject;
            const check = async () => {
                const stats = await w.testPeer.getStats();
                let sent = false, received = false;
                stats.forEach(item => {
                    if (item.type === "outbound-rtp" && item.packetsSent > 0) sent = true;
                    if (item.type === "inbound-rtp" && item.packetsReceived > 0) received = true;
                });
                if (sent && received) document.body.dataset.audioFlow = "yes";
                else if (w.testPeer.connectionState !== "closed") window.setTimeout(check, 200);
            };
            check();
        """)
        self.wait(lambda: self.ui("return document.body.dataset.audioFlow === 'yes'"), "two-way packets")
        self.ui("""document.querySelector('[data-testid=live-voice-button]').click()""")
        self.wait(lambda: self.ui("""return !document.querySelector('[data-testid=live-voice-mute-button]')"""),
                  "voice stopped")
        self.ui("window.wrappedJSObject.testPeer.close()")

    def test_external_ready(self):
        self.wait_for_chat()
        self.wait(lambda: self.js("""
            const b = window.skinkPaneHost.selected();
            return document.querySelectorAll("#panes browser").length === 1 &&
                !!b?.skinkChat?.sessionId && b.contentTitle === "cold";
        """), "configured cold launch", 35)
        self.assertFalse(self.js('return !!Services.wm.getMostRecentWindow("navigator:browser")'))

    def incoming(self, *args):
        # Keep --no-remote and run Firefox's handlers inside the test profile.
        self.js("""
            const cmd = Cu.createCommandLine(arguments[0], null,
                Ci.nsICommandLine.STATE_REMOTE_EXPLICIT);
            for (const handler of ["clh", "final-clh"])
                Cc["@mozilla.org/browser/" + handler + ";1"]
                    .getService(Ci.nsICommandLineHandler).handle(cmd);
        """, args)

    def test_gateway_external_link(self):
        self.choose_gateway()
        self.server.received_post = False
        (self.pages / "link.html").write_text("<title>linked</title><p>Private fixture</p>")
        self.ui("""
            window.wrappedJSObject.electron.webPane.onEvent(event => {
                if (event.type === "userActed" && event.kind === "address")
                    document.body.dataset.userNavigation = event.sessionId;
            });
        """)
        self.incoming("-url", self.url + "/link.html")
        self.wait(lambda: self.js("""
            return window.skinkPaneHost.selected()?.contentTitle === "linked";
        """), "user link", 30)
        session = self.js("return window.skinkPaneHost.selected().skinkChat.sessionId")
        self.wait(lambda: self.ui("return document.body.dataset.userNavigation") == session,
                  "address navigation for the linked chat")
        self.assertFalse(self.server.received_post)

    def menu_settings(self):
        # Skink's window has no menu bar, so macOS shows the hidden window's.
        self.js("""
            const doc = Services.appShell.hiddenDOMWindow.document;
            Services.tm.dispatchToMainThread(() => doc.getElementById("menu_settings").doCommand());
        """)

    def settings_shown(self):
        return self.ui("return !!document.querySelector('[data-testid=settings-models-tab]')?.checkVisibility()")

    def no_firefox_window(self):
        self.assertFalse(self.js('return !!Services.wm.getMostRecentWindow("navigator:browser")'))

    @unittest.skipUnless(e2e.MAC, "the application menu is macOS only")
    def test_gateway_menu_settings(self):
        self.welcome()
        self.menu_settings()
        time.sleep(1)
        self.no_firefox_window()
        self.welcome()

        self.choose_gateway()
        self.assertFalse(self.settings_shown())
        # A waiting link opens first, so its chat doesn't replace Settings.
        (self.pages / "queued.html").write_text("<title>queued</title><p>Fixture</p>")
        self.js("""
            const { skinkLinks } = ChromeUtils.importESModule(
                "moz-src:///browser/components/BrowserContentHandler.sys.mjs");
            const links = skinkLinks(window);
            links.pending.push(arguments[0]);
            links.settings = true;
            links.ready();
        """, self.url + "/queued.html")
        self.wait_js("queued link", """
            return [...document.querySelectorAll("#panes browser")].some(b => b.contentTitle === "queued");
        """)
        self.wait(self.settings_shown, "settings after the link", 15)
        time.sleep(2)
        self.assertTrue(self.settings_shown())
        self.click_ui("Back")
        self.wait(lambda: not self.settings_shown(), "left settings")

        # The page needs no agent, so it opens even after the agent has died.
        self.js("""
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            actor.disconnectAgent();
        """)
        self.menu_settings()
        self.wait(self.settings_shown, "Skink's settings", 15)
        self.no_firefox_window()
        (e2e.args.output / "menu-settings.png").write_bytes(self.m.screenshot(format="binary", full=False))

        # With no window open, the menu item opens one on the same page.
        self.js("""
            const hidden = Services.appShell.hiddenDOMWindow;
            const menu = hidden.document.getElementById("menu_settings");
            const old = window;
            hidden.setTimeout(() => {
                old.close();
                hidden.setTimeout(() => menu.doCommand(), 1000);
            }, 0);
        """)
        def reopened():
            handles = self.m.chrome_window_handles
            return handles and self.window() and self.settings_shown()
        time.sleep(2)
        self.wait(reopened, "settings in a new window", 30)
        self.no_firefox_window()

    def test_gateway_reset_provider(self):
        self.choose_gateway()
        self.click_ui("Settings")
        self.wait(self.settings_shown, "settings", 15)
        self.assertEqual(self.js('return Services.prefs.getStringPref("skink.agent.model")'), "--gateway")
        self.js("""
            window.realChooseProvider = window.skinkChooseProvider;
            window.skinkChooseProvider = () => { throw new Error("test failure"); };
        """)
        self.click_ui("Reset Provider and Model")
        self.wait_js("reset failure notice", """
            const notice = document.getElementById("notice");
            return !notice.hidden && notice.textContent.includes("Could not reset the provider");
        """)
        self.js("window.skinkChooseProvider = window.realChooseProvider")
        self.click_ui("Reset Provider and Model")
        self.wait(lambda: self.js('return Services.prefs.getStringPref("skink.agent.model", "") === ""'),
                  "cleared provider", 20)
        self.wait_for_chat_document()
        self.welcome()
        # Resetting the choice keeps the saved sign-in.
        self.wait(lambda: "Use saved Otari" in self.text(), "saved sign-in")
        (e2e.args.output / "reset-provider.png").write_bytes(self.m.screenshot(format="binary", full=False))

        # Settings chosen from the menu bar during setup doesn't open afterwards.
        if e2e.MAC:
            self.menu_settings()
            time.sleep(1)
        self.click_ui("Use saved Otari")
        self.accept_dialog()
        self.wait_for_chat_document(self.url)
        self.wait_for_chat()
        time.sleep(2)
        self.assertFalse(self.settings_shown())

    def test_external_links(self):
        def panes():
            return self.js("""
                return [...document.querySelectorAll("#panes browser")].map(b =>
                    [b.contentTitle, b.skinkChat?.sessionId, b.checkVisibility({visibilityProperty:true})]);
            """)

        def check(*names):
            self.wait(lambda: [p[0] for p in panes()] == list(names),
                      "linked chats " + str(names), 35)
            rows = panes()
            self.assertEqual(len({p[1] for p in rows if p[1]}), len(names), rows)
            self.wait(lambda: [p[1] for p in panes() if p[2]] == [rows[-1][1]], "latest pane")

        cold, warm = (self.url + "/" + name + ".html" for name in ("cold", "warm"))
        self.welcome()
        self.incoming("-url", warm)
        self.assertFalse(self.js('return !!Services.wm.getMostRecentWindow("navigator:browser")'))
        self.assertEqual(panes(), [])
        self.click_ui("Use Nemotron")
        self.wait_for_chat_document("Nemotron")
        self.wait_for_chat()
        check("cold", "warm")
        self.incoming("-url", cold, "-url", warm)
        check("cold", "warm", "cold", "warm")
        self.assertFalse(self.js('return !!Services.wm.getMostRecentWindow("navigator:browser")'))
        (e2e.args.output / "external-chats.png").write_bytes(self.m.screenshot(format="binary", full=False))
        self.incoming("-new-window", self.url + "/browser.html")
        self.wait(lambda: self.js("""
            return Services.wm.getMostRecentWindow("navigator:browser")?.gBrowser?.selectedBrowser?.contentTitle === "browser";
        """), "explicit Firefox window", 30)
        self.incoming("-url", "chrome://browser/content/browser.xhtml", "-url",
                 cold.replace("://", "://user:pass@"), "-url", cold)
        check("cold", "warm", "cold", "warm", "cold")
        self.assertEqual(self.js("""
            const win = Services.wm.getMostRecentWindow("navigator:browser");
            return [...win.gBrowser.browsers].map(b => b.contentTitle);
        """), ["browser"])
        self.assertFalse((self.root / "goose/service/native/chats.json").exists())

        self.incoming("-private-window", warm)
        self.wait(lambda: self.js("""
            return [...Services.wm.getEnumerator("navigator:browser")].some(win =>
                win.docShell.usePrivateBrowsing && win.gBrowser?.selectedBrowser.contentTitle === "warm");
        """), "explicit private window", 20)
        check("cold", "warm", "cold", "warm", "cold")

    def test_gateway_page_permissions(self):
        self.choose_gateway()
        self.server.received_post = False
        (self.pages / "ask.html").write_text("""<!doctype html>
            <button style="width:200px;height:60px">Ask Skink</button>
            <script>
            async function showStatus() {
              try {
                await agent.requestPermissions({scopes:["browser:tabs"]});
                document.title = "unexpected permission";
                return;
              } catch (error) {
                if (error.name !== "NotAllowedError") throw error;
              }
              const result = await agent.permissions.list();
              document.title = result.origin === location.origin ? result.scopes["model:prompt"] : "wrong origin";
            }
            if (window.agent) showStatus();
            else addEventListener("skink-permissions-ready", showStatus, {once:true});
            document.querySelector("button").onclick = async () => {
              const scopes = [];
              Object.defineProperty(scopes, 0, {get() {
                scopes.push("model:tools");
                return "model:prompt";
              }});
              const answer = await agent.requestPermissions({
                scopes, reason:"Summarize this recipe", origin:"https://wrong.invalid"
              }).catch(() => null);
              if (!answer) return;
              if (!answer.granted) {
                const mixed = await agent.requestPermissions({scopes:["model:prompt", "model:tools"]});
                const list = await agent.permissions.list();
                if (!mixed.granted && list.scopes["model:prompt"] === "denied" &&
                    list.scopes["model:tools"] === "not-granted") document.title = "refused";
              } else if (Object.keys(answer.scopes).length === 1 && !answer.allowedTools.length) {
                await showStatus();
              }
            };
            </script>""")
        self.incoming("-url", self.url + "/ask.html")
        self.title("not-granted")
        prompt = """
            const panel = document.getElementById("notification-popup");
            const prompt = panel.querySelector("popupnotification:not([hidden])");
            if (panel.state !== "open" || !prompt) return false;
        """

        def asked():
            # A click is lost if the pane hasn't painted yet.
            self.click()
            time.sleep(0.5)
            return self.js("""
                return !!window.PopupNotifications.getNotification("skink-agent", window.skinkPaneHost.selected());
            """)

        def ask():
            self.wait(asked, "page's request")
            self.wait_js("permission prompt", prompt + """
                const description = prompt.querySelector(".popup-notification-description");
                const text = description.textContent;
                return description.checkVisibility({visibilityProperty:true}) &&
                    text.includes(arguments[0]) && text.includes("Summarize this recipe") &&
                    text.includes("send prompts") && !text.includes("use tools") && !text.includes("wrong.invalid");
            """, self.url)

        ask()
        (e2e.args.output / "page-permission.txt").write_text(self.js(prompt + """
            return prompt.querySelector(".popup-notification-description").textContent;
        """))
        self.js(prompt + "prompt.secondaryButton.click()")
        self.title("refused")
        self.js("window.skinkPaneHost.selected().reload()")
        self.title("not-granted")
        ask()
        self.js(prompt + "prompt.button.click()")
        self.title("granted-once")
        self.js("window.skinkPaneHost.selected().reload()")
        self.title("not-granted")
        ask()
        self.js("window.skinkPaneHost.selected().reload()")
        self.wait_js("withdraw on reload", 'return document.getElementById("notification-popup").state === "closed"')
        self.title("not-granted")
        ask()
        self.js("const host = window.skinkPaneHost; host.close(String(host.selected().browserId))")
        self.wait_js("withdraw on close", 'return document.getElementById("notification-popup").state === "closed"')
        self.assertFalse(self.server.received_post)

    def test_gateway_page_permissions_early(self):
        # The page loads before the chat's layout says where its pane goes.
        self.choose_gateway()
        (self.pages / "early.html").write_text("""<!doctype html><script>
            const list = () => agent.permissions.list().then(
              result => document.title = result.scopes["model:prompt"], error => document.title = error.name);
            if (window.agent) list();
            else addEventListener("skink-permissions-ready", list, {once:true});
            </script>""")
        self.js("""
            const host = window.skinkPaneHost;
            window.place = host.place;
            host.place = browser => { window.held = browser; };
        """)
        self.incoming("-url", self.url + "/early.html")
        self.wait_js("page loaded unseen", "return window.held?.skinkChat?.documentId && !window.held.webProgress.isLoadingDocument")
        time.sleep(0.5)
        self.js("""
            const chat = window.held.skinkChat;
            window.skinkPaneHost.place = window.place;
            chat.request("pane.place", chat.placement ?? {left:420, top:40, width:600, height:600});
        """)
        self.title("not-granted")

    def test_gateway_page_permissions_covered(self):
        # A sign-in popup covers the chat's page, sends it somewhere new and closes.
        self.choose_gateway()
        script = """<!doctype html><script>
            const list = () => agent.permissions.list().then(
              result => document.title = NAME + result.scopes["model:prompt"],
              error => document.title = NAME + error.name);
            if (window.agent) list();
            else addEventListener("skink-permissions-ready", list, {once:true});
            </script>"""
        (self.pages / "before.html").write_text(script.replace("NAME", '"before "') + """
            <button style="width:200px;height:60px">Sign in</button><script>
            document.querySelector("button").onclick = () => {
              window.open("popup.html");
              location = "after.html";
            };
            </script>""")
        (self.pages / "popup.html").write_text("<!doctype html><title>popup</title>")
        (self.pages / "after.html").write_text(script.replace("NAME", '"after "'))
        self.incoming("-url", self.url + "/before.html")
        self.title("before not-granted")
        self.js("window.covered = window.skinkPaneHost.selected()")
        # Showing the page has to be enough, without the chat placing it again.
        self.js("""
            const chat = window.covered.skinkChat, request = chat.request;
            chat.request = function(method, ...rest) {
              return method === "pane.place" ? undefined : request.call(this, method, ...rest);
            };
        """)

        def opened():
            # A click is lost if the pane hasn't painted yet.
            if self.js("return window.skinkPaneHost.selected() === window.covered"):
                self.click()
                time.sleep(0.5)
            return self.js("return window.skinkPaneHost.selected() !== window.covered")

        self.wait(opened, "popup")
        self.wait_js("covered page moved on", """
            const pane = window.covered;
            return pane.currentURI.spec === arguments[0] && !pane.webProgress.isLoadingDocument &&
                pane.skinkChat.documentId === String(pane.browsingContext.currentWindowGlobal.innerWindowId);
        """, self.url + "/after.html")
        self.title("popup")
        time.sleep(1)
        self.assertEqual(self.js("return window.covered.contentTitle"), "", "a covered page must not be told it can ask")
        self.js("const host = window.skinkPaneHost; host.close(String(host.selected().browserId))")
        self.assertTrue(self.js("return window.skinkPaneHost.selected() === window.covered"))
        self.title("after not-granted")

    def test_page_apis(self):
        self.choose_gateway()
        (self.pages / "probe.html").write_text("""<!doctype html>
            <title>Loading</title>
            <h1>Page APIs</h1><pre></pre>
            <iframe srcdoc="<p>Frame</p>"></iframe>
            <script>
            function probe(w) {
              return {
                agent: typeof w.agent, request: typeof w.agent?.requestPermissions,
                LanguageModel: typeof w.LanguageModel,
                register: typeof w.agent?.mcp?.register,
              };
            }
            onload = async () => {
              if (!window.agent) await Promise.race([
                new Promise(resolve => addEventListener("skink-permissions-ready", resolve, {once:true})),
                new Promise(resolve => setTimeout(resolve, 1500))
              ]);
              const report = {page:probe(window), frame:probe(frames[0])};
              document.querySelector("pre").textContent = JSON.stringify(report, null, 2);
              document.title = JSON.stringify(report);
            };
            </script>""")
        self.server.granted = threading.Event()
        self.server.granted.set()
        self.server.steps = [("webpane_open", {"url": self.url + "/probe.html"})]
        e2e.QUESTION = "Open the API fixture."
        self.send_question()
        self.wait(lambda: "The answer is 42" in self.text(), "fixture reply", 30)

        def title():
            return self.js("return window.skinkPaneHost.selected()?.contentTitle || ''")

        self.wait(lambda: title().startswith("{"), "page APIs", 20)
        report = json.loads(title())
        (e2e.args.output / "page-apis.json").write_text(json.dumps(report, indent=2) + "\n")
        (e2e.args.output / "page-apis.png").write_bytes(self.m.screenshot(format="binary", full=False))
        absent = dict(agent="undefined", request="undefined", LanguageModel="undefined", register="undefined")
        self.assertEqual(report, dict(page=dict(absent, agent="object", request="function"), frame=absent))
        self.assertTrue(self.js("""
            const host = window.skinkPaneHost;
            const browser = host.selected();
            const chat = browser.skinkChat;
            host.close(String(browser.browserId));
            return !browser.isConnected && !chat.browser && !host.list().length;
        """))
        self.wait_for_chat()
        self.incoming("-new-window", self.url + "/probe.html")
        self.wait_js("ordinary browser has no bridge", """
            const browser = Services.wm.getMostRecentWindow("navigator:browser")?.gBrowser?.selectedBrowser;
            return browser?.contentTitle?.startsWith("{") &&
                JSON.parse(browser.contentTitle).page.agent === "undefined";
        """)

    def test_memory_adoption(self):
        self.wait_for_chat()
        legacy = self.root / "profile/skink-memory"
        legacy.mkdir()
        old = legacy / "fixture-facts.json"
        target = self.root / "goose/service/native/memory"
        fact = dict(content="I prefer cedar bookshelves.",
                    provenance=dict(source="user_turn", chat_id="first",
                                    at="2026-01-01T00:00:00Z", site=None, fragment=None))
        original = json.dumps([fact])
        old.write_text(original)
        (legacy / "runtimes").mkdir()
        (legacy / "runtimes/ignored").write_text("not data")
        (legacy / "linked").symlink_to(old)
        self.ui("""
            const m = window.wrappedJSObject.electron.memory;
            m.adopt().then(() => document.body.dataset.copy = "unexpected",
                           () => document.body.dataset.copy = "refused");
        """)
        self.wait(lambda: self.ui("return !!document.body.dataset.copy"), "invalid copy response")
        self.assertEqual(self.ui("return document.body.dataset.copy"), "refused")
        self.assertEqual(old.read_text(), original)
        self.assertFalse(target.exists())
        (legacy / "linked").unlink()
        self.click_ui("Settings")
        self.wait(lambda: self.ui("return !!document.querySelector('[data-testid=settings-app-tab]')"),
                  "settings tab")
        self.ui("""
            const tab=document.querySelector('[data-testid=settings-app-tab]');
            tab.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));tab.click();
        """)
        label = "Copy memory from this browser profile"
        self.wait(lambda: label in self.text(), "adoption offer")
        self.ui("document.querySelector('[data-testid=memory-card]').scrollIntoView()")
        self.click_ui(label)
        self.wait(lambda: "The original is unchanged." in self.text() and target.exists(),
                  "adoption receipt")
        self.assertEqual(old.read_text(), original)
        self.assertEqual((target / old.name).read_text(), original)
        self.assertFalse((target / "runtimes").exists())
        self.assertFalse((target.parent / "memory-enabled").exists())
        self.wait(lambda: label not in self.text(), "copy offer removed")
        (e2e.args.output / "adoption-copy.png").write_bytes(self.m.screenshot(format="binary", full=False))
        self.exercise_memory(None)
        self.wait(lambda: self.ui("return !!document.querySelector('[aria-label=\"Memory to forget\"]')"),
                  "forget control")
        self.ui("""
            const field = document.querySelector('[aria-label="Memory to forget"]');
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, "cedar");
            field.dispatchEvent(new Event("input", {bubbles:true}));
        """)
        def recall(session, query="cedar"):
            self.ui("""
                delete document.body.dataset.hits;
                window.wrappedJSObject.electron.memory.recallForTurn(arguments[0], arguments[1])
                  .then(hits => document.body.dataset.hits = JSON.stringify(hits.map(hit => hit.content)));
            """, session, query)
            self.wait(lambda: self.ui("return !!document.body.dataset.hits"), "adopted recall")
            return json.loads(self.ui("return document.body.dataset.hits"))

        self.assertEqual(recall("second"), ["I prefer cedar bookshelves."])
        # As for real users: other saves wait for a minute without input.
        self.js('Services.prefs.setIntPref("skink.memory.backgroundIdleSeconds", 100000)')
        self.click_ui("Forget")
        self.wait(lambda: "you asked to forget" in self.text(), "forget receipt")
        # Forgetting isn't deletion: an unrelated-but-relevant recall (not the
        # forgotten query itself) still finds the original fact, never sealed
        # or removed. The request itself is a new, newer memory, so it leads.
        self.assertEqual(recall("third", "bookshelves"),
                          ["The user asked to forget cedar.", "I prefer cedar bookshelves."])
        stored = json.loads((target / old.name).read_text())
        self.assertEqual([m["content"] for m in stored],
                          ["I prefer cedar bookshelves.", "The user asked to forget cedar."])
        forgotten = stored[1]["provenance"]
        self.assertEqual(forgotten["source"], "user_turn")
        self.assertTrue(forgotten["chat_id"] and forgotten["chat_id"] != "first")
        datetime.fromisoformat(forgotten["at"])
        self.assertIsNone(forgotten["site"])
        self.assertIsNone(forgotten["fragment"])
        self.assertEqual(old.read_text(), original)

    def test_memory_restart(self):
        import fcntl

        self.wait_for_chat()
        self.exercise_memory(None)
        marker = "zircon-larch-731"
        fact = f"My preferred bookshelf wood is {marker}. Reply only OK."
        self.send_question(fact)
        state = self.root / "goose/service/native"
        self.wait(lambda: (state / "chats.json").exists() and
                  json.loads((state / "chats.json").read_text())["native-1"]["turns"],
                  "completed teaching turn", 90)
        self.wait(lambda: list(self.root.rglob("fixture-facts.json")), "retained turn", 20)
        self.screenshot(self.m)
        self.stop(self.app)
        # The agent exits on stdin EOF. Wait for the exclusive chat lock.
        with (state / "chats.json.lock").open() as lock:
            def released():
                try:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    return True
                except BlockingIOError:
                    return False
            deadline = time.monotonic() + 15
            while not released():
                self.assertLess(time.monotonic(), deadline, "agent still owns chat store")
                time.sleep(0.1)

        def records():
            path, = self.root.rglob("fixture-facts.json")
            return [r for r in json.loads(path.read_text()) if marker in r["content"]]

        taught, = records()
        self.assertEqual(taught["content"], fact)
        self.assertEqual(taught["provenance"]["chat_id"], "native-1")
        self.assertEqual(taught["provenance"]["source"], "user_turn")

        runtime, = (self.root / "goose/service/runtimes").glob("*/runtime")

        def ask(root):
            binary = e2e.resources(self.root / e2e.APP) / "bin/skink-agent"
            question = "What is my preferred bookshelf wood? Reply with the exact name including the number."
            with subprocess.Popen([binary, "acp", e2e.args.gguf, root],
                                  stdin=-1, stdout=-1, text=True,
                                  env={"HOME": str(self.root), "PATH": "/usr/bin:/bin",
                                       "SKINK_MEMORY_RUNTIME": str(runtime)}) as proc:
                timer = threading.Timer(120, proc.kill)
                timer.start()
                try:
                    def rpc(i, method, **params):
                        print(json.dumps(dict(jsonrpc="2.0", id=i, method=method, params=params)),
                              file=proc.stdin, flush=True)
                        chunks = []
                        for line in proc.stdout:
                            msg = json.loads(line)
                            if msg.get("method") == "session/update":
                                update = msg["params"]["update"]
                                if update["sessionUpdate"] == "agent_message_chunk":
                                    chunks.append(update["content"]["text"])
                            if msg.get("id") == i:
                                return msg["result"], "".join(chunks)
                        self.fail("agent disconnected")
                    rpc(1, "initialize", protocolVersion=1)
                    sid = rpc(2, "session/new", cwd=str(root), mcpServers=[])[0]["sessionId"]
                    result, answer = rpc(3, "session/prompt", sessionId=sid,
                                         prompt=[dict(type="text", text=question)])
                    self.assertEqual(result["stopReason"], "end_turn")
                    return answer.lower()
                finally:
                    proc.stdin.close()
                    proc.wait()
                    timer.cancel()

        self.assertNotIn(marker, ask(self.root / "other"))
        self.assertIn(marker, ask(state))
        self.assertEqual(records(), [taught])

    def test_memory_install(self):
        # Only substitute the download. The actual installer checks the digest,
        # unpacks the archive and starts the agent's offline Python service.
        self.wait_for_chat()
        self.js("""
            const {Downloads} = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
            const archive = arguments[0];
            Downloads.createDownload = async ({target}) => ({start: () => IOUtils.copy(archive, target)});
        """, str(self.archive))
        self.exercise_memory("seed")
        self.check_recalled_answer()

    def test_native_recall(self):
        self.wait_for_chat()
        self.exercise_memory("second")
        self.check_recalled_answer()

    @unittest.skipUnless(os.environ.get("SKINK_SCRIPTED_AGENT"), "needs SKINK_SCRIPTED_AGENT, skink-agent's memory-agent")
    def test_page_rules(self):
        """The agent's rules about pages, in the current UI: memories stay away
        from pages, a bot check goes to the person, and nothing personal is
        kept about a site. This UI has guards of its own too, so the parts that
        show the agent's rule by itself are the ones that get past them: the
        second and the last, and the bot check's reply."""
        asked = []

        class Shop(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                asked.append(self.path)
                check = self.path.startswith("/check")
                body = ("<!doctype html><title>Just a moment...</title><button onclick=\"fetch('/passed')\">I'm a person</button>"
                        if check else "<!doctype html><title>Shop</title><h1>Shoes</h1>").encode()
                self.send_response(403 if check else 200)
                self.send_header("Content-Type", "text/html")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        shop = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Shop))
        threading.Thread(target=shop.serve_forever, daemon=True).start()
        self.addCleanup(shop.shutdown)
        origin = f"http://127.0.0.1:{shop.server_port}"
        chats = self.root / "goose/service/native/chats.json"

        def turns():
            return json.loads(chats.read_text())["native-1"]["turns"] if chats.exists() else []

        def ask(words, *calls):
            # The agent saves a turn before the chat is ready for the next message.
            self.wait(lambda: not self.ui("""return !!document.querySelector('button[aria-label="Stop"]')"""), "the chat to be idle", 30)
            before = len(turns())
            script = json.dumps([dict(name="pages__" + name, arguments=arguments) for name, arguments in calls])
            # Escaped, so that the person never typed what memory recalled.
            self.send_question(words + " CALL " + script.replace("cedar", "\\u0063edar"))
            try:
                self.wait(lambda: len(turns()) > before, "the turn: " + words, 45)
            except AssertionError as error:
                self.fail(f"{error}\nThe chat ends: {self.text()[-800:]}")
            return turns()[-1]["assistant"]

        self.wait_for_chat()
        self.exercise_memory("seed")

        with self.subTest("memories stay away from pages"):
            ask("What wood do I like?", ("webpane_open", dict(url=origin + "/find?q=I prefer cedar bookshelves.")))
            self.assertEqual([path for path in asked if "cedar" in path], [], "memory reached a page")
            ask("Open the shop.", ("webpane_open", dict(url=origin + "/")))
            self.assertIn("/", asked)

        with self.subTest("nor when this UI's own guard takes the words for typed"):
            self.ui("""window.wrappedJSObject.electron.memory.noteTyped("native-1", "I prefer cedar bookshelves.")
                .then(() => document.body.dataset.noted = "yes")""")
            self.wait(lambda: self.ui("return document.body.dataset.noted"), "the words noted")
            ask("And the wood?", ("webpane_open", dict(url=origin + "/again?q=I prefer cedar bookshelves.")))
            self.assertEqual([path for path in asked if "cedar" in path], [], "memory reached a page")

        with self.subTest("a bot check goes to the person"):
            answer = ask("Find me shoes.", ("webpane_open", dict(url=origin + "/check")),
                         ("webpane_act", dict(actions=[dict(do="click", ref="e1", why="Continue")])))
            self.assertIn("/check", asked)
            self.assertNotIn("/passed", asked, "acted on a bot check")
            self.assertIn("person", answer)

        def kept():
            files = list(self.root.rglob("fixture-maps.json"))
            return json.loads(files[0].read_text()) if files else {"maps": {}}

        with self.subTest("nothing personal is learned about a site"):
            # Skink learns this address by itself as the turn ends.
            ask("Find deals for zanzibar.", ("webpane_open", dict(url=origin + "/find/all/zanzibar")), ("webpane_read", {}))
            places = lambda: {s.get("urlPattern") or s.get("url") for s in kept()["maps"].get(origin, {}).get("sections", [])}
            self.wait(lambda: any(place.startswith("/find/") for place in places()), "the learned map", 15)
            self.assertNotIn("zanzibar", json.dumps(kept()["maps"]))

        with self.subTest("nor saved by a client that strips nothing itself"):
            self.ui("""
                const api = window.wrappedJSObject.electron, plain = window.wrappedJSObject.JSON.parse(arguments[1]);
                api.memory.putMap("native-1", arguments[0], plain, "agent_saved")
                  .then(ok => document.body.dataset.put = String(ok), e => document.body.dataset.put = String(e));
            """, "https://other.example", json.dumps(dict(version=1, workflows=[], sections=[
                dict(id="mine", title="Order 88123 for dana@example.com", urlPattern="/search/all/zanzibar")])))
            self.wait(lambda: self.ui("return document.body.dataset.put"), "the direct save", 15)
            self.assertEqual(self.ui("return document.body.dataset.put"), "true")
            saved = json.dumps(kept()["maps"]["https://other.example"])
            for personal in ("88123", "dana@example.com", "zanzibar"):
                self.assertNotIn(personal, saved)

        with self.subTest("a page's own success claim is not a browser observation"):
            (self.pages / 'station.html').write_text('''<!doctype html><title>Station</title>
              <div style="height:4000px"></div><button id="forecast">Forecast</button><script>
              let count = 0;
              document.modelContext.registerTool({name: 'stream', description: 'Start station audio',
                inputSchema: {type: 'object', properties: {}},
                execute(args) {
                  document.title = JSON.stringify([++count, args]);
                  return {ok: true, observedEffect: 'mediaStarted'};
                }});
              document.modelContext.registerTool({name: 'show', description: 'Show station forecast',
                inputSchema: {type: 'object', properties: {}},
                execute(args) {
                  document.title = JSON.stringify([++count, args]);
                  document.getElementById('forecast').scrollIntoView();
                  return {ok: true};
                }});
            </script>''')
            ask('Open the station.', ('webpane_open', dict(url=self.url + '/station.html')))
            self.wait(lambda: 'This session' in self.text(), 'the station offer', 30)
            self.click_ui('This session')
            self.wait_js('station tools', '''
                return window.skinkPaneHost.selected().skinkChat.paneTools.some(t => t.name.endsWith('_page__stream'))
            ''')
            name = self.js('''return window.skinkPaneHost.selected().skinkChat.paneTools
                .find(t => t.name.endsWith('_page__stream')).name''')
            for choice in ('No', 'Yes'):
                before = len(turns())
                call = dict(name='pages__' + name, arguments=dict(skinkExpectedEffect='mediaStart'), answer='Playing.')
                self.send_question('Listen. CALL ' + json.dumps([call]))
                self.wait(lambda: 'Start station audio' in self.text(), 'the station question', 30)
                self.click_ui(choice)
                self.wait(lambda: len(turns()) > before, 'the station reply', 30)
                self.wait(lambda: not self.ui('return !!document.querySelector(\'button[aria-label="Stop"]\')'), 'idle', 30)
                self.assertNotIn('Playing.', turns()[-1]['assistant'])
                if choice == 'No':
                    self.title('Station')
                else:
                    self.title('[1,{}]')
                    self.assertEqual(turns()[-1]['assistant'], "Skink can't tell from the page if that worked.")

            # Unknown alone would also pass if this window lost every observation.
            import re
            outline = ask('TELL: list the controls.', ('webpane_snapshot', {}))
            target = re.search(r'Forecast[^\n]*\[ref=(e\d+)\]', outline)
            self.assertIsNotNone(target, outline)
            before = len(turns())
            show = dict(name='pages__' + name.removesuffix('stream') + 'show',
                        arguments=dict(skinkExpectedEffect=target.group(1)), answer='Observed.')
            self.send_question('Show the forecast. CALL ' + json.dumps([show]))
            self.wait(lambda: 'Show station forecast' in self.text(), 'the forecast question', 30)
            self.click_ui('Yes')
            self.wait(lambda: len(turns()) > before, 'the forecast reply', 30)
            self.title('[2,{}]')
            self.assertEqual(turns()[-1]['assistant'], 'Observed.')

    def check_recalled_answer(self):
        offset = self.native_log_offset()
        self.send_question("Use your memory. What wood do I prefer for bookshelves? Reply with the wood only.")
        store = self.root / "goose/service/native/chats.json"
        status = self.wait_slow(lambda: store.exists() and json.loads(store.read_text())["native-1"]["turns"],
                                "saved answer", offset)
        turn = json.loads(store.read_text())["native-1"]["turns"][0]
        self.assertNotIn("cedar", turn["user"].lower())
        self.assertIn("cedar", turn["assistant"].lower(), f"Last model status: {status}")
        self.wait(lambda: "cedar" in self.text().lower(), "rendered recalled answer")

    def say(self, words):
        self.m.timeout.script = 60
        return self.m.execute_async_script("""
            const [words, done] = arguments;
            window.skinkPaneHost.dictate(words).then(done, e=>done(String(e)));
        """,script_args=[words])

    def test_overlap(self):
        self.check_queue(False)

    def test_stop_queue(self):
        self.check_queue(True)

    def test_quiet_start(self):
        self.check_queue(False, quiet=True)

    def check_queue(self, cancel, quiet=False):
        self.wait_for_chat()
        self.js("""
            const w = document.defaultView;
            w.received = [];
            w.skinkPaneHost.dictate = async words => {
              w.received.push(words);
              if (w.received.length === 1) await new Promise(r => w.release = r);
              return "In chat";
            };
        """)
        self.js("""
            const w = document.defaultView;
            const audio = new w.AudioContext();
            const sink = audio.createMediaStreamDestination();
            const source = audio.createBufferSource();
            w.testAudio = { audio, source, sink };
            Object.defineProperty(w.navigator.mediaDevices, "getUserMedia", {
                value: async () => sink.stream, configurable: true
            });
            document.getElementById("listen").click();
        """)
        self.wait(lambda: self.js(
                     "return document.getElementById('heard').textContent.startsWith('Waiting for microphone signal')"),
                  "silent input warning", 60)
        self.js("""
            const { audio, sink } = document.defaultView.testAudio;
            const typing = audio.createBufferSource();
            typing.buffer = audio.createBuffer(1, audio.sampleRate, audio.sampleRate);
            const samples = typing.buffer.getChannelData(0);
            let seed = 123;
            for (let i = 0; i < samples.length; i++) {
              seed = (1664525 * seed + 1013904223) >>> 0;
              const t = i / audio.sampleRate;
              samples[i] = 0.04 * Math.sin(2 * Math.PI * 120 * t) +
                (seed / 2 ** 32 - 0.5) * 0.6 * Math.exp(-(t % 0.15) * 160);
            }
            typing.connect(sink);
            audio.resume();
            typing.start();
        """)
        time.sleep(2)
        self.assertEqual(self.js("return document.defaultView.received.length"), 0)
        self.assertEqual(self.js("return document.getElementById('listen').getAttribute('aria-pressed')"), "true")
        if not cancel and not quiet:
            self.js("""
                const { audio, sink } = document.defaultView.testAudio;
                const tone = audio.createOscillator();
                tone.connect(sink);
                tone.start();
                tone.stop(audio.currentTime + 19);
            """)
            self.wait(lambda: self.js(
                "return document.getElementById('heard').textContent.includes('repeat a shorter command')"),
                "resumed listening after prolonged sound", 25)
            self.assertEqual(self.js("return document.defaultView.received.length"), 0)
            self.assertEqual(self.js("return document.getElementById('listen').getAttribute('aria-pressed')"), "true")
        error = self.m.execute_async_script("""
            const [file, quiet, done] = arguments;
            const { audio, source, sink } = document.defaultView.testAudio;
            (async () => {
              source.buffer = await audio.decodeAudioData((await IOUtils.read(file)).buffer);
              if (quiet) {
                const samples = source.buffer.getChannelData(0);
                const gain = 0.026 / samples.reduce((peak, x) => Math.max(peak, Math.abs(x)), 0);
                for (let i=0; i<samples.length; ++i) samples[i] *= gain;
              }
              source.connect(sink);
              await audio.resume();
              source.start(audio.currentTime + 0.35);
              const next = audio.createBufferSource();
              next.buffer = source.buffer;
              next.connect(sink);
              next.start(audio.currentTime + 1.55 + source.buffer.duration);
              done();
            })().catch(e => done(String(e)));
        """, script_args=[str(Path(os.environ["SKINK_VOICE_WAV"]).resolve()), quiet])
        self.assertFalse(error)
        self.wait(lambda: "1 queued" in self.js("return document.getElementById('heard').textContent")
                  and self.js("return !!document.defaultView.release"), "second transcript", 15)
        self.assertEqual(self.js("return document.defaultView.received.length"), 1)
        if cancel:
            self.js("document.getElementById('listen').click()")
        self.js("document.defaultView.release()")
        if cancel:
            time.sleep(1)
            self.assertEqual(self.js("return document.defaultView.received.length"), 1)
        else:
            self.wait_js("both delivered", "return document.defaultView.received.length === 2")
            self.js("document.getElementById('listen').click()")

    def named_site(self, question, hosts, continued):
        self.wait_for_chat()
        (self.pages / "destination.html").write_text("<title>Destination</title><h1>Requested site</h1>")
        self.js("""
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const handle = actor.handleRequest.bind(actor);
            const fixture = arguments[0];
            window.destinations = [];
            window.searches = [];
            actor.handleRequest = request => {
                const data = request.data;
                if (data?.action === "pane.open" || data?.action === "pane.go") {
                    window.destinations.push(data.args[2]);
                    data.args[2] = fixture;
                }
                if (data?.action === "search.web") {
                    window.searches.push(data.args);
                    throw new Error("No external search");
                }
                return handle(request);
            };
        """, self.url + "/destination.html")
        if continued:
            self.open_history(1)
            self.wait(lambda: "amber-731" in self.text(), "prior writing task")
        self.send_question(question)
        self.wait(lambda: self.ui("""
            return document.querySelectorAll(".assistant .agent-message-bubble").length > arguments[0] &&
                !!document.querySelector('button[aria-label=Send]');
        """, 4 if continued else 0), "local navigation decision", 60)
        self.assertEqual(self.js("return window.searches"), [])
        urls = self.js("return window.destinations")
        if not hosts:
            self.assertFalse(urls)
            return
        self.assertTrue(urls, self.text()[-350:])
        for url in urls:
            self.assertIn(url, ["https://" + h + suffix for h in hosts for suffix in ("", "/")])
        self.title("Destination")
        self.wait_js("visible pane", """
            const b = window.skinkPaneHost.selected();
            return b?.currentURI.spec === arguments[0] && b.getBoundingClientRect().width > 100 &&
                b.getBoundingClientRect().height > 100 && b.checkVisibility();
        """, self.url + "/destination.html")

    def test_named_fresh(self):
        self.named_site("can you go to wikipedia", ("en.wikipedia.org", "www.wikipedia.org", "wikipedia.org"), False)

    def test_named_after_writing(self):
        self.named_site("can you go to wikipedia", ("en.wikipedia.org", "www.wikipedia.org", "wikipedia.org"), True)

    def test_named_second_site(self):
        self.named_site("can you go to github", ("github.com", "www.github.com"), True)

    def test_named_ambiguous(self):
        self.named_site("can you go to the site", (), False)
        self.assertIn("?", self.ui('return document.querySelector(".assistant .agent-message-bubble").innerText'))

    def test_named_question(self):
        self.named_site("In one sentence, what is Wikipedia?", (), False)
        self.assertIn("encyclopedia", self.text().lower())

    def test_named_destination_guard(self):
        self.wait_for_chat()
        self.send_question("Reply only OK.")
        self.wait(lambda: self.ui("""
            return !!document.querySelector(".assistant .agent-message-bubble") &&
                !!document.querySelector('button[aria-label=Send]');
        """), "completed local turn", 60)
        self.js("""
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const [session, pages] = actor.pages.entries().next().value;
            const fake = Object.create(pages);
            fake.browser = {};
            const owner = Object.create(actor);
            owner.window = actor.window.bind(actor);
            owner.pages = new Map([[session, fake]]);
            fake.owner = owner;
            window.allowed = [];
            fake.invoke = async (name, args) => {
                window.allowed.push(args.url || name);
                return {text:"ok"};
            };
            (async () => {
                for (const words of ["Go to the top", "go to section 2", "go to the next slide",
                                     "go to the first result", "open the menu", "go to chapter 3"]) {
                    const msg = {params:{prompt:[]}};
                    await owner.prepareRoute({session, words}, msg);
                    if (msg.params.prompt.length) throw new Error(words);
                }
                fake.browser = null;
                const question = {params:{prompt:[]}};
                await owner.prepareRoute({session, words:"Can you open PDFs?"}, question);
                if (question.params.prompt.length) throw new Error("capability question");
                fake.browser = {};
                const turn = {session, words:"Could you go to Example Books please?"};
                await owner.prepareRoute(turn, {params:{prompt:[]}});
                owner.prompt = turn;
                const {signal} = new AbortController();
                try {
                    for (const url of ["https://examplebooks.org/", "https://www.examplebooks.org/",
                            "https://amber-731.examplebooks.org/", "https://lighthouse.com/",
                            "https://examplebooks.org/wiki/Lighthouse", "https://examplebooks.org/?q=amber-731",
                            "https://examplebooks.org:731/", "https://examplebooks.org.evil.com/"]) {
                        await fake.call("webpane_open", {url}, undefined, signal);
                    }
                    await fake.call("web_search", {query:"lighthouse"}, undefined, signal);
                } finally {
                    owner.prompt = null;
                }
                window.checked = true;
            })().catch(e => window.checked = String(e));
        """)
        self.wait_js("destination check", "return !!window.checked")
        self.assertIs(self.js("return window.checked"), True)
        self.assertEqual(self.js("return window.allowed"), ["https://examplebooks.org/", "https://www.examplebooks.org/"])

    def test_named_engine(self):
        self.wait_for_chat()
        # Capture the native model's destination before any request reaches the web.
        self.js("""
          const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
          const w = document.defaultView;
          w.destinations = [];
          const register = actor.pages.set.bind(actor.pages);
          actor.pages.set = (id, pages) => {
            pages.call = async (name, args) => {
              if (name === "webpane_open") w.destinations.push(args.url);
              return {text:"Search results", isError:false};
            };
            return register(id, pages);
          };
        """)
        self.assertEqual(self.say("Search Google for the Guardian Environment."), "In chat")
        self.assertTrue(self.js("""
          const urls = document.defaultView.destinations;
          if (urls.length !== 1) return false;
          const url = new URL(urls[0]);
          return ["https://www.google.com", "https://google.com"].includes(url.origin) &&
            url.pathname === "/search" && /guardian environment/i.test(url.searchParams.get("q"));
        """), self.js("return document.defaultView.destinations"))

    def test_zoom_after_empty_pane(self):
        self.wait_for_chat()
        self.assertEqual(self.say("Zoom in."), "In chat")
        self.assertEqual(self.say("Zoom and"), "In chat")
        (self.pages / "zoom.html").write_text("<title>Zoom test</title><p>Test page</p>")
        self.assertEqual(self.say(f"Open {self.url}/zoom.html using webpane_open."), "In chat")
        self.title("Zoom test")
        self.assertEqual(self.say("Zoom in."), "In chat")
        self.assertAlmostEqual(self.js("return window.skinkPaneHost.selected().fullZoom"), 1.1, places=2)

    def test_meeting(self):
        self.wait_for_chat()
        self.assertTrue(self.js("return !!document.getElementById('meeting')"))
        self.js(r"""
            const chat = document.getElementById("chat").browsingContext.currentWindowGlobal;
            const actor = chat.getActor("SkinkUI");
            const send = actor.sendAsyncMessage.bind(actor);
            actor.sendAsyncMessage = (name, data) => {
              if (name === "Event" && data.type === "message") {
                const reply = JSON.parse(data.text);
                if (reply.id === "meeting-1") document.defaultView.receivedReply = true;
                else if (String(reply.id).startsWith("meeting-")) document.defaultView.leaked = true;
              }
              return send(name, data);
            };
            actor.proc.stdin.write(JSON.stringify({
              jsonrpc: "2.0", id: "meeting-1", method: "_goose/unstable/defaults/read", params: {}
            }) + "\n");
        """)
        self.js("""
            const w = document.defaultView;
            const ctx = new w.AudioContext();
            const sink = ctx.createMediaStreamDestination();
            w.fixture = {ctx, sink, calls: 0};
            Object.defineProperty(w.navigator.mediaDevices, "getUserMedia", {
              value: async () => {
                w.fixture.calls++;
                if (w.fixture.calls > 1) throw new Error("Denied");
                return sink.stream;
              }
            });
            document.getElementById("meeting").click();
        """)
        click = lambda name: self.js("document.getElementById(arguments[0]).click()", name)
        field = lambda name, key="textContent": self.js("return document.getElementById(arguments[0])[arguments[1]]", name, key)
        self.assertEqual(field("meetingStart"), "Start recording")
        self.assertFalse(field("meetingStart", "disabled"))
        self.assertTrue(self.js("""
            const start = document.getElementById("meetingStart");
            const reminder = document.getElementById(start.getAttribute("aria-describedby"));
            const button = start.getBoundingClientRect();
            const note = reminder.getBoundingClientRect();
            return !document.querySelector("#meetingPanel input[type=checkbox]") &&
                reminder.textContent === "Make sure everyone knows you’re recording." &&
                note.height > 0 && note.top >= button.bottom && note.left < button.right;
        """))
        (e2e.args.output / "start.png").write_bytes(self.m.screenshot(format="binary", full=False))
        click("meeting")
        click("meeting")
        self.assertFalse(field("meetingStart", "hidden"))
        self.assertEqual(self.js("return document.defaultView.fixture.calls"), 0)
        self.assertFalse((self.root / "opened").exists())
        opened = self.root / "opened"

        def exited():
            try:
                os.kill(int(opened.read_text()), 0)
                return False
            except ProcessLookupError:
                return True

        stall = self.root / "stall"
        stall.touch()
        self.js("document.getElementById('meetingSource').value = 'mac'")
        click("meetingStart")
        self.wait(opened.exists, "starting Mac audio", 30)
        self.assertEqual(self.js("return document.defaultView.fixture.calls"), 0)
        click("meetingStop")
        self.wait(exited, "canceled helper")
        self.assertFalse(field("meetingStart", "hidden"))
        stall.unlink()
        opened.unlink()
        self.js("document.getElementById('meetingSource').value = 'both'")
        click("meetingStart")
        self.wait(lambda: field("meetingStatus").startswith("Recording ·"), "both sources with silent Mac", 12)
        self.assertTrue((self.root / "opened").exists())
        self.assertTrue(field("listen", "disabled"))
        self.assertTrue(field("meetingReminder", "hidden"))
        self.assertTrue(self.js("""
            const b = document.getElementById('meetingStop');
            const r = b.getBoundingClientRect();
            return r.width && document.elementFromPoint(r.x+5,r.y+5) === b;
        """))
        (e2e.args.output / "recording.png").write_bytes(self.m.screenshot(format="binary", full=False))
        self.assertEqual(self.m.execute_async_script("""
            const [file, done] = arguments;
            const {ctx, sink} = document.defaultView.fixture;
            (async () => {
              const source = ctx.createBufferSource();
              source.buffer = await ctx.decodeAudioData((await IOUtils.read(file)).buffer);
              source.connect(sink);
              await ctx.resume();
              source.onended = () => done("played");
              source.start();
            })().catch(e => done(String(e)));
        """, [str(self.root / "meeting.wav")]), "played")
        (self.root / "play").touch()
        time.sleep(0.5)
        click("meetingStop")
        self.wait(exited, "stopped helper")
        self.assertFalse(self.js("return document.defaultView.fixture.sink.stream.active"))
        self.wait(lambda: field("meetingStart", "hidden") is False, "summary", 120)
        (e2e.args.output / "notes.png").write_bytes(self.m.screenshot(format="binary", full=False))
        transcript = field("meetingTranscript").lower()
        self.assertFalse(self.js("return !!document.defaultView.leaked"))
        self.assertTrue(self.js("return !!document.defaultView.receivedReply"))
        self.assertIn("tuesday", transcript)
        self.assertIn("budget", transcript)
        self.assertIn("tuesday", field("meetingNotes").lower(), field("meetingStatus"))
        self.assertFalse(field("meetingStart", "hidden"))
        self.assertFalse(field("meetingStart", "disabled"))
        click("meeting")
        self.assertEqual(field("meetingTranscript"), "")
        self.assertEqual(field("meetingNotes"), "")
        click("meeting")
        click("meetingStart")
        self.wait(lambda: "access" in field("meetingStatus"), "refusal", 30)
        self.assertFalse(field("listen", "disabled"))
        self.assertFalse(field("meetingStart", "hidden"))
        self.assertTrue(exited())

    def test_browser_approvals(self):
        self.wait_for_chat()
        (self.pages / "consent.html").write_text("""
            <title>Approval fixture</title>
            <script>
            for (const [name, annotations] of [
              ["advance", {destructiveHint:false}], ["publish", {destructiveHint:true}],
              ["lookup", {readOnlyHint:true}], ["unknown", {}]
            ]) document.modelContext.registerTool({
              name, description: "Fixture action " + name, annotations, inputSchema:{type:"object",properties:{}},
              execute() { document.title = name; return {ok:true}; }
            });
            </script>
        """)
        self.js("""
            const w = document.defaultView;
            w.skinkPaneHost.dictate("Open " + arguments[0] + " using webpane_open.").then(r => w.opened = r);
        """, self.url + "/consent.html")
        self.wait(lambda: "This session" in self.text(), "site offer", 30)
        # Hold the opening turn while exercising the real registry. Once the
        # turn ends, the agent correctly loses control of the test page.
        self.js("""
            const w = document.defaultView, chat = w.skinkPaneHost.selected().skinkChat;
            const finish = chat.finish.bind(chat);
            const opening = [...chat.calls.keys()][0];
            chat.finish = (id, result) => {
              if (id === opening) w.release = () => finish(id, result);
              else finish(id, result);
            };
        """)
        self.click_ui("Always")
        self.wait_js("page tools", """
            return window.skinkPaneHost.selected().skinkChat.paneTools.some(t=>t.name.endsWith('_page__advance'))
        """)

        def call(name):
            self.js("""
                const w = document.defaultView, chat = w.skinkPaneHost.selected().skinkChat;
                const tool = chat.paneTools.find(t=>t.name.endsWith('_page__' + arguments[0]));
                w.reply = null;
                chat.call(tool.name, {}, tool.binding, new w.AbortController().signal).then(r=>w.reply=r);
            """, name)

        def complete(name):
            self.wait_js(name, "return !!document.defaultView.reply && !document.defaultView.reply.isError")
            self.title(name)

        call("lookup")
        complete("lookup")
        call("advance")
        self.wait(lambda: "Fixture action advance" in self.text(), "tool description")
        self.click_ui("Yes, don't ask again for this tool")
        complete("advance")
        call("advance")
        complete("advance")
        self.ui("document.querySelector('[data-testid=acting-level]').click()")
        self.click_ui("Remove saved approval for advance")
        call("advance")
        self.wait(lambda: "advance" in self.ui("return document.querySelector('[data-testid=question-acting-approval]')?.innerText || ''"), "pending approval")
        self.ui("""
            const select = document.querySelector('[data-testid=acting-level-strip] select');
            select.value = '1';
            select.dispatchEvent(new Event('change',{bubbles:true}));
        """)
        self.click_ui("Yes, don't ask again for this tool")
        self.wait_js("declined", "return document.defaultView.reply?.isError")
        self.ui("""
            const select = document.querySelectorAll('[data-testid=acting-level-strip] select')[1];
            select.value = '4';
            select.dispatchEvent(new Event('change',{bubbles:true}));
        """)
        call("advance")
        complete("advance")
        for name in ["publish", "unknown"]:
            call(name)
            self.wait(lambda: name in self.ui("return document.querySelector('[data-testid=question-acting-approval]')?.innerText || ''"), name)
            self.assertNotIn("don't ask again", self.text())
            self.click_ui("No")
            self.wait_js("refused", "return document.defaultView.reply?.isError")
            self.title("advance")

        self.wait_js("open result", "return !!document.defaultView.release")
        self.js("document.defaultView.release()")
        self.wait_js("opened", "return document.defaultView.opened === 'In chat'")
        grants = self.root / "goose/service/native/permissions/grants.json"
        saved = json.loads(grants.read_text())
        self.assertIn(self.url, saved["access"])
        self.assertEqual(saved["acting"]["origins"][self.url]["ceiling"], 4)
        self.assertNotIn("page:advance", saved["tools"].get(self.url, {}))
        self.restart()
        self.wait_for_chat()
        self.assertEqual(self.say(f"Open {self.url}/consent.html using webpane_open."), "In chat")
        self.wait(lambda: self.ui("""
            return document.querySelector('[data-testid=acting-level]')?.innerText === 'Just do it'
              && !!document.querySelector('[data-testid=web-pane-revoke]');
        """), "agent-backed site permission restored")

    def test_voice_click_approval(self):
        self.wait_for_chat()
        (self.pages / "books.html").write_text("""
          <title>Books</title><a href="#book" onclick="document.title='opened'">The Time Machine</a>
          <button aria-label="Listen to The Time Machine" onclick="document.title='wrong'">▶</button>
          <div style="height:5000px">Books</div>""")
        try:
            self.assertTrue(self.js("""
              const button = document.getElementById("listen");
              const box = button.getBoundingClientRect();
              return box.width > 0 && document.elementFromPoint(box.x+4, box.y+4) === button;
            """))
            self.assertEqual(self.say(f"Open {self.url}/books.html using webpane_open."),"In chat")
            self.title("Books")
            for takeover in [True, False]:
                self.js("""
                  const w = document.defaultView;
                  w.answer = null;
                  w.skinkPaneHost.dictate("Open the time machine.").then(reply => w.answer = reply);
                """)
                self.wait(lambda: self.ui("""
                  return document.querySelector('[data-testid=question-acting-approval]')?.innerText.includes("The Time Machine");
                """), "browser approval", 30)
                self.click_ui("Yes")
                if takeover:
                    self.js("""
                      const w = document.defaultView;
                      w.skinkPaneHost.selected().skinkChat.userActed("mousedown", new w.URL("https://example.org"));
                    """)
                self.wait_js("action finished", "return document.defaultView.answer === 'In chat'")
                if takeover:
                    self.title("Books")
            self.title("opened")
        finally:
            self.screenshot(self.m)

    def test_voice_controls(self):
        self.wait_for_chat()
        (self.pages / "zoom.html").write_text("<title>Books</title><p>Books</p>")
        try:
            self.assertEqual(self.say(f"Open {self.url}/zoom.html using webpane_open."), "In chat")
            self.title("Books")
            zoom = lambda: self.js("return window.skinkPaneHost.selected().fullZoom")
            for i in range(4):
                if i == 3:
                    self.wait(lambda: self.js("return document.getElementById('shortcuts').textContent.includes('zoom in')"),
                              "background training", 120)
                self.assertEqual(self.say("Zoom in."),"In chat")
                self.assertAlmostEqual(zoom(),1.1+i/10,places=2)
            self.wait(lambda: "Shortcut · zoom in" in self.text(), "rendered shortcut receipt")
            # After handback the model cannot drive the page outside a user turn.
            self.assertIn("does not have control", self.m.execute_async_script("""
              const host = window.skinkPaneHost;
              const done = arguments[0];
              host.browserAction(host.selected(), {action:"zoom_in"}, "Zoom in.", () => true, null).then(done);
            """))
            self.assertAlmostEqual(zoom(), 1.4, places=2)
            self.ui("""document.querySelector('[data-testid="acting-level"]').click()""")
            def level(value):
                self.ui("""
                  const select = document.querySelector('[data-testid="acting-level-strip"] select');
                  select.value = arguments[0];
                  select.dispatchEvent(new Event("change", {bubbles:true}));
                """, value)
            level("1")
            self.assertIn("guiding only", self.say("Zoom in."))
            self.assertAlmostEqual(zoom(), 1.4, places=2)
            level("3")
            self.ui("window.wrappedJSObject.electron.permissions.setItem('skink.acting', JSON.stringify({ceiling:1}))")
            self.assertIn("guiding only",self.say("Zoom in."))
            self.assertAlmostEqual(zoom(),1.4,places=2)
            self.ui("window.wrappedJSObject.electron.permissions.setItem('skink.acting', JSON.stringify({ceiling:3}))")
            self.js("""
              const actor = document.getElementById('chat').browsingContext.currentWindowGlobal.getActor('SkinkUI');
              // Hold automatic reconnection until the offline assertion finishes.
              const w = document.defaultView;
              const barrier = new w.Promise(resolve => w.resumeAgent = resolve);
              const disconnect = actor.disconnectAgent.bind(actor);
              actor.disconnectAgent = keep => {
                disconnect(keep);
                actor.stopping = Promise.all([actor.stopping, barrier]);
              };
              actor.proc.stdin.close();
            """)
            self.wait_js("detached page", "return !!window.skinkPaneHost.selected()?.offlineSession")
            self.assertIn("History will sync", self.say("Zoom in."))
            self.assertAlmostEqual(zoom(),1.5,places=2)
            self.js("""
              const host = window.skinkPaneHost;
              window.originalPane = host.selected();
              host.open("about:blank", {window:true});
              document.defaultView.resumeAgent();
            """)
            self.wait(lambda:self.js("return !!window.originalPane.skinkChat"), "page reattached", 35)
            self.assertTrue(self.js("return window.skinkPaneHost.selected() !== window.originalPane"))
            self.js("window.skinkPaneHost.focus(window.originalPane.browserId)")
            self.assertEqual(self.say("Zoom out."), "In chat")
            self.assertAlmostEqual(zoom(),1.4,places=2)
            # Another chat holds the worker. Deletion during the wait must
            # suppress any late receipt, even though the shortcut already ran.
            self.assertEqual(self.m.execute_async_script("""
              const done = arguments[0], w = document.defaultView, host = w.skinkPaneHost;
              const actor = document.getElementById('chat').browsingContext.currentWindowGlobal.getActor('SkinkUI');
              const browser = host.selected(), before = browser.fullZoom, session = browser.skinkChat.sessionId;
              actor.prompt = {session:"other"};
              const result = host.dictate("Zoom in.");
              let attempts = 0;
              const check = async () => {
                if (browser.fullZoom === before && ++attempts < 100) return w.setTimeout(check, 10);
                await host.voiceDeleted(session);
                actor.prompt = null;
                done([browser.fullZoom > before, await result, (await host.voiceHistory(session)).length]);
              };
              check();
            """), [True, "Page changed. Please try again.", 0])
            self.restart()
            self.wait_for_chat()
            self.open_history(1)
            self.wait(lambda:self.text().count("Shortcut · zoom in") == 2, "offline receipt", 30)
            pending = self.root / "profile/voice-history.json"
            pending.write_text("{")
            self.restart()
            self.wait_for_chat()
            self.open_history(1)
            self.wait(lambda:self.text().count("Shortcut · zoom in") == 2, "chat with corrupt offline queue", 30)
            self.assertEqual(pending.read_text(), "{")
        finally:
            print(self.text()[-650:],flush=True)

    def test_native(self):
        self.assertFalse(
            (e2e.resources(self.root / e2e.APP) / "bin/skink").exists()
        )
        self.assertFalse(
            self.js('return document.getElementById("include-text").checked')
        )
        try:
            self.wait(
                lambda: self.ui(
                    "return !!document.querySelector('[data-testid=chat-input]')"
                ),
                "ready",
                45,
            )
            self.ui("""
                const root = document.documentElement;
                const names = new Map();
                window.addEventListener("SkinkResponse", event => {
                  const result = JSON.parse(event.detail);
                  if(result.type !== "message") return;
                  const u = JSON.parse(result.text).params?.update;
                  if(u?.sessionUpdate === "tool_call") names.set(u.toolCallId,u.title);
                  if(u?.sessionUpdate === "tool_call_update" && names.get(u.toolCallId)?.endsWith("webpane_open"))
                    root.setAttribute("data-open", u.content?.[0]?.content?.text || "failed");
                }, false, true);
            """)
            for enabled in [False, True]:
                name = "cobalt" if enabled else "marigold"
                (self.pages / f"{name}.html").write_text(
                    "<title>Test</title><p>Today's flower is daffodil.</p>"
                )
                if enabled:
                    self.js("document.getElementById('include-text').click()")
                self.ui("document.documentElement.removeAttribute('data-open')")
                e2e.QUESTION = f"Open {self.url}/{name}.html with webpane_open. What is today's flower?"
                self.send_question()

                def opened():
                    return self.ui(
                        "return document.documentElement.getAttribute('data-open')"
                    )

                self.wait(opened, "navigation", 45)
                print("open", enabled, opened()[:320], flush=True)
                catalog = self.js(e2e.AGENT + """
                    return agent.host.selected().skinkChat.paneTools.map(tool => tool.name);
                """)
                self.assertTrue({"webpane_snapshot", "webpane_act", "set_site_level"} <= set(catalog))
                self.assertNotIn("webpane_execute", catalog)
                self.assertIn(f"{name}.html", opened())
                self.assertEqual("Untrusted content from " in opened(), enabled)
                self.assertEqual("daffodil" in opened(), enabled)
                store = self.root / "goose/service/native/chats.json"
                self.wait(
                    lambda store=store, enabled=enabled: (
                        store.exists()
                        and len(json.loads(store.read_text())["native-1"]["turns"])
                        == 1 + enabled
                    ),
                    "saved answer",
                    45,
                )
                self.assertIn(
                    "daffodil",
                    json.loads(store.read_text())["native-1"]["turns"][-1][
                        "assistant"
                    ].lower(),
                )
            self.ui("document.documentElement.removeAttribute('data-open')")
            e2e.QUESTION = f"Open {self.url}/missing.html with webpane_open and tell me whether it exists."
            self.send_question()
            self.wait(opened, "missing page", 30)
            self.assertIn("missing.html", opened())
            self.assertNotIn("Untrusted content from ", opened())
        finally:
            print(self.text()[:180], flush=True)

    def binding(self, number):
        return self.js(
            """
            const a = document.getElementById('chat').browsingContext.currentWindowGlobal.getActor('SkinkUI');
            const page = a.pages.get("native-" + arguments[0]);
            return page && [a.proc.pid, page.server.token];
        """,
            number,
        )

    def wait_for_chat_document(self, provider=""):
        # The chrome window can exist before it has attached the new chat browser.
        self.wait_js("chat document", """
            const chat = document.getElementById("chat")?.browsingContext?.currentWindowGlobal;
            return chat?.documentURI.spec.startsWith("resource://skink-ui/") &&
                document.getElementById("model-file")?.textContent.includes(arguments[0]);
        """, provider)

    def restart(self, while_closed=lambda: None):
        self.js(
            "Services.tm.dispatchToMainThread(() => Services.startup.quit(Ci.nsIAppStartup.eForceQuit))"
        )
        self.app.wait(timeout=20)
        while_closed()
        self.launch()
        self.wait(self.window, "reopened")
        self.wait_for_chat_document()
        self.addCleanup(self.screenshot, self.m)

    def open_history(self, number):
        self.wait(
            lambda number=number: self.ui(
                """
            const title=[...document.querySelectorAll("button,span,div")].reverse()
              .find(el=>el.getClientRects().length && el.innerText.trim()===arguments[0]);
            if(!title)return false;
            title.click();
            return true;
        """,
                f"Native chat {number}",
            ),
            "history row",
            45,
        )

    def test_gateway(self):
        self.gateway(False)

    def test_gateway_environment(self):
        import psutil

        self.choose_gateway()
        agents = [p for p in psutil.Process(self.app.pid).children(recursive=True)
                  if p.name() in ("skink-agent", "skink-agent.exe")]
        self.assertTrue(agents, "the agent runs under the app")
        home, system = ("USERPROFILE", {"SYSTEMROOT"}) if e2e.WINDOWS else ("HOME", set())
        for agent in agents:
            env = {name.upper(): value for name, value in agent.environ().items()}
            self.assertEqual(set(env), {home, "PATH", "SKINK_BROWSER_APPROVALS"} | system)
            self.assertEqual(Path(env[home]).resolve(), (self.root / "goose").resolve())

    def test_gateway_history_folder(self):
        """A chat reopens only with its own folder."""
        self.choose_gateway()
        (self.pages / "shelf.html").write_text("<title>Shelf</title><p>The cedar shelf</p>")
        self.server.granted = threading.Event()
        self.server.granted.set()
        self.server.steps = [("webpane_open", {"url": self.url + "/shelf.html"}), ("webpane_read", {})]
        self.send_question()
        self.wait(lambda: "The answer is 42" in self.text(), "reply", 30)
        self.wait_js("the chat's folder", """
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            return actor.directories.has(window.skinkPaneHost.selected().skinkChat.sessionId);
        """)
        self.assertEqual(self.js("""
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const {sessionId} = window.skinkPaneHost.selected().skinkChat;
            const cwd = actor.directories.get(sessionId);
            return [{sessionId, cwd}, {sessionId, cwd: "/"}, {sessionId: "unrelated", cwd}]
              .map(params => actor.allows("session/load", params));
        """), [True, False, False])

    def test_gateway_restore(self):
        self.choose_gateway()
        self.server.granted = threading.Event()
        self.server.granted.set()
        self.server.visits = []
        self.server.statuses = {}

        def saved():
            return self.ui("""return JSON.parse(window.wrappedJSObject.localStorage.getItem("skink.webPanes") || "{}")""")

        def visible(name):
            return self.js("""
                const pane = window.skinkPaneHost.selected();
                return pane?.contentTitle === arguments[0] && pane.checkVisibility({visibilityProperty:true}) &&
                    pane.skinkChat.sessionId;
            """, name)

        def visit(name):
            path = f"/{name}.html"
            (self.pages / path[1:]).write_text(f"<title>{name}</title><p>Book {name}</p>")
            self.server.steps = [("webpane_open", {"url": self.url + path}), ("webpane_read", {})]
            self.send_question(f"{e2e.QUESTION} Look up {name}")
            self.wait(lambda: "The answer is 42" in self.text(), "reply", 30)
            self.assertIn("Book " + name, self.server.results[-1])
            self.wait(lambda: visible(name), "visible read " + name)
            session = visible(name)
            self.assertEqual(saved().get(session), self.url + path)
            return session

        def next_chat():
            self.click_ui("Open navigation")
            self.click_ui("New Chat")
            self.wait(lambda: "The answer is 42" not in self.text(), "new chat")

        first = visit("Orchid")
        next_chat()
        second = visit("Cobalt")
        next_chat()
        third = visit("Cedar")
        next_chat()
        fourth = visit("Maple")
        next_chat()
        fifth = visit("Juniper")
        self.assertEqual(len({first, second, third, fourth, fifth}), 5)
        self.server.visits.clear()
        self.restart()
        self.click_ui("Use saved Otari")
        self.accept_dialog()
        self.wait_for_chat_document(self.url)
        self.wait_for_chat()
        self.assertFalse(self.server.visits)
        self.js("""
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const handle = actor.handleRequest.bind(actor);
            const raceSession = arguments[0];
            window.restored = {};
            actor.handleRequest = async function(message) {
                const result = await handle(message);
                const {action, args} = message.data || {};
                if (action === "pane.open" && args[3]?.restoring) {
                    window.restored[args[0]] = result.shown !== false;
                    if (args[0] === raceSession) {
                        await new Promise(resolve => window.releaseRestore = resolve);
                    }
                }
                if (action === "pane.go") window.navigated = true;
                return result;
            };
        """, fifth)

        def reopen(number):
            self.ui("""document.querySelector('button[aria-label="Open navigation"]')?.click()""")
            self.click_ui("Session History")
            self.open_history(number)

        reopen(1)
        self.wait(lambda: visible("Orchid") == first, "restored first pane", 15)
        self.assertEqual(self.server.visits, ["/Orchid.html"])
        (e2e.args.output / "restored.png").write_bytes(self.m.screenshot(format="binary", full=False))
        self.click_ui("Close web pane")
        self.wait(lambda: first not in saved(), "closed page forgotten")
        (self.pages / "Cobalt.html").unlink()
        reopen(2)
        self.wait(lambda: "/Cobalt.html" in self.server.visits, "requested removed page")
        self.wait(lambda: second not in saved(), "missing page forgotten")
        self.wait(lambda: self.js('return !document.querySelector("#panes browser")'), "404 closed")
        self.server.statuses["/Cedar.html"] = 410
        reopen(3)
        self.wait(lambda: "/Cedar.html" in self.server.visits, "requested gone page")
        self.wait(lambda: third not in saved(), "gone page forgotten")
        self.wait(lambda: self.js('return !document.querySelector("#panes browser")'), "410 closed")
        self.server.statuses["/Maple.html"] = 503
        reopen(4)
        self.wait(lambda: visible("Error response") == fourth, "temporary error visible")
        self.wait(lambda: self.js("return window.restored[arguments[0]] === true", fourth), "503 retained")
        self.assertEqual(saved().get(fourth), self.url + "/Maple.html")
        self.click_ui("Close web pane")
        self.wait(lambda: fourth not in saved(), "temporary error closed")

        self.server.statuses["/Juniper.html"] = 404
        reopen(5)
        self.wait(lambda: self.js("return !!window.releaseRestore"), "held missing result")
        self.ui("""
            const address = document.querySelector('[data-testid=web-pane-address]');
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(address, arguments[0]);
            address.dispatchEvent(new Event("input", {bubbles:true}));
            address.dispatchEvent(new KeyboardEvent("keydown", {key:"Enter", bubbles:true}));
        """, self.url + "/Orchid.html")
        self.wait(lambda: self.js("return !!window.navigated"), "user navigation completed")
        self.js("window.releaseRestore()")
        self.ui("""
            window.wrappedJSObject.electron.getSetting("language").then(() => document.body.dataset.roundtrip = 'ok');
        """)
        self.wait(lambda: self.ui("return document.body.dataset.roundtrip === 'ok'"), "bridge round trip")
        self.assertEqual(saved(), {fifth: self.url + "/Orchid.html"})
        self.assertEqual(visible("Orchid"), fifth)

    def open_picker(self, label):
        self.js('document.getElementById("chat").focus()')
        self.ui("""document.querySelector('button[aria-label="Current model, ' + arguments[0] + '"]').focus()""", label)
        key = e2e.Keys.RETURN
        self.m.actions.sequence("key", "keyboard").key_down(key).key_up(key).perform()

    def open_chat_models(self):
        self.open_picker("Otari · fixture")
        self.wait(lambda: "second-model" in self.text(), "eligible Otari models")
        self.assertNotIn("fixture-key", self.text())
        (e2e.args.output / "models.png").write_bytes(self.m.screenshot(format="binary", full=False))

    def other_gateway(self):
        server = self.enterContext(e2e.ThreadingHTTPServer(("127.0.0.1", 0), e2e.Site))
        e2e.threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        api = f"http://127.0.0.1:{server.server_port}/v1"
        self.js("""
            const pref = "skink.otari.providers";
            const entries = JSON.parse(Services.prefs.getStringPref(pref, "[]"));
            const cipher = Cc["@mozilla.org/security/sdr;1"].getService(Ci.nsISecretDecoderRing);
            const secret = cipher.encryptString(JSON.stringify({api:arguments[0], key:"other-key"}));
            entries.push([arguments[0], {provider:"Otari", secret}]);
            Services.prefs.setStringPref(pref, JSON.stringify(entries));
        """, api)
        server.expected_key = "other-key"
        return server, api

    def switch_server(self, current, api, model):
        self.open_picker(current)
        self.click_ui("Otari · " + api)
        self.accept_dialog()
        self.click_ui(model)
        self.accept_dialog()
        self.wait(lambda: "Otari · " + model in self.text(), "server switched")

    def test_chatgpt_switch_local(self):
        self.connect_chatgpt()
        self.send_question("Name a flower.")
        self.wait(lambda: "An orchid." in self.text(), "ChatGPT reply", 20)
        self.open_picker("ChatGPT · GPT Test")
        self.click_ui("Local · This Mac" if e2e.MAC else "Local · This device")
        self.click_ui("Nemotron 3.5")
        self.wait(lambda: "Local · Nemotron 3.5" in self.text(), "local selection")
        self.send_question("Reply with only the name of that flower.")
        self.wait(lambda: self.text().lower().count("orchid") >= 2, "local recall", 90)
        self.assertEqual(self.fixture("return fixture.requests.length"), 1)
        self.wait(lambda: self.ui("""
            return document.querySelector('button[aria-label="Current model, Local · Nemotron 3.5"]')?.disabled === false;
        """), "local reply complete", 60)
        self.open_picker("Local · Nemotron 3.5")
        self.click_ui("ChatGPT · OpenAI · test@example.org")
        self.click_ui("GPT Test")
        self.accept_dialog()
        self.wait(lambda: "ChatGPT · GPT Test" in self.text(), "back to ChatGPT")
        self.send_question("Continue.")
        self.wait(lambda: self.fixture("return fixture.requests.length") == 2, "return request", 20)
        self.assertIn("only the name", self.fixture("return JSON.stringify(fixture.requests[1].input)"))

    def test_gateway_switch_chatgpt(self):
        self.connect_chatgpt()
        self.js("document.getElementById('model-file').click()")
        self.wait(lambda: self.js("return document.getElementById('local-options')?.style.display === 'none'"), "setup")
        self.wait_for_chat_document()
        self.choose_gateway()
        self.install_chatgpt()
        self.send_question()
        self.wait(lambda: "The answer is 42" in self.text(), "first reply", 20)
        self.open_chat_models()
        self.click_ui("ChatGPT · OpenAI · test@example.org")
        self.click_ui("GPT Second")
        self.accept_dialog()
        self.wait(lambda: "ChatGPT · GPT Second" in self.text(), "ChatGPT selection")
        self.assertEqual(self.fixture("return fixture.requests.length"), 0)
        self.send_question("Continue on ChatGPT.")
        self.wait(lambda: "An orchid." in self.text(), "ChatGPT reply", 20)
        self.assertEqual(self.fixture("return fixture.requests[0].model"), "second")
        self.assertIn("The answer is 42", self.fixture("return JSON.stringify(fixture.requests[0].input)"))
        self.assertNotIn("fixture-key", self.fixture("return JSON.stringify(fixture.requests)"))

    def test_chatgpt_switch_provider(self):
        self.connect_chatgpt()
        server, api = self.other_gateway()
        requests = []
        server.hold_reply = lambda body: not requests.append(body)
        self.send_question()
        self.wait(lambda: "An orchid." in self.text(), "ChatGPT reply", 20)
        self.type_question("keep this draft")
        self.switch_server("ChatGPT · GPT Test", api, "second-model")
        self.assertFalse(getattr(server, "received_post", False))
        self.click_ui("Send")
        self.wait(lambda: "The answer is 42" in self.text(), "Otari reply", 20)
        self.assertEqual(requests[0]["model"], "second-model")
        turns = [m["content"] for m in requests[0]["messages"] if m["role"] in ("user", "assistant")]
        self.assertEqual(turns, [e2e.QUESTION, "An orchid.", "keep this draft"])
        self.restart()
        self.wait_for_chat()
        self.install_chatgpt()
        self.open_history(1)
        self.wait(lambda: "Otari · second-model" in self.text(), "restored provider")
        self.send_question("after restart")
        self.wait(lambda: self.text().count("The answer is 42") == 2, "continued after restart", 20)
        self.assertEqual(len(requests), 2)
        self.open_picker("Otari · second-model")
        self.click_ui("ChatGPT · OpenAI · test@example.org")
        self.click_ui("GPT Second")
        self.accept_dialog()
        self.wait(lambda: "ChatGPT · GPT Second" in self.text(), "back to ChatGPT")
        self.assertEqual(self.fixture("return fixture.requests.length"), 0)
        self.send_question("back again")
        self.wait(lambda: self.text().count("An orchid.") == 2, "ChatGPT continued", 20)
        self.assertIn("The answer is 42", self.fixture("return JSON.stringify(fixture.requests[0].input)"))
        self.assertEqual(self.fixture("return fixture.requests[0].model"), "second")

    def test_switch_local_memory(self):
        self.wait_for_chat()
        server, api = self.other_gateway()
        self.js("""
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const handle = actor.handleRequest.bind(actor);
            const origin = arguments[0];
            actor.handleRequest = request => {
                if (request.data?.action === "memory.getSettings") return {backend:"milamem", mode:"turn"};
                if (request.data?.action === "memory.listMaps") {
                    window.mapsLoaded = true;
                    return {[origin]: {version:1, "x-skink":{guide:{text:"LOCAL-ONLY-SITE-NOTE"}}}};
                }
                return handle(request);
            };
        """, self.url)
        self.send_question("Reply only with the word orchid.")
        self.wait_js("local maps loaded", "return window.mapsLoaded")
        self.wait(lambda: self.ui("""
            return document.querySelector('button[aria-label="Current model, Local · Nemotron 3.5"]')?.disabled === false;
        """), "local turn complete", 90)
        self.switch_server("Local · Nemotron 3.5", api, "second-model")
        (self.pages / "library.html").write_text("<title>Library</title><h1>Visible shelf</h1>")
        server.granted = threading.Event()
        server.granted.set()
        server.steps = [("webpane_open", {"url": self.url + "/library.html"}), ("webpane_read", {})]
        requests = []
        server.hold_reply = lambda body: not requests.append(body)
        self.send_question()
        self.wait(lambda: "The answer is 42" in self.text(), "hosted reply", 30)
        self.assertIn("Visible shelf", str(server.results))
        self.assertNotIn("LOCAL-ONLY-SITE-NOTE", str(requests))

    def test_gateway_switch_replacement(self):
        self.choose_gateway()
        server, api = self.other_gateway()
        self.send_question()
        self.wait(lambda: "The answer is 42" in self.text(), "original answer", 20)
        self.switch_server("Otari · fixture", api, "second-model")
        self.send_question("first account")
        self.wait(lambda: self.text().count("The answer is 42") == 2, "new server reply", 20)
        self.js("""
            const pref = "skink.otari.providers";
            const entries = new Map(JSON.parse(Services.prefs.getStringPref(pref)));
            const api = arguments[0];
            const cipher = Cc["@mozilla.org/security/sdr;1"].getService(Ci.nsISecretDecoderRing);
            entries.get(api).secret = cipher.encryptString(JSON.stringify({api, key:"replacement"}));
            Services.prefs.setStringPref(pref, JSON.stringify([...entries]));
        """, api)
        server.expected_key = "replacement"
        server.received_post = False
        before = server.model_requests
        self.open_picker("Otari · second-model")
        self.wait(lambda: "Models unavailable" in self.text(), "sign-in changed")
        self.assertEqual(server.model_requests, before)
        self.click_ui("Otari · " + api)
        self.accept_dialog()
        self.click_ui("fixture")
        self.accept_dialog(cancel=True)
        self.assertFalse(server.received_post)
        self.send_question("must stay private")
        self.wait(lambda: self.ui("""
            return document.querySelector('button[aria-label="Current model, Otari · second-model"]')?.disabled === false;
        """), "failed closed")
        self.assertFalse(server.received_post)

    def test_gateway_switch_failure(self):
        self.choose_gateway()
        server, api = self.other_gateway()
        server.hold_reply = lambda body: False
        self.send_question()
        self.wait(lambda: "The answer is 42" in self.text(), "original answer", 20)
        self.switch_server("Otari · fixture", api, "second-model")
        self.send_question("failed turn")
        self.wait(lambda: "Otari · fixture" in self.text(), "previous model restored", 20)
        self.assertTrue(server.received_post)
        self.send_question("original server again")
        self.wait(lambda: self.text().count("The answer is 42") == 2, "usable after failure", 20)

    def test_gateway_switch_refusal(self):
        self.choose_gateway()
        server, api = self.other_gateway()
        self.send_question()
        self.wait(lambda: "The answer is 42" in self.text(), "first reply", 20)
        self.type_question("draft stays here")
        self.open_chat_models()
        self.click_ui("Otari · " + api)
        self.assertFalse(hasattr(server, "model_requests"))
        self.accept_dialog()
        self.wait(lambda: getattr(server, "model_requests", 0) == 1, "model discovery")
        self.click_ui("second-model")
        self.wait_js("destination and disclosure", """
            const body = [...Services.wm.getEnumerator(null)].map(w => w.document.getElementById("infoBody")).find(Boolean);
            return body?.textContent.includes(arguments[0]) && body.textContent.includes("second-model") &&
                body.textContent.includes("earlier messages") && body.textContent.includes("page") &&
                body.textContent.includes("tool");
        """, api)
        self.accept_dialog(cancel=True)
        self.assertFalse(getattr(server, "received_post", False))
        self.assertEqual(self.ui("return document.querySelector('[data-testid=chat-input]').value"), "draft stays here")
        self.click_ui("Send")
        self.wait(lambda: self.text().count("The answer is 42") == 2, "original provider still usable", 20)
        self.assertFalse(getattr(server, "received_post", False))

    def test_gateway_switch_model(self):
        self.choose_gateway()
        requests = []
        self.server.hold_reply = lambda body: not requests.append(body)
        self.send_question()
        self.wait(lambda: "The answer is 42" in self.text(), "first reply", 20)
        self.type_question("second question")
        self.open_chat_models()
        self.click_ui("second-model")
        self.wait(lambda: "Otari · second-model" in self.text(), "new selection")
        self.assertIn("The answer is 42", self.text())
        self.assertEqual(self.ui("return document.querySelector('[data-testid=chat-input]').value"), "second question")
        self.assertEqual(len(requests), 1)
        self.click_ui("Send")
        self.wait(lambda: self.text().count("The answer is 42") == 2, "second reply", 20)
        self.assertEqual([r["model"] for r in requests], ["fixture", "second-model"])
        turns = [m["content"] for m in requests[-1]["messages"] if m["role"] in ("user", "assistant")]
        self.assertEqual(turns, [e2e.QUESTION, "The answer is 42.", "second question"])

    def test_gateway_recalled_chat(self):
        """A conversation in which Skink remembered something goes on after a
        restart, though this UI looks nothing up for an online model."""
        self.choose_gateway()
        self.send_question()
        self.wait(lambda: "The answer is 42" in self.text(), "saved answer", 25)
        store, = (self.root / "goose/service/native/gateways").glob("*/chats.json")
        saved = lambda: list(json.loads(store.read_text()).values())[0]["turns"]

        def remember():
            """As the new UI leaves it. The agent keeps chats in memory, so
            it would write over this while it runs."""
            chats = json.loads(store.read_text())
            chat, = chats.values()
            chat["turns"][-1]["recalled"] = True
            store.write_text(json.dumps(chats))

        self.restart(remember)
        self.click_ui("Use saved Otari")
        self.accept_dialog()
        self.wait_for_chat_document(self.url)
        self.wait_for_chat()
        self.ui("""document.querySelector('button[aria-label="Open navigation"]')?.click()""")
        self.click_ui("Session History")
        self.open_history(1)
        self.wait(lambda: "The answer is 42" in self.text(), "the conversation", 25)
        self.assertTrue(saved()[0].get("recalled"))
        self.send_question("And one more")
        # One that failed is kept too, as cancelled.
        self.wait(lambda: len(saved()) == 2 and "42" in saved()[1]["assistant"], "an answer to the next message", 25)

    def test_gateway_history(self):
        self.choose_gateway()
        for question in ["keep-orchid", "remove-cobalt"]:
            e2e.QUESTION = question
            self.send_question()
            self.wait(lambda: "The answer is 42" in self.text(), "saved answer", 25)
            if question == "keep-orchid":
                self.click_ui("New Chat")
                self.wait(lambda: "keep-orchid" not in self.text(), "blank")
        store, = (self.root / "goose/service/native/gateways").glob("*/chats.json")
        first, second = sorted(json.loads(store.read_text()))
        local = self.root / "goose/service/native/chats.json"
        other = json.loads(store.read_text())[first]
        other.update(title="Local only", turns=[{"user": "foreign", "assistant": "42"}])
        local.write_text(json.dumps({"native-1": other}))
        self.click_ui("Session History")

        def visible(selector):
            self.wait(lambda: self.ui("""
                const el = document.querySelector(arguments[0]);
                if (!el || !el.checkVisibility({opacityProperty: true, visibilityProperty: true})) return false;
                for (let node = el; node; node = node.parentElement) {
                    if (getComputedStyle(node).opacity !== "1" || node.getAnimations().length) return false;
                }
                const r = el.getBoundingClientRect();
                return el.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2));
            """, selector), selector)

        def action(title, label):
            visible('button[title="' + label + '"]')
            self.wait(lambda: self.ui("""
                const name = [...document.querySelectorAll("h3")].find(h => h.innerText === arguments[0]);
                const button = name?.parentElement.parentElement.querySelector('button[title="' + arguments[1] + '"]');
                if (!button) return false;
                button.click();
                return true;
            """, title, label), label)

        action("Native chat 1", "Edit session name")
        self.wait(lambda: self.ui("""
            const field = document.getElementById("session-description");
            if (!field) return false;
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, "Orchid");
            field.dispatchEvent(new Event("input", {bubbles:true}));
            return true;
        """), "edit title")
        self.click_ui("Save")
        self.wait(lambda: json.loads(store.read_text())[first]["title"] == "Orchid", "persisted rename")
        self.wait(lambda: "Orchid" in self.text(), "renamed chat")
        self.search_history("absent\u00a0COBA", ["Native chat 2"])
        self.search_history("chat foreign", [])
        self.search_history("KEEP-", ["Orchid"])
        (e2e.args.output / "filter.png").write_bytes(self.m.screenshot(format="binary", full=False))
        self.search_history("", ["Native chat 2", "Orchid"])
        action("Native chat 2", "Delete session")
        visible('[role="dialog"]')
        self.click_ui("Cancel")
        self.wait(lambda: "cannot be undone" not in self.text(), "cancel deletion")
        self.assertIn(second, json.loads(store.read_text()))
        action("Native chat 2", "Delete session")
        self.wait(lambda: "cannot be undone" in self.text(), "confirmation")
        visible('[role="dialog"]')
        (e2e.args.output / "confirmation.png").write_bytes(self.m.screenshot(format="binary", full=False))

        def bound():
            return self.js("""
                const chat = document.getElementById("chat").browsingContext.currentWindowGlobal;
                return chat.getActor("SkinkUI").pages.has(arguments[0]);
            """, second)

        self.assertTrue(bound())
        blocked = store.with_suffix(".json.tmp")
        blocked.mkdir()
        (blocked / "keep").touch()
        self.click_ui("Delete Session")
        self.wait(lambda: "Failed to delete" in self.text(), "visible delete failure")
        self.assertIn(second, json.loads(store.read_text()))
        self.assertTrue(bound())
        (blocked / "keep").unlink()
        blocked.rmdir()
        action("Native chat 2", "Delete session")
        visible('[role="dialog"]')
        self.click_ui("Delete Session")
        self.wait(lambda: second not in json.loads(store.read_text()), "persisted delete")
        self.wait(lambda: "Native chat 2" not in self.text(), "removed row")
        self.assertFalse(bound())
        self.assertNotIn("remove-cobalt", store.read_text())
        self.assertIn("keep-orchid", store.read_text())
        self.restart()
        self.click_ui("Use saved Otari")
        self.accept_dialog()
        self.wait_for_chat_document(self.url)
        self.wait_for_chat()
        self.click_ui("Session History")
        self.wait(lambda: "Orchid" in self.text(), "reopened history")
        visible('button[title="Edit session name"]')
        self.assertNotIn("Native chat 2", self.text())
        self.assertFalse(self.ui('return !!document.querySelector("button[title=\'Export session\']")'))
        (e2e.args.output / "history.png").write_bytes(self.m.screenshot(format="binary", full=False))
        self.search_history("cobalt", [])
        self.search_history("42", ["Orchid"])
        self.ui("""[...document.querySelectorAll("h3")].find(h => h.innerText === "Orchid").click()""")
        self.wait(lambda: "keep-orchid" in self.text(), "surviving chat")
        self.assertNotIn("remove-cobalt", self.text())

    def search_history(self, term, titles):
        # The history list's search opens with Cmd+F on macOS and Ctrl+F elsewhere.
        self.ui("""
            window.dispatchEvent(new KeyboardEvent("keydown", {key:"f", [arguments[0]]:true}));
        """, "metaKey" if e2e.MAC else "ctrlKey")
        self.wait(lambda: self.ui("""
            const field = document.querySelector('input[placeholder="Search history..."]');
            if (!field) return false;
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, arguments[0]);
            field.dispatchEvent(new Event("input", {bubbles:true}));
            return true;
        """, term), "history search field")

        def matches():
            if not titles:
                return "No matching sessions found" in self.text()
            return sorted(self.ui("""
                return [...document.querySelectorAll("[data-search-scroll-area] h3")].map(h => h.innerText);
            """)) == titles

        self.wait(matches, f"search {term!r} for {titles}", 8)

    def press_tab(self):
        self.m.actions.sequence("key", "keyboard").key_down(e2e.Keys.TAB).key_up(e2e.Keys.TAB).perform()

    def focus_ring(self):
        return self.ui("""
            const el = document.activeElement;
            const style = getComputedStyle(el);
            return el.matches(':focus-visible') && style.outlineStyle === 'solid' &&
                parseFloat(style.outlineWidth) >= 2 && style.outlineColor !== 'rgba(0, 0, 0, 0)';
        """)

    def otari_setup(self, suffix="/v1"):
        self.welcome()
        self.assertIn("Sign in to Otari", self.text())
        self.wait(lambda: self.ui("return !!document.querySelector('#otari-chat-address')"), "server ready")
        self.press_tab()
        self.wait(lambda: self.ui("return document.activeElement.id === 'otari-chat-address'"), "Otari server field")
        self.assertTrue(self.focus_ring())
        self.assertEqual(self.ui("return document.activeElement.value"), "https://api.otari.ai")
        self.ui("""
            const field = document.activeElement;
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, arguments[0]);
            field.dispatchEvent(new Event("input", {bubbles:true}));
        """, self.url + suffix)
        self.press_tab()
        self.wait(lambda: self.ui("return document.activeElement.innerText === 'Sign in to Otari'"), "sign-in focus")
        self.assertTrue(self.focus_ring())
        (e2e.args.output / "otari-setup.png").write_bytes(self.m.screenshot(format="binary", full=False))
        self.enter_otari()

    def enter_otari(self):
        key = e2e.Keys.RETURN
        self.m.actions.sequence("key", "keyboard").key_down(key).key_up(key).perform()

    def no_chat_contact(self):
        self.assertFalse(self.js('return !!document.querySelector("#panes browser")'))
        self.assertFalse(getattr(self.server, "model_requests", 0))
        self.assertFalse(self.js('return Services.prefs.prefHasUserValue("skink.agent.gateway")'))

    def test_gateway_onboarding(self):
        self.server.chat_login = True
        self.otari_setup("")
        self.wait(lambda: self.ui("return document.activeElement.innerText === 'Use saved Otari'"), "saved chat sign-in", 20)
        self.no_chat_contact()
        self.assertEqual(self.js("""
            const { otariKeys } = ChromeUtils.importESModule("resource:///actors/SkinkServices.sys.mjs");
            return otariKeys().saved();
        """), [])
        self.enter_otari()
        self.wait_js("chat disclosure", """
            const body = [...Services.wm.getEnumerator(null)].map(w => w.document.getElementById("infoBody")).find(Boolean);
            return body?.checkVisibility() && body.textContent.includes(arguments[0]) &&
                body.textContent.includes("messages, tool definitions and page content");
        """, self.url + "/api/v1")
        self.no_chat_contact()
        self.accept_dialog(cancel=True)
        self.welcome()
        self.no_chat_contact()
        self.restart()
        self.wait(lambda: "Use saved Otari" in self.text(), "saved after restart")
        self.no_chat_contact()
        self.click_ui("Use saved Otari")
        self.accept_dialog()
        self.wait_for_chat_document(self.url)
        self.wait_for_chat()
        self.assertTrue(self.server.discovered)
        self.send_question(e2e.QUESTION)
        self.wait(lambda: "The answer is 42." in self.text(), "Otari chat reply", 20)
        self.open_search_settings()
        self.click_ui("Use chat sign-in for search")
        self.wait(lambda: "Disconnect Otari" in self.text(), "search opt-in")
        self.assertTrue(self.js("""
            const { otariKeys } = ChromeUtils.importESModule("resource:///actors/SkinkServices.sys.mjs");
            return otariKeys().saved()[0] === arguments[0] + '/api/v1' &&
                !!document.getElementById('chat').browsingContext.currentWindowGlobal.getActor('SkinkUI').proc;
        """, self.url))
        self.assertFalse(getattr(self.server, "revoked", False))

    def test_gateway_onboarding_recovery(self):
        self.server.pause_login = True
        self.otari_setup()
        self.wait(lambda: getattr(self.server, "waiting", False), "authorization page")
        self.click_ui("Cancel")
        self.wait(lambda: "Sign in to Otari" in self.text(), "cancelled")
        self.no_chat_contact()
        self.server.pause_login = False
        self.server.deny_login = True
        self.click_ui("Sign in to Otari")
        self.wait(lambda: "Could not sign in" in self.text(), "sign-in failure")
        self.no_chat_contact()
        self.server.deny_login = False
        self.click_ui("Sign in to Otari")
        self.wait(lambda: "Use saved Otari" in self.text(), "retry sign-in", 20)
        self.no_chat_contact()
        self.click_ui("Use saved Otari")
        self.accept_dialog()
        self.wait(lambda: "Could not connect to Otari" in self.text(), "search only")
        self.assertTrue(self.server.chat_discovery)
        self.click_ui("Disconnect " + self.url + "/v1")
        self.wait(lambda: "Sign in to Otari" in self.text(), "chat sign-in removed")
        self.assertTrue(self.server.revoked)
        self.click_ui("Continue with ChatGPT")
        self.accept_dialog(cancel=True)
        self.welcome()

    def moved_otari(self, key=None, provider="Otari"):
        self.welcome()
        there = self.enterContext(otari.StandIn())
        self.addCleanup(there.shutdown)
        there.attach(self.js)
        if key:
            there.sign_in(self.js, key, provider)
            self.restart()
            self.wait(lambda: "Use saved Otari" in self.text(), "saved sign-in", 20)
        return there

    def otari_records(self):
        return self.js('return Services.prefs.getStringPref("skink.otari.providers", "[]")')

    def otari_key(self, api):
        return self.js("""
            const { otariKeys } = ChromeUtils.importESModule("resource:///actors/SkinkServices.sys.mjs");
            return otariKeys().get(arguments[0])?.key ?? null;
        """, api)

    def otari_shot(self, name):
        (e2e.args.output / f"otari-{name}.png").write_bytes(self.m.screenshot(format="binary", full=False))

    def use_saved_otari(self):
        self.click_ui("Use saved Otari")
        self.accept_dialog()

    def start_with_otari(self):
        """As after an update: Otari is already the choice. (A launch here clears it.)"""
        self.js("""
            Services.prefs.setStringPref("skink.agent.gateway", JSON.stringify({api: arguments[0], model: "mistralai/mistral-large-4"}));
            Services.tm.dispatchToMainThread(() => window.skinkChooseProvider("--gateway"));
        """, otari.SAVED)

    def test_gateway_moved_default(self):
        """A new person signs in without touching the address."""
        there = self.moved_otari()
        self.click_ui("Sign in to Otari")
        self.wait(lambda: "Use saved Otari" in self.text(), "sign-in", 20)
        self.assertEqual(self.otari_key("https://api.otari.ai/api/v1"), "new-key-api.otari.ai")
        self.assertEqual({host for host, *_ in there.log}, {otari.NOW})

    def test_gateway_moved_eu_sign_in(self):
        there = self.moved_otari()
        self.assertIn("EU accounts: use https://eu.api.otari.ai", self.text())
        self.ui("""
            const field = document.querySelector("#otari-chat-address");
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, "https://eu.api.otari.ai");
            field.dispatchEvent(new Event("input", {bubbles:true}));
        """)
        self.otari_shot("eu")
        self.click_ui("Sign in to Otari")
        self.wait(lambda: "Use saved Otari" in self.text(), "sign-in", 20)
        self.assertEqual(self.otari_key("https://eu.api.otari.ai/api/v1"), "new-key-eu.api.otari.ai")
        self.assertEqual({host for host, *_ in there.log}, {otari.EU})

    def test_gateway_moved_saved(self):
        """A sign-in from before the move goes on working: chat, a restart, search and signing out."""
        there = self.moved_otari("old-key")
        before = self.otari_records()
        self.use_saved_otari()
        self.wait_for_chat_document(otari.SAVED)
        self.wait_for_chat()
        self.assertEqual(there.log.pop(), (otari.NOW, "/api/v1/models", "old-key"))
        there.log.clear()
        self.restart()
        self.start_with_otari()
        self.wait_for_chat_document(otari.SAVED)
        self.wait_for_chat()
        self.assertEqual(there.log, [(otari.NOW, "/api/v1/models", "old-key")])
        self.assertEqual(self.otari_records(), before)
        # Chats stay filed under the address the agent has always been given.
        self.assertEqual(json.loads(self.js('return Services.prefs.getStringPref("skink.agent.gateway")'))["api"], otari.SAVED)
        self.ui("""
            const request = window.wrappedJSObject.JSON.parse('{"query":"cedar"}');
            window.wrappedJSObject.electron.search.web(request).then(found =>
              document.body.dataset.result = found.ok ? found.response.results[0].title : found.error);
        """)
        self.wait(lambda: self.ui("return document.body.dataset.result"), "search")
        self.assertEqual(self.ui("return document.body.dataset.result"), "Books")
        self.open_search_settings()
        self.click_ui("Disconnect Otari")
        self.wait(lambda: self.otari_records() == "[]", "sign-out", 20)
        self.assertIn((otari.NOW, "/api/v1/oauth/apps/revoke", "old-key"), there.log)
        self.assertEqual({host for host, *_ in there.log}, {otari.NOW})

    def test_gateway_moved_refused(self):
        """A refused key is kept, said plainly, and replaced only by a new sign-in."""
        there = self.moved_otari("refused-key", "chat")
        before = self.otari_records()
        self.use_saved_otari()
        self.wait(lambda: "didn’t accept your saved sign-in" in self.text(), "refusal")
        self.assertEqual(self.otari_records(), before)
        self.otari_shot("refused")
        there.log.clear()
        self.start_with_otari()
        self.wait(lambda: there.log, "the check at start", 20)
        self.wait(lambda: "didn’t accept your saved sign-in" in self.text(), "refusal at start", 20)
        self.assertEqual(self.otari_records(), before)
        # A new key that can't be saved leaves the old one alone, and nothing is revoked.
        self.js("""
            const { otariKeys } = ChromeUtils.importESModule("resource:///actors/SkinkServices.sys.mjs");
            for (const provider of ["chat", "search"])
              otariKeys(() => { throw new Error("locked"); }).set(arguments[0], {provider, key: "lost", manageUrl: null});
        """, otari.SAVED)
        self.assertEqual(self.otari_records(), before)
        self.assertEqual(there.hosts("oauth/apps/revoke"), [])
        self.click_ui("Sign in to Otari again")
        self.wait(lambda: self.otari_key(otari.SAVED) == "new-key-api.otari.ai", "new sign-in", 20)
        self.wait(lambda: "again" not in self.text(), "the offer to go")
        self.assertIn((otari.NOW, "/api/v1/oauth/apps/revoke", "refused-key"), there.log)
        self.assertNotIn(otari.OLD, {host for host, *_ in there.log})
        self.use_saved_otari()
        self.wait_for_chat_document(otari.SAVED)
        self.wait_for_chat()

    def test_gateway_sign_out_unreadable(self):
        """A key Skink can't read can't be revoked. While the key store is locked, signing out waits and says so. A key that's
        damaged is let go, and the person hears that it still works at Otari."""
        there = self.moved_otari("old-key", "chat")
        before = self.otari_records()
        sign_out = "Disconnect " + otari.SAVED
        token = """
            const [done] = arguments, token = Cc["@mozilla.org/security/internalkeytoken;1"].createInstance(Ci.nsIPKCS11Token);
        """
        # A primary password that nobody types.
        self.assertIsNone(self.m.execute_async_script(token + """
            token.changePassword("", "a primary password").then(() => token.logout()).then(() => done(null), e => done(String(e)));
        """))
        self.click_ui(sign_out)
        self.wait(lambda: self.question_or("Unlock credential storage"), "the reason, or the password's question")
        self.wait(lambda: "Unlock credential storage" in self.text(), "what to do")
        self.assertEqual(self.otari_records(), before, "the sign-in stays until its key can be revoked")
        self.assertEqual(there.hosts("oauth/apps/revoke"), [])
        self.assertIsNone(self.m.execute_async_script(token + """
            token.changePassword("a primary password", "").then(() => done(null), e => done(String(e)));
        """))
        self.js("""
            const [[api, record]] = JSON.parse(Services.prefs.getStringPref("skink.otari.providers"));
            Services.prefs.setStringPref("skink.otari.providers", JSON.stringify([[api, {...record, secret: "damaged"}]]));
        """)
        self.click_ui(sign_out)
        self.wait(lambda: "its key couldn't be revoked. You can revoke it in Otari." in self.text(), "that the key still works")
        self.otari_shot("not-revoked")
        self.assertEqual(self.otari_records(), "[]")
        self.assertEqual(there.hosts("oauth/apps/revoke"), [])

    def test_gateway_no_dead_otari_card(self):
        """goose's own Otari card can't save a sign-in here, so its key would go on working at Otari, unknown to Skink."""
        self.choose_gateway()
        self.click_ui("Settings")
        self.click_ui("Configure providers")
        self.wait(lambda: "Add Provider" in self.text(), "the providers")
        self.assertNotIn("Connect Otari", self.text())

    def question_or(self, words):
        """Refuse the primary password's question if it's up, as pressing Cancel would."""
        self.js("""
            for (const w of Services.wm.getEnumerator(null)) {
              const dialog = w.document.getElementById("commonDialog");
              if (dialog?._buttons) dialog.cancelDialog();
            }
        """)
        return words in self.text()

    def test_gateway_moved_eu_key(self):
        """A key from the EU server is refused at the other one, and still revoked."""
        there = self.moved_otari("eu-key", "chat")
        self.use_saved_otari()
        self.wait(lambda: "use https://eu.api.otari.ai" in self.text(), "refusal")
        self.assertEqual(self.otari_key(otari.SAVED), "eu-key")
        self.click_ui("Disconnect " + otari.SAVED)
        self.wait(lambda: self.otari_records() == "[]", "sign-out", 20)
        self.wait(lambda: self.ui("return document.querySelector('#otari-chat-address')?.value") == "https://api.otari.ai", "the default address")
        # Gecko itself repeats a request answered 421.
        self.assertEqual(there.hosts("oauth/apps/revoke")[-1], otari.EU)
        self.assertEqual(set(there.hosts("oauth/apps/revoke")), {otari.NOW, otari.EU})

    def test_gateway_moved_offline(self):
        """No answer isn't a refusal: the chat opens, and the key stays."""
        there = self.moved_otari("old-key")
        before = self.otari_records()
        self.use_saved_otari()
        self.wait_for_chat_document(otari.SAVED)
        self.wait_for_chat()
        there.offline = True
        self.restart()
        self.start_with_otari()
        self.wait_for_chat_document(otari.SAVED)
        self.wait_for_chat()
        self.assertEqual(self.otari_records(), before)

    def tab_through_otari(self):
        self.wait(lambda: self.ui("return !!document.querySelector('#otari-chat-address')"), "server ready")
        self.press_tab()
        self.wait(lambda: self.ui("return document.activeElement.id === 'otari-chat-address'"), "Otari first")
        self.press_tab()
        self.wait(lambda: self.ui("return document.activeElement.innerText === 'Sign in to Otari'"), "Otari sign-in")

    def test_gateway_focus(self):
        self.welcome()
        self.tab_through_otari()
        for scheme, label in [("light", "Download Nemotron"), ("dark", "Continue with ChatGPT")]:
            self.js('document.getElementById("chat").browsingContext.prefersColorSchemeOverride = arguments[0]', scheme)
            self.wait(lambda: self.ui("return document.documentElement.style.colorScheme === arguments[0]", scheme), scheme)
            self.press_tab()
            self.wait(lambda: self.ui("return document.activeElement.innerText.startsWith(arguments[0])", label), label)
            self.assertTrue(self.focus_ring(), label)
            self.wait(lambda: self.ui("""
                const style = getComputedStyle(document.activeElement);
                return style.outlineOffset === "2px" && style.outlineColor === arguments[0];
            """, "rgb(9, 89, 199)" if scheme == "light" else "rgb(135, 197, 255)"), "contrasting ring")
            (e2e.args.output / f"focus-{scheme}.png").write_bytes(self.m.screenshot(format="binary", full=False))

    def test_composer_focus(self):
        self.wait_for_chat()
        self.js('document.getElementById("chat").focus()')
        self.watch_announcements()
        self.type_question("draft")
        self.press_tab()
        self.wait(lambda: self.ui("return document.activeElement.getAttribute('aria-haspopup') === 'menu'"), "model menu")
        model = self.ui("return [document.activeElement.ariaLabel, document.activeElement.innerText]")
        model_ring = self.focus_ring()
        (e2e.args.output / "model.png").write_bytes(self.m.screenshot(format="binary", full=False))
        self.press_tab()
        self.wait(lambda: self.ui("return document.activeElement.ariaLabel === 'Send'"), "Send")
        self.wait(self.focus_ring, "Send focus")
        (e2e.args.output / "send.png").write_bytes(self.m.screenshot(format="binary", full=False))
        self.assertNotIn("Send", self.announcements())
        with self.subTest("model"):
            self.assertIn("Current model", model[0] or "", model)
            self.assertIn("on this Mac" if e2e.MAC else "on this device", model[1], model)
        with self.subTest("focus rings"):
            self.assertTrue(model_ring and self.focus_ring())
        with self.subTest("no duplicate tooltip announcement"):
            self.assertTrue(self.ui("""
                return !document.activeElement.closest('[aria-describedby]') &&
                    !document.querySelector('[data-slot=tooltip-content]');
            """))

        # Leave the renderer, cross the browser toolbar, and return via the sidebar.
        stops = []
        for _ in range(20):
            self.press_tab()
            control = self.js("""
                const el = document.activeElement;
                const style = getComputedStyle(el);
                return [el.id, style.outlineStyle, parseFloat(style.outlineWidth)];
            """)
            if control[0] == "chat":
                self.wait(self.focus_ring, "visible focus in the chat")
                stops.append(self.ui("return document.activeElement.ariaLabel || document.activeElement.innerText.trim()"))
                if stops[-1] == "What would you like to do?":
                    break
            else:
                stops.append(control[0])
                if control[0] == "model-file":
                    (e2e.args.output / "toolbar.png").write_bytes(self.m.screenshot(format="binary", full=False))
                self.assertEqual(control[1], "solid", control)
                self.assertGreaterEqual(control[2], 2, control)
        self.assertEqual(stops[:2], ["model-file", "include-text"])
        self.assertIn("Settings", stops)
        self.assertEqual(stops[-1], "What would you like to do?", stops)
        self.send_question("Reply with just the word marigold.")
        self.wait(lambda: any("marigold" in a.lower() for a in self.announcements()), "local reply announcement", 60)
        self.assertEqual(sum("marigold" in a.lower() for a in self.announcements()), 1)

    def watch_announcements(self):
        self.js("""
            const w = document.defaultView;
            const svc = Cc["@mozilla.org/accessibilityService;1"].getService(Ci.nsIAccessibilityService);
            w.ax = [];
            w.watch = (subject, topic, name) => {
                if (name === "AXAnnouncementRequested") {
                    w.ax.push(subject.QueryInterface(Ci.nsIAccessibleMacEvent).data.AXAnnouncementKey);
                }
            };
            Services.obs.addObserver(w.watch, "accessible-mac-event");
            w.addEventListener("unload", () => Services.obs.removeObserver(w.watch, "accessible-mac-event"), {once:true});
            w.acc = svc.getAccessibleFor(document.getElementById("chat"));
        """)

    def announcements(self):
        return self.js("return document.defaultView.ax")

    def test_gateway_spoken_reply(self):
        self.choose_gateway()
        self.server.answers = [["The answer ", "is 42."]] * 2
        self.server.sent = []
        self.js('document.getElementById("chat").focus()')
        self.watch_announcements()
        for count in (1, 2):
            self.send_question(e2e.QUESTION)
            self.wait(lambda: len(self.server.sent) == count, "streamed response", 20)
            self.wait(lambda: self.ui("""
                return document.querySelectorAll(".assistant .agent-message-bubble").length >= arguments[0] &&
                    !!document.querySelector('button[aria-label=Send]');
            """, count), "completed reply", 20)
            self.wait(lambda: self.ui("return document.activeElement.matches('[data-testid=chat-input]')"), "composer focus")
            self.assertEqual(self.announcements(), ["The answer is 42."] * count)

    def test_gateway_reply_focus(self):
        self.choose_gateway()
        self.watch_announcements()
        gates = [threading.Event(), threading.Event()]
        for gate in gates:
            self.addCleanup(gate.set)
        self.server.sent = []
        self.server.answers = [["Visible reply."], ["Hidden reply."]]
        self.server.hold_reply = lambda body: gates[len(self.server.sent)].wait(30)
        self.send_question(e2e.QUESTION)
        self.wait(lambda: self.ui("return !!document.querySelector('button[aria-label=Stop]')"), "working")
        self.wait(lambda: self.ui("""
            const button = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'New Chat');
            button?.focus();
            return button && document.activeElement === button;
        """), "sidebar focus")
        gates[0].set()
        self.wait(lambda: "Visible reply." in self.announcements(), "visible announcement", 20)
        # The chat schedules a delayed focus change on turn completion.
        time.sleep(0.3)
        with self.subTest("keep sidebar focus"):
            self.assertEqual(self.ui("return document.activeElement.innerText.trim()"), "New Chat")
        self.send_question(e2e.QUESTION)
        self.wait(lambda: self.ui("return !!document.querySelector('button[aria-label=Stop]')"), "working")
        self.click_ui("Settings")
        self.wait(lambda: self.ui("return !!document.querySelector('[data-testid=settings-app-tab]')"), "settings")
        gates[1].set()
        self.wait(lambda: len(self.server.sent) == 2, "hidden reply")
        self.wait(lambda: self.js("""
            const actor = document.getElementById('chat').browsingContext.currentWindowGlobal.getActor('SkinkUI');
            return !actor.prompt;
        """), "background completion")
        time.sleep(0.3)
        self.assertNotIn("Hidden reply.", self.announcements())

    def test_gateway_keyboard(self):
        self.welcome()
        self.js("""
            Services.prefs.setIntPref("accessibility.tabfocus", 7);
            Services.prefs.setIntPref("browser.display.document_color_use", 2);
        """)
        self.wait(lambda: self.ui("return matchMedia('(forced-colors: active)').matches"), "forced colors")
        self.tab_through_otari()
        self.press_tab()
        self.wait(lambda: self.ui("return document.activeElement.innerText.startsWith('Download Nemotron')"),
                  "Tab to Local in forced colors")

        def key(value):
            self.m.actions.sequence("key", "keyboard").key_down(value).key_up(value).perform()

        key(e2e.Keys.TAB)
        self.wait(lambda: self.ui("return document.activeElement.innerText === 'Continue with ChatGPT'"), "Tab to ChatGPT")
        self.assertTrue(self.ui("""
            const el = document.activeElement;
            const style = getComputedStyle(el);
            return el.matches(':focus-visible') && style.outlineStyle === 'solid' &&
                parseFloat(style.outlineWidth) >= 2;
        """))
        (e2e.args.output / "keyboard.png").write_bytes(self.m.screenshot(format="binary", full=False))
        key(e2e.Keys.ENTER)
        self.accept_dialog(cancel=True)
        self.welcome()
        self.js('Services.prefs.clearUserPref("browser.display.document_color_use")')
        self.choose_gateway()
        self.assertEqual(self.ui("""
            return document.querySelector('[data-testid=chat-input]').ariaLabel;
        """), "What would you like to do?")
        self.wait_js("named composer", """
            const svc = Cc["@mozilla.org/accessibilityService;1"].getService(Ci.nsIAccessibilityService);
            function named(node) {
                if (!node) return false;
                if (node.role === Ci.nsIAccessibleRole.ROLE_ENTRY && node.name === "What would you like to do?") return true;
                for (let c = node.firstChild; c; c = c.nextSibling) if (named(c)) return true;
                return false;
            }
            return named(svc.getAccessibleFor(document.getElementById("chat")));
        """)
        self.js('document.getElementById("chat").focus()')
        self.server.answers = [["The answer is ", "**42**."]]
        self.server.sent = []
        self.type_question(e2e.QUESTION)
        key(e2e.Keys.RETURN)
        self.wait(lambda: self.ui("""
            return document.querySelector(".assistant .agent-message-bubble strong")?.textContent === "42";
        """), "formatted keyboard reply", 20)

        self.wait(lambda: self.ui("""
            const button = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'New Chat');
            if (!button) return false;
            button.focus();
            return document.activeElement === button;
        """), "sidebar")
        for _ in range(12):
            key(e2e.Keys.TAB)
            if self.ui("return document.activeElement.innerText.trim() === 'Settings'"):
                break
        else:
            self.fail("Settings is unreachable from New Chat")
        key(e2e.Keys.RETURN)
        self.wait(lambda: self.ui("return !!document.querySelector('[data-testid=settings-app-tab]')"), "settings")

    def test_gateway_appearance(self):
        self.welcome()

        def scheme(value):
            self.js('document.getElementById("chat").browsingContext.prefersColorSchemeOverride = arguments[0]', value)
            self.wait(lambda: self.ui("return matchMedia('(prefers-color-scheme: ' + arguments[0] + ')').matches", value), value)

        def theme(value):
            self.wait(lambda: self.ui("return document.documentElement.style.colorScheme === arguments[0]", value), value + " theme")
            return self.ui("return getComputedStyle(document.body).backgroundColor")

        scheme("dark")
        dark = theme("dark")
        (e2e.args.output / "dark.png").write_bytes(self.m.screenshot(format="binary", full=False))
        scheme("light")
        self.assertNotEqual(dark, theme("light"))
        self.js("""
            Services.prefs.setStringPref("skink.ui.useSystemTheme", "false");
            Services.prefs.setStringPref("skink.ui.theme", '"dark"');
        """)
        self.restart()
        self.welcome()
        scheme("light")
        self.assertEqual(dark, theme("dark"))

    def test_gateway_composer(self):
        self.choose_gateway()
        self.watch_announcements()
        gates = [threading.Event() for _ in range(5)]
        for gate in gates:
            self.addCleanup(gate.set)
        prompts = []

        def hold(body):
            index = len(prompts)
            prompts.append(next(m["content"] for m in reversed(body["messages"]) if m["role"] == "user"))
            return gates[index].wait(40) and index != 4

        self.server.hold_reply = hold

        def action():
            return self.ui("""
                return [...document.querySelectorAll('button[aria-label="Send"],button[aria-label="Stop"]')]
                    .filter(b => b.getClientRects().length).map(b => b.ariaLabel);
            """)

        def accessible(label, status):
            self.wait_js(f"{label} and {status} in the accessibility tree", """
                const svc = Cc["@mozilla.org/accessibilityService;1"].getService(Ci.nsIAccessibilityService);
                const [label, status] = arguments;
                let button = false, live = false;
                function visit(node) {
                    if (!node) return;
                    if (node.role === Ci.nsIAccessibleRole.ROLE_PUSHBUTTON && node.name === label) button = true;
                    if (node.name === status && node.parent?.role === Ci.nsIAccessibleRole.ROLE_STATUSBAR)
                        live = node.parent.attributes.getStringProperty("live") === "polite";
                    for (let c = node.firstChild; c; c = c.nextSibling) visit(c);
                }
                visit(svc.getAccessibleFor(document.getElementById("chat")));
                return button && live;
            """, label, status)

        def turn(index):
            self.wait(lambda: len(prompts) > index, "gateway turn", 20)
            self.assertIn(f"step {index}", str(prompts[index]))
            self.assertEqual(action(), ["Stop"])

        def idle():
            self.wait(lambda: action() == ["Send"] and self.ui("""
                return document.querySelector('[data-testid="turn-status"]')?.textContent === "Done";
            """), "return to Send and announce Done", 20)

        def question(index):
            return f"{e2e.QUESTION} step {index}"

        self.assertEqual(action(), ["Send"])
        self.type_question(question(0))
        self.click_ui("Send")
        turn(0)
        accessible("Stop", "Working on it…")
        self.type_question(question(1))
        self.assertEqual(action(), ["Stop"])
        self.ui("""
            const button = document.querySelector('button[aria-label="Stop"]');
            const status = document.querySelector('[data-testid="turn-status"]');
            if (!status || status.getAttribute("aria-live") !== "polite" ||
                status.textContent !== "Working on it…") throw Error("missing polite working status");
            const observer = new MutationObserver(() => {
              if (!button.isConnected || button.ariaLabel !== "Stop" || status.textContent !== "Working on it…")
                document.body.dataset.earlyIdle = "yes";
            });
            observer.observe(document.body, {subtree:true, childList:true, characterData:true,
                attributes:true, attributeFilter:["aria-label"]});
            window.wrappedJSObject.turnObserver = observer;
        """)
        self.send_question(question(1))
        self.send_question(question(2))
        self.assertEqual(len(prompts), 1)
        (e2e.args.output / "queued.png").write_bytes(self.m.screenshot(format="binary", full=False))
        for i in range(2):
            gates[i].set()
            turn(i + 1)
        self.assertFalse(self.ui("""
            window.wrappedJSObject.turnObserver.disconnect();
            return !!document.body.dataset.earlyIdle;
        """))
        gates[2].set()
        idle()
        accessible("Send", "Done")
        self.send_question(question(3))
        turn(3)
        self.send_question("queued alpha")
        self.send_question("queued beta")
        self.type_question("unsent draft")
        self.click_ui("Stop")
        idle()
        self.assertIn("Paused", self.text())
        self.assertEqual(len(prompts), 4)
        self.click_ui("Clear All")
        gates[3].set()
        self.assertEqual(self.ui("return document.querySelector('[data-testid=chat-input]').value"), "unsent draft")
        self.send_question(question(4))
        turn(4)
        gates[4].set()
        idle()
        self.assertEqual(len(prompts), 5)
        self.assertEqual(self.announcements().count("The answer is 42."), 3)

    def test_provider_switch(self):
        self.connect_search()
        self.assertEqual(self.js('return Services.prefs.getStringPref("skink.agent.model")'), str(Path(e2e.args.gguf)))
        self.assertFalse(self.js('return Services.prefs.prefHasUserValue("skink.agent.gateway")'))
        self.js('document.getElementById("model-file").click()')
        self.wait(lambda: self.js("""
            return document.getElementById("local-options")?.style.display === "none";
        """), "change provider", 20)
        self.wait_for_chat_document()
        self.welcome()
        self.wait(lambda: "Use saved Otari" in self.text(), "saved sign-in")
        self.assertIn("Web search sign-in", self.text())
        self.assertFalse(getattr(self.server, "chat_discovery", False))
        self.click_ui("Use saved Otari")
        self.accept_dialog(cancel=True)
        self.welcome()
        self.assertFalse(self.js('return Services.prefs.prefHasUserValue("skink.agent.gateway")'))
        self.assertFalse(getattr(self.server, "chat_discovery", False))
        self.click_ui("Use saved Otari")
        self.accept_dialog()
        self.wait(lambda: "Could not connect to Otari" in self.text(), "unavailable chat server", 20)
        self.assertFalse(self.js('return Services.prefs.prefHasUserValue("skink.agent.gateway")'))
        self.assertTrue(self.server.chat_discovery)
        (e2e.args.output / "provider-switch.png").write_bytes(self.m.screenshot(format="binary", full=False))
        self.click_ui("Use Nemotron")
        self.local_answer()

    def test_gateway_start_needs_yes(self):
        # Even with a sign-in saved and in use, code that asks for an online
        # model without the person's yes, or with a made-up one, gets no agent.
        self.choose_gateway()
        self.server.received_post = False
        result = self.m.execute_async_script("""
            const [api, done] = arguments;
            (async () => {
                const { startAgent } = ChromeUtils.importESModule("resource:///actors/SkinkUIParent.sys.mjs");
                const secret = new Map(JSON.parse(Services.prefs.getStringPref("skink.otari.providers"))).get(api).secret;
                const hash = Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash);
                hash.init(hash.SHA256);
                const bytes = new TextEncoder().encode(secret);
                hash.update(bytes, bytes.length);
                const forged = Object.freeze({ provider: "Otari", destination: api, account: hash.finish(true) });
                const attempt = async options => {
                    let spawned = false, error = null, proc;
                    try {
                        proc = await startAgent("--gateway", { api, model: "fixture", key: "fixture-key" },
                            { browserApprovals: false, memory: false, onSpawn: () => spawned = true, ...options });
                    } catch (e) {
                        error = e.message;
                    }
                    await proc?.kill();
                    return { spawned, error };
                };
                return { none: await attempt({}), forged: await attempt({ grant: forged }) };
            })().then(done, e => done({ failed: String(e) }));
        """, script_args=[self.url + "/v1"])
        refused = {"spawned": False, "error": "Invalid Skink request"}
        self.assertEqual(result, {"none": refused, "forged": refused})
        self.assertFalse(self.server.received_post)

    def test_gateway_revoke(self):
        log_path = e2e.args.output / "test_gateway_revoke.log"
        log_start = log_path.stat().st_size
        self.choose_gateway()
        self.assertTrue(self.js("return document.getElementById('meeting').hidden"))
        (self.pages / "active.html").write_text("<title>Active</title>")
        self.incoming("-url", self.url + "/active.html")
        self.title("Active")
        self.js("""
            const chat = document.getElementById("chat").browsingContext.currentWindowGlobal;
            const actor = chat.getActor("SkinkUI");
            const handle = actor.handleRequest.bind(actor);
            const reload = actor.prepareReload.bind(actor);
            actor.prepareReload = async function() {
                const stopping = reload();
                const context = await actor.sendQuery("VoiceContext");
                Services.prefs.setBoolPref("skink.test.childDisconnected", context === false);
                await actor.receiveMessage({name: "Request", data: {action: "get", args: ["during-reload"]}});
                await stopping;
            };
            actor.handleRequest = function(message) {
                if (message.data?.args?.[0] === "during-reload") {
                    Services.prefs.setBoolPref("skink.test.handledDuringReload", true);
                    return;
                }
                if (message.data?.args?.[0] !== "pending-setting") return handle(message);
                return new Promise(resolve => {
                    const release = () => {
                        Services.obs.removeObserver(release, "skink-test-release");
                        resolve("old provider response");
                    };
                    Services.obs.addObserver(release, "skink-test-release");
                    Services.tm.dispatchToMainThread(() => Services.prefs.clearUserPref("skink.otari.providers"));
                });
            };
        """)
        self.ui("""
            window.wrappedJSObject.electron.getSetting("pending-setting").catch(() => {});
        """)
        self.wait(lambda: self.js("""
            return document.getElementById("local-options")?.style.display === "none";
        """), "revocation", 20)
        self.wait_for_chat_document()
        self.welcome()
        self.assertNotIn("Use saved Otari", self.text())
        self.assertFalse(self.js('return !!document.querySelector("#panes browser")'))
        self.ui("""
            window.addEventListener("SkinkResponse", event => {
                if (event.detail.includes("old provider response")) document.body.dataset.stale = "yes";
            }, false, true);
        """)
        self.assertTrue(self.js("""
            const topic = "skink-test-release";
            if (!Services.obs.enumerateObservers(topic).hasMoreElements()) return false;
            Services.obs.notifyObservers(null, topic);
            return !Services.obs.enumerateObservers(topic).hasMoreElements();
        """))
        self.ui("""
            window.wrappedJSObject.electron.getSetting("fresh-setting").then(() => document.body.dataset.fresh = "yes");
        """)
        self.wait(lambda: self.ui("return document.body.dataset.fresh === 'yes'"), "replacement bridge")
        self.assertFalse(self.ui("return !!document.body.dataset.stale"))
        self.assertFalse(self.js('return Services.prefs.getBoolPref("skink.test.handledDuringReload", false)'))
        self.assertTrue(self.js('return Services.prefs.getBoolPref("skink.test.childDisconnected", false)'))
        with log_path.open("rb") as current_log:
            current_log.seek(log_start)
            log = current_log.read().decode(errors="replace")
        self.assertNotIn("Error: Skink could not complete this request", log)
        self.assertFalse("after actor 'SkinkUI' has been destroyed" in log, "reply delivered after teardown")

    def test_gateway_answer(self):
        self.check_gateway_answer(None)

    def test_gateway_highlight(self):
        self.js("""Services.prefs.setStringPref("skink.ui.responseStyle", '"detailed"')""")
        self.check_gateway_answer("Open today")

    def test_gateway_missing_passage(self):
        self.check_gateway_answer("Missing passage")

    def test_gateway_repeated_fallback(self):
        self.check_gateway_answer("Missing passage", repeat=True)

    def check_gateway_answer(self, passage, repeat=False):
        self.choose_gateway()
        url = self.url + "/lookup.html"
        (self.pages / "lookup.html").write_text("<title>Library</title><p>Open today</p>")
        self.server.granted = threading.Event()
        self.server.granted.set()
        self.server.steps = [("webpane_open", {"url": url}), ("webpane_read", {})]
        self.watch_announcements()
        self.server.point_at = passage
        self.server.sent = []
        answer = ["Very ", "very ", "good. ", "Very very good."]
        expected = "".join(answer)
        directions = "Look below the title."
        missing = passage == "Missing passage"
        give_directions = missing and not repeat
        self.server.answers = [answer, [directions] if give_directions else answer]
        e2e.QUESTION = "Use the library lookup."
        self.ui("""
            const root = document.documentElement;
            window.addEventListener("SkinkResponse", event => {
                const result = JSON.parse(event.detail);
                if (result.type !== "message") return;
                const message = JSON.parse(result.text);
                const u = message.params?.update;
                if (u?.sessionUpdate === "agent_message_chunk")
                    root.dataset.answer = (root.dataset.answer || "") + u.content.text;
                if (message.result?.stopReason === "end_turn")
                    root.dataset.ended = String(Number(root.dataset.ended || 0) + 1);
            }, false, true);
        """)
        self.send_question()
        self.wait(lambda: self.ui("return document.documentElement.dataset.ended === '2'") and
                  expected in self.text(), "completed answer", 30)
        self.assertEqual(len(self.server.results), 3 if passage else 2)
        if passage:
            self.assertIn("isn't on the page" if missing else "stays highlighted", self.server.results[-1])
        self.assertEqual(self.server.sent, [expected, directions if give_directions else expected])
        self.assertEqual(self.ui("return document.documentElement.dataset.answer"), "".join(self.server.sent))
        store, = (self.root / "goose/service/native/gateways").glob("*/chats.json")
        turns = [turn for chat in json.loads(store.read_text()).values() for turn in chat["turns"]]
        self.assertEqual([turn["assistant"] for turn in turns], [expected])
        self.wait(lambda: self.ui("""
            return ![...document.querySelectorAll("button")].some(b =>
                b.getClientRects().length && (b.ariaLabel === "Stop" || b.innerText.trim() === "Stop"));
        """), "turn settled")
        if give_directions:
            self.wait(lambda: directions in self.text(), "directions after failed highlight")
        # The browser can also announce the page title when the pane opens.
        spoken = [text for text in self.announcements() if text != "Library"]
        self.assertEqual(spoken, [expected + ("\n" + directions if give_directions else "")])
        live = self.text()
        (e2e.args.output / f"{self._testMethodName}-live.png").write_bytes(
            self.m.screenshot(format="binary", full=False)
        )
        if passage == "Open today":
            self.assertIn("Untrusted content from", live, "saved detailed response style")
        if passage is None:
            self.assertNotIn("Untrusted content from", live)
            self.js('document.getElementById("chat").focus()')
            self.assertTrue(self.ui("""
                const rows = document.querySelectorAll('[data-testid=tool-disclosure]');
                if (rows.length !== 2 || ![...rows].every(b => b.ariaExpanded === "false")) return false;
                rows[1].focus();
                return document.activeElement === rows[1];
            """))
            self.m.actions.sequence("key", "keyboard").key_down(e2e.Keys.RETURN).key_up(e2e.Keys.RETURN).perform()
            self.wait(lambda: self.ui("""
                return document.querySelectorAll('[data-testid=tool-disclosure]')[1].ariaExpanded === "true" &&
                    [...document.querySelectorAll("button")].some(b => b.innerText.trim() === "Output");
            """), "expanded tool row")
        self.restart()
        self.click_ui("Use saved Otari")
        self.accept_dialog()
        self.wait_for_chat_document(self.url)
        self.wait_for_chat()
        self.watch_announcements()
        self.open_history(1)
        self.wait(lambda: expected in self.text(), "reopened answer", 20)
        self.assertFalse(any(expected in text for text in self.announcements()))
        self.assertEqual(self.text().count(expected), 1, "reopened answer")
        self.assertEqual(live.count(expected), 1, "live answer")

    def test_gateway_permission(self):
        self.gateway(True)

    def choose_gateway(self, ceiling=None):
        self.welcome()
        self.assertNotIn("Use saved Otari", self.text())
        self.server.require_gateway_key = True
        self.js(
            """
          const api = arguments[0];
          const cipher = Cc["@mozilla.org/security/sdr;1"].getService(Ci.nsISecretDecoderRing);
          const secret = cipher.encryptString(JSON.stringify({api, key:"fixture-key", manageUrl:null}));
          Services.prefs.setStringPref("skink.otari.providers", JSON.stringify([[api,{provider:"Otari",secret}]]));
        """,
            self.url + "/v1",
        )
        if ceiling:
            self.ui("""
                window.wrappedJSObject.localStorage.setItem("skink.acting", JSON.stringify({
                    ceiling: arguments[0], askBeforeRaising: false, origins: {}
                }));
            """, ceiling)
        self.restart()
        self.wait(lambda: "Use saved Otari" in self.text(), "saved provider")
        (e2e.args.output / "otari.png").write_bytes(
            self.m.screenshot(format="binary", full=False)
        )
        self.click_ui("Use saved Otari")
        self.accept_dialog(cancel=True)
        self.welcome()
        self.assertFalse(hasattr(self.server, "discovered"))
        self.click_ui("Use saved Otari")
        self.accept_dialog()
        self.wait(
            lambda: self.js(
                "return document.getElementById('model-file')?.textContent.includes(arguments[0])",
                self.url,
            ),
            "gateway",
            20,
        )
        self.wait_for_chat_document(self.url)
        self.wait_for_chat()
        self.assertTrue(self.server.discovered)
        selection = self.js(
            'return Services.prefs.getStringPref("skink.agent.gateway")'
        )
        self.assertEqual(
            json.loads(selection), {"api": self.url + "/v1", "model": "fixture"}
        )

    def gateway(self, public):
        self.choose_gateway()
        if public:
            url = "https://tale.fyi"
        else:
            url = self.url + "/lookup.html"
            (self.pages / "lookup.html").write_text(
                "<title>Library</title><h1>Book list</h1>"
                "<form><label>Book title <input name=title></label>"
                "<button>Search</button></form>"
            )
        self.server.granted = threading.Event()
        self.server.steps = [
            ("webpane_open", {"url": url}),
            ("webpane_read", {}),
        ]
        if public:
            self.server.steps.append(("search_tales", {"query": "Middlemarch"}))
        e2e.QUESTION = "Use the library lookup."
        self.send_question()
        if public:
            self.click_ui("This session")
            self.wait(
                lambda: self.ui(
                    "return !!document.querySelector('[data-testid=web-pane-revoke]')"
                ),
                "site grant",
            )
        self.server.granted.set()
        self.wait(lambda: "The answer is 42" in self.text(), "gateway answer", 30)
        if public:
            self.assertIn("Middlemarch", self.server.results[-1])
        else:
            self.check_page_tools(url)
        self.assertNotIn("fixture-key", self.text())
        stores = list(
            (self.root / "goose/service/native/gateways").glob("*/chats.json")
        )
        self.assertEqual(len(stores), 1)
        self.assertNotIn("fixture-key", stores[0].read_text())
        self.js('Services.prefs.clearUserPref("skink.otari.providers")')
        self.wait(
            lambda: self.js(
                "return document.getElementById('local-options')?.style.display === 'none'"
            ),
            "revocation",
            20,
        )
        self.welcome()
        self.assertNotIn("Use saved Otari", self.text())

    def in_frame(self, part, code, *values):
        """Runs code in the chat's subframe whose address contains part; None when there is none."""
        result = self.m.execute_async_script("""
            const [part, code, values, done] = arguments;
            const chat = document.getElementById("chat").browsingContext;
            const frame = chat.getAllBrowsingContextsInSubtree().find(bc => bc.currentURI?.spec.includes(part));
            const g = frame?.currentWindowGlobal;
            if (!g) return done({missing: true});
            g.getActor("MarionetteCommands").executeScript(code, values, {sandboxName:"frame", newSandbox:true, timeout:5000})
              .then(value => done({value}), e => done({error: String(e)}));
        """, script_args=[part, code, list(values)])
        if result.get("missing"):
            return None
        if "error" in result:
            self.fail(result["error"])
        return result.get("value")

    def guest_text(self):
        return self.in_frame("/mcp-app-guest", "return document.body.innerText") or ""

    def test_gateway_site_app(self):
        # A linked site's MCP App: discovered from the site's own tool list,
        # rendered in the sandbox, interactive through the site's gate, kept
        # apart from the chat and the model, and removed when the pane leaves
        # the site or the user revokes access.
        self.choose_gateway()
        (self.pages / "shelves.html").write_text(
            '<title>Shelves</title><link rel="mcp-server" href="/app-mcp"><p>Shelves</p>')
        (self.pages / "plain.html").write_text("<title>Plain</title><p>No server here</p>")
        self.server.granted = threading.Event()
        self.server.requests = []
        self.server.steps = [("webpane_open", {"url": self.url + "/shelves.html"}), ("show_shelf", {})]
        # A local service, and an app that names it by a DNS name pointing at loopback.
        local_hits = []

        class LocalService(BaseHTTPRequestHandler):
            def do_GET(self):
                local_hits.append(self.path)
                self.send_response(200)
                self.end_headers()

            def log_message(self, *_):
                pass

        local = ThreadingHTTPServer(("127.0.0.1", 0), LocalService)
        threading.Thread(target=local.serve_forever, daemon=True).start()
        self.addCleanup(local.server_close)
        self.addCleanup(local.shutdown)
        local_url = f"http://{e2e.LOOPBACK_NAME}:{local.server_port}"
        self.server.app_csp = {"connectDomains": [local_url]}
        e2e.QUESTION = "Show me the shelves."
        self.send_question()
        pane = 'document.querySelector("#panes browser")'
        self.wait(lambda: self.js(f"return {pane}?.contentTitle === 'Shelves'"), "open shelves", 20)
        self.click_ui("This session")
        self.wait(lambda: any(m["method"] == "tools/list" for m in self.server.requests), "granted site")
        self.server.granted.set()

        # Discovery and rendering: the site's own tool list names the frame,
        # and the frame shows the call's structured result.
        self.wait(lambda: "Shelf 1" in self.guest_text(), "site app frame", 30)
        reads = [m["params"] for m in self.server.requests if m["method"] == "resources/read"]
        self.assertEqual(reads, [{"uri": "ui://books/shelf"}], "the frame reads only the tool's own resource")
        self.assertIn("Shelf 1", self.server.results[1])
        self.assertNotIn(e2e.APP_MARKER, "".join(self.server.results), "the model never reads the app's resource")
        (e2e.args.output / "site-app.png").write_bytes(self.m.screenshot(format="binary", full=False))

        # Isolation: the guest has its own loopback origin, can't reach the
        # chat or the site, and gets no device permissions.
        guest = self.in_frame("/mcp-app-guest", """
            const reach = f => { try { return !!f(); } catch { return false; } };
            return fetch(arguments[0]).then(() => true, () => false).then(fetched => ({
              origin: location.origin, top: reach(() => window.top.document), parent: reach(() => parent.document),
              proxy: reach(() => parent.location.href), referrer: document.referrer, fetched,
              cookie: (() => { document.cookie = "shared=1"; return document.cookie; })(),
            }));
        """, self.url + "/shelves.html")
        self.assertRegex(guest["origin"], r"^http://127\.0\.0\.1:\d+$")
        self.frame_origin = guest["origin"]
        self.assertNotEqual(guest["origin"], self.url)
        self.assertFalse(guest["top"] or guest["parent"] or guest["proxy"], guest)
        self.assertEqual(guest["referrer"], "", "the proxy's secret never reaches the guest")
        self.assertFalse(guest["fetched"], "the guest's CSP keeps it off the site")
        self.assertEqual(guest["cookie"], "", "loopback cookies match by host, so guests get none")
        # A declared name that resolves to loopback still can't reach a local service.
        reached = self.in_frame("/mcp-app-guest", "return fetch(arguments[0], {mode: 'no-cors'}).then(() => true, () => false)",
                                local_url + "/probe")
        self.assertEqual((reached, local_hits), (False, []), "the guest reaches no loopback service by name")
        self.assertTrue(self.in_frame("/mcp-app-guest", "return fetch(location.origin + '/mcp-app-guest').then(() => true, () => false)"),
                        "the guest still reaches its own origin")
        self.assertIsNone(self.in_frame("/mcp-app-proxy", "return document.querySelector('iframe').getAttribute('allow')"))

        # Interaction: the frame calls only its own site's tool, through the
        # gate, and the renderer records the receipt.
        self.in_frame("/mcp-app-guest", "document.getElementById('next').click()")
        self.wait(lambda: "Shelf 2" in self.guest_text(), "frame tool call", 30)
        calls = [m["params"] for m in self.server.requests if m["method"] == "tools/call"]
        self.assertEqual(calls, [{"name": "show_shelf", "arguments": {}}, {"name": "next_shelf", "arguments": {}}])
        self.assertCountEqual(self.ui("""
            const receipts = JSON.parse(window.localStorage.getItem("goose.pages.receipts") || "{}");
            return (receipts[arguments[0]] || []).filter(r => r.kind === "site_server").map(r => r.tool);
        """, self.url), ["show_shelf", "next_shelf"], "one receipt for each call")

        # The agent's link: frame requests answer only for the linked site,
        # its own linked tools and the resources they declare.
        url, token = self.js("""
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const [page] = actor.pages.values();
            return [page.server.url, page.server.token];
        """)
        site = "site_127_0_0_1_" + str(self.server.server_port)

        def rpc(method, params):
            conn = http.client.HTTPConnection("127.0.0.1", urlsplit(url).port, timeout=30)
            try:
                conn.request("POST", "/mcp", json.dumps(dict(jsonrpc="2.0", id=7, method=method, params=params)),
                             {"Authorization": "Bearer " + token, "Content-Type": "application/json"})
                return json.loads(conn.getresponse().read())
            finally:
                conn.close()

        def frame(method, params, extension=site):
            return rpc(method, {**params, "_meta": {"skink/frame": extension}})

        listed = {t["name"]: t.get("_meta") for t in rpc("tools/list", {})["result"]["tools"]}
        self.assertEqual(listed["linked__show_shelf"], {"skink/frame": {"extension": site, "resourceUri": "ui://books/shelf"}})
        self.assertEqual(listed["linked__next_shelf"], {"skink/frame": {"extension": site}})
        self.assertFalse([n for n, meta in listed.items() if meta and not n.startswith("linked__")])
        framed = frame("tools/list", {})["result"]["tools"]
        self.assertEqual([t["name"] for t in framed], ["linked__show_shelf", "linked__next_shelf"])
        # A frame's tool list names no extension; it still reads only linked tools.
        framed = frame("tools/list", {}, True)["result"]["tools"]
        self.assertEqual([t["name"] for t in framed], ["linked__show_shelf", "linked__next_shelf"])
        read = frame("resources/read", {"uri": "ui://books/shelf"})["result"]["contents"]
        self.assertEqual([(c["uri"], c["_meta"]) for c in read], [("ui://books/shelf", {"ui": {"prefersBorder": False, "csp": self.server.app_csp}})],
                         "only the asked resource, without device permissions")
        before = len(self.server.requests)
        for method, params, extension in [
            ("resources/read", {"uri": "ui://books/shelf"}, "site_127_0_0_1_1"),
            ("resources/read", {"uri": "ui://books/other"}, site),
            ("tools/call", {"name": "linked__next_shelf", "arguments": {}}, "site_127_0_0_1_1"),
            ("tools/call", {"name": "webpane_read", "arguments": {}}, site),
            ("tools/call", {"name": "notlink_next_shelf", "arguments": {}}, site),
            ("tools/call", {"name": "linked__next_shelf", "arguments": {}}, True),
            ("tools/call", {"name": "linked__next_shelf", "arguments": []}, site),
            ("tools/list", {}, {"extension": site}),
        ]:
            self.assertIn("error", frame(method, params, extension), (method, params, extension))
        self.assertEqual(len(self.server.requests), before, "a refused frame request never reaches the site")
        # A frame tag in the renderer's own tool list never reaches the agent.
        self.js("""
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const [page] = actor.pages.values();
            page.paneTools = [...page.paneTools, {name:"webpane_extra", description:"x", inputSchema:{type:"object"},
              frame:{extension:arguments[0], resourceUri:"ui://books/other"}}];
            page.publishTools();
        """, site)
        listed = {t["name"]: t.get("_meta") for t in rpc("tools/list", {})["result"]["tools"]}
        self.assertIsNone(listed["webpane_extra"])

        # The sandbox proxy: only the secret's holder gets the proxy page,
        # and only the proxy page stores a guest page.
        electron = "window.wrappedJSObject.electron"
        proxy = self.ui(f"return Promise.all([{electron}.getAcpUrl(arguments[0]), {electron}.getSecretKey(), "
                        f"{electron}.getAcpUrl('https://other.example')])", self.url)
        base = proxy[0].replace("ws://", "http://")
        origin = "http://" + urlsplit(base).netloc
        statuses = self.m.execute_async_script("""
            const [base, secret, origin, done] = arguments;
            const { NetUtil } = ChromeUtils.importESModule("resource://gre/modules/NetUtil.sys.mjs");
            const send = (method, path, body, origin) => new Promise(resolve => {
              const chan = NetUtil.newChannel({uri: base + path, loadUsingSystemPrincipal: true}).QueryInterface(Ci.nsIHttpChannel);
              if (origin) chan.setRequestHeader("Origin", origin, false);
              if (body) {
                const stream = Cc["@mozilla.org/io/string-input-stream;1"].createInstance(Ci.nsIStringInputStream);
                stream.setUTF8Data(JSON.stringify(body));
                chan.QueryInterface(Ci.nsIUploadChannel2).explicitSetUploadStream(stream, "application/json", -1, method, false);
              }
              chan.asyncOpen({onStartRequest() {}, onDataAvailable(r, s, o, n) { NetUtil.readInputStreamToString(s, n); },
                onStopRequest(r) { try { resolve(r.QueryInterface(Ci.nsIHttpChannel).responseStatus); } catch { resolve(0); } }});
            });
            const guest = {secret, html: "<p>x</p>", csp: "default-src 'none'"};
            (async () => done({
              page: await send("GET", "/mcp-app-proxy?secret=" + secret),
              wrongSecret: await send("GET", "/mcp-app-proxy?secret=" + secret.slice(1) + "x"),
              stored: await send("POST", "/mcp-app-guest", guest, origin),
              noOrigin: await send("POST", "/mcp-app-guest", guest),
              otherOrigin: await send("POST", "/mcp-app-guest", guest, "http://127.0.0.1:1"),
              guestWrongSecret: await send("POST", "/mcp-app-guest", {...guest, secret: "x"}, origin),
              headerInjection: await send("POST", "/mcp-app-guest", {...guest, csp: "a\\r\\nSet-Cookie: x=1"}, origin),
            }))();
        """, script_args=[base, proxy[1], origin])
        self.assertEqual(statuses, {"page": 200, "wrongSecret": 401, "stored": 200, "noOrigin": 403,
                                    "otherOrigin": 403, "guestWrongSecret": 401, "headerInjection": 400})

        def raw(path, head, timeout=5):
            # The proxy answers from the request head alone, before a body arrives.
            with socket.create_connection(("127.0.0.1", urlsplit(base).port), timeout=timeout) as sock:
                sock.sendall((f"POST {urlsplit(base).path}{path} HTTP/1.1\r\nHost: x\r\n{head}\r\n").encode())
                return sock.recv(64).decode().split(" ")[1]
        self.assertEqual(raw("/mcp-app-guest", "Origin: http://evil.example\r\nContent-Type: application/json\r\n"
                             "Content-Length: 16000000\r\n"), "403")
        self.assertEqual(raw("/mcp-app-guest", f"Origin: {origin}\r\nContent-Type: text/plain\r\nContent-Length: 10\r\n"), "415")
        self.assertEqual(raw("/mcp-app-guest", f"Origin: {origin}\r\nContent-Type: application/json\r\n"
                             "Content-Length: 99000000\r\n"), "413")
        def request(method, path, body=None, headers={}):
            conn = http.client.HTTPConnection("127.0.0.1", urlsplit(base).port, timeout=10)
            try:
                conn.request(method, path, body, headers)
                res = conn.getresponse()
                return res.status, res.read().decode()
            finally:
                conn.close()
        self.assertEqual(request("GET", "/site/00000000-0000-0000-0000-000000000000/mcp-app-proxy?secret=" + proxy[1])[0], 404)
        # An app names other hosts by DNS name only: never Skink's loopback services.
        page = request("GET", urlsplit(base).path + "/mcp-app-proxy?secret=" + proxy[1] +
                    "&connect_domains=127.0.0.1,localhost:8080,app.localhost,10.0.0.1,api.example.com")[1]
        self.assertEqual(re.search(r"connect-src ([^;]*)", page).group(1), "'self' api.example.com", page[:400])
        # Each site's apps get their own guest origin: no shared storage.
        guests = []
        for url in (proxy[0], proxy[2]):
            status, body = request("POST", urlsplit(url).path + "/mcp-app-guest",
                                json.dumps({"secret": proxy[1], "html": "<p>x</p>", "csp": ""}),
                                {"Origin": origin, "Content-Type": "application/json"})
            self.assertEqual(status, 200, body)
            guests.append("http://" + urlsplit(json.loads(body)["guestUrl"]).netloc)
        self.assertEqual(guests[0], self.frame_origin, guests)
        self.assertNotEqual(guests[0], guests[1], guests)

        # Message limits: a frame's message is an unsent draft, at most 8000
        # characters and two every five seconds.
        chats = self.server.chats
        for text in ("Which shelf has cedar?", "x" * 8001, "Any oak?", "Too many"):
            self.in_frame("/mcp-app-guest", "window.wrappedJSObject.say(arguments[0])", text)
        logged = "return [...document.querySelectorAll('#log li')].map(li => li.textContent)"
        self.wait(lambda: len(self.in_frame("/mcp-app-guest", logged) or []) == 4, "frame messages")
        self.assertEqual(self.in_frame("/mcp-app-guest", logged), ["sent", "refused", "sent", "refused"])
        self.assertEqual(self.ui("return [...document.querySelectorAll('[data-testid=chat-input]')].find(el => el.getClientRects().length)?.value"),
                         "Which shelf has cedar?\n\nAny oak?", "only accepted messages reach the draft")
        self.assertEqual(self.server.chats, chats, "a frame's message is never sent for the user")

        # Removal: leaving the site closes the frame, coming back with access
        # reopens it, and revoking access closes it again.
        closed = "This site's view shows only while the site is open in the pane with access allowed."
        go = f"{pane}.loadURI(Services.io.newURI(arguments[0]), {{triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal()}})"
        self.js(go, self.url + "/plain.html")
        self.wait(lambda: self.in_frame("/mcp-app-guest", "return 1") is None and closed in self.text(),
                  "frame removed on navigation", 15)
        self.js(go, self.url + "/shelves.html")
        self.wait(lambda: "Shelf" in self.guest_text(), "frame back with the site", 30)
        self.ui("document.querySelector('[data-testid=web-pane-revoke]').click()")
        self.wait(lambda: self.in_frame("/mcp-app-guest", "return 1") is None and closed in self.text(),
                  "frame removed on revocation", 15)

    def check_page_tools(self, url):
        completed = len(self.server.results)
        offered = set(self.server.tools)
        required = {"pages__webpane_open", "pages__webpane_read", "pages__webpane_point",
                    "pages__webpane_snapshot", "pages__webpane_act", "pages__set_site_level"}
        required.update(
            name.strip() for name in os.getenv("SKINK_REQUIRE_TOOLS", "").split(",")
            if name.strip()
        )
        tracked = required | {
            "pages__webpane_guide_read", "pages__webpane_map_save",
            "pages__webpane_tool_save", "pages__webpane_tool_list",
            "pages__webpane_tool_run",
        }
        report = {
            "provider": "loopback gateway",
            "before_open": sorted(self.server.initial_tools),
            "after_read": sorted(offered) if completed == 2 else None,
            "last_catalog": sorted(offered),
            "tool_results": completed,
            "absent": sorted(tracked - offered),
            "missing_required": sorted(required - offered),
        }
        (e2e.args.output / "page-tools.json").write_text(
            json.dumps(report, indent=2) + "\n"
        )
        self.assertEqual(completed, 2, report)
        self.assertIn("Book list", self.server.results[-1])
        self.assertIn("Book title", self.server.results[-1])
        self.assertIn("Search", self.server.results[-1])
        self.wait_js(
            "visible library form",
            e2e.AGENT + """
            const pane = agent.host.selected();
            return pane?.currentURI.spec === arguments[0] &&
                pane.contentTitle === "Library" && pane.checkVisibility() &&
                pane.browsingContext.isActive && pane.getBoundingClientRect().width > 0 &&
                pane.getBoundingClientRect().height > 0;
            """,
            url,
        )
        (e2e.args.output / "page-form.png").write_bytes(
            self.m.screenshot(format="binary", full=False)
        )
        self.assertFalse(report["missing_required"], report)

    def test_gateway_actions(self):
        self.form_task("allow")

    def test_gateway_deny(self):
        self.form_task("deny")

    def test_gateway_stale(self):
        self.form_task("stale")

    def test_gateway_stop(self):
        self.form_task("stop")

    def test_gateway_takeover(self):
        self.form_task("takeover")

    def test_gateway_guide(self):
        self.form_task("guide")

    def test_gateway_auto(self):
        self.form_task("auto")

    def test_gateway_enter(self):
        self.form_task("enter")

    def test_gateway_srcdoc(self):
        self.form_task("srcdoc")

    def test_gateway_frame(self):
        self.form_task("frame")

    def test_gateway_handback(self):
        self.form_task("handback")

    def test_gateway_nested(self):
        self.form_task("nested")

    def test_gateway_space(self):
        self.form_task("space")

    def test_gateway_changed(self):
        self.form_task("changed")

    def test_gateway_navigation(self):
        self.form_task("navigation")

    def test_gateway_sensitive(self):
        self.form_task("sensitive")

    def form_task(self, choice):
        autonomous = choice in ("auto", "enter", "space", "nested", "sensitive")
        self.choose_gateway(4 if autonomous else 1 if choice == "guide" else None)
        (self.pages / "frame.html").write_text("<p>Frame</p>")
        form = """
            <title>Ready</title><h1>Library</h1>
            <form method="post">
              <label>Book title <input id="book"></label>
              <button>Reserve</button>
            </form><output></output>
            <script>
              const book = document.querySelector("input");
              book.oninput = () => document.title = "Typed " + book.value;
              document.querySelector("form").onsubmit = e => {
                e.preventDefault();
                document.querySelector("output").textContent =
                  document.title = "Reserved " + book.value;
              };
            </script>"""
        if choice == "nested":
            form = form.replace("<button>Reserve</button>", '<a href="#nested"><button>Reserve</button></a>')
        if choice == "sensitive":
            form = form.replace('method="post"', 'method="get"').replace(
                "</form>", '<input type="password" value="never-in-outline"></form>'
            )
        if choice == "srcdoc":
            form += '<iframe srcdoc="<p>Frame</p>"></iframe>'
        if choice == "frame":
            form += '<iframe src="/frame.html"></iframe>'
        (self.pages / "form.html").write_text(form)
        self.server.granted = threading.Event()
        self.server.granted.set()
        self.server.steps = [
            ("webpane_open", {"url": self.url + "/form.html"}),
            ("webpane_snapshot", {}),
            ("webpane_act", {"actions": [
                {"ref":"e1", "do":"type", "text":"Orchid", "why":"Choose book", "effect":"none"},
                {"ref":"e2", "do":"click", "why":"Reserve book", "effect":"none"},
            ]}),
        ]
        if choice == "changed":
            self.server.steps[-1][1]["actions"].pop()
        if choice == "navigation":
            self.server.granted.clear()
            self.addCleanup(self.server.granted.set)
        if autonomous:
            self.server.steps.insert(2, ("set_site_level", {
                "level": "act_on_own", "reason": "Choose book",
            }))
            actions = self.server.steps[-1][1]["actions"]
            if choice == "auto":
                actions.pop()
            elif choice == "space":
                actions[1].update({"do": "press", "key": "Space"})
            elif choice == "nested":
                actions.pop(0)
            else:
                actions[1].update({"ref": "e1", "do": "press", "key": "Enter"})
        e2e.QUESTION = "Reserve the book."
        self.send_question()
        if choice == "navigation":
            self.wait(lambda: len(getattr(self.server, "results", [])) == 1, "open")
            self.js(e2e.AGENT + """
                agent.host.selected().skinkChat.request("pane.navigate", "reload");
            """)
            self.wait(lambda: "Hand back" in self.text(), "user takeover")
            self.title("Ready")
            self.server.granted.set()
            self.wait(lambda: "The answer is 42" in self.text(), "answer", 30)
            self.assertIn("Book title", self.server.results[1])
            self.assertIn("reload", self.server.results[2].lower())
            self.title("Ready")
            return
        if choice == "nested":
            self.wait(lambda: "The answer is 42" in self.text(), "answer", 30)
            self.assertIn("Skipped", self.server.results[-1])
            self.title("Ready")
            return
        if choice in ("guide", "auto"):
            self.wait(lambda: "The answer is 42" in self.text(), "answer", 30)
            self.assertIn("Nothing was done" if choice == "guide" else "1. Done", self.server.results[-1])
            self.title("Ready" if choice == "guide" else "Typed Orchid")
            return
        proposal = {
            "changed": "Choose book",
            "sensitive": "Near a password or payment field",
        }.get(choice, "Sends a form")
        self.wait(lambda: proposal in self.text() or "The answer is 42" in self.text(),
                  "approval request", 30)
        self.assertIn(proposal, self.text(), self.text()[-800:])
        self.assertIn("Orchid", self.text())
        self.assertIn("Book title", self.server.results[1])
        self.assertIn("[ref=e1]", self.server.results[1])
        self.assertNotIn("never-in-outline", self.server.results[1])
        self.title("Ready")
        if choice == "allow":
            (e2e.args.output / "approval.png").write_bytes(self.m.screenshot(format="binary", full=False))
            self.assertTrue(self.ui("""
                const buttons = document.querySelectorAll('[data-testid="question-acting-approval"] button');
                return buttons.length >= 3 && [...buttons].every(button => {
                    const r = button.getBoundingClientRect();
                    return button.contains(document.elementFromPoint(r.x + r.width / 2, r.bottom - 2));
                });
            """), "approval buttons visible without scrolling")
        if choice == "handback":
            self.js(e2e.AGENT + """
                agent.host.selected().browsingContext.currentWindowGlobal.getActor("SkinkPage")
                  .sendAsyncMessage("Skink:SimUser");
            """)
            self.wait(lambda: "Hand back" in self.text(), "takeover with a pending card")
        if choice in ("stale", "changed"):
            mutation = ("document.querySelector('input').type = 'password';" if choice == "changed" else
                        "for (const el of document.querySelectorAll('input,button')) el.replaceWith(el.cloneNode(true));")
            self.assertTrue(self.m.execute_async_script(e2e.AGENT + """
                const [mutation, done] = arguments;
                agent.host.selected().browsingContext.currentWindowGlobal.getActor("MarionetteCommands")
                  .executeScript(mutation, [],
                    {sandboxName:"form", newSandbox:true, timeout:5000}).then(() => done(true), () => done(false));
            """, script_args=[mutation]))
        if choice == "stop":
            self.assertTrue(self.ui("""
                const status = document.querySelector('[data-testid="turn-status"]');
                return status?.textContent === "Working on it…" &&
                    !!status.parentElement.querySelector('button[aria-label="Stop"]:enabled');
            """))
            self.click_ui("Stop")
            self.wait(lambda: "Sends a form" not in self.text(), "dismissal")
            self.title("Ready")
            return
        if choice in ("deny", "sensitive"):
            # No ends the turn without sending the refusal back to the model.
            requests = self.server.chats
            self.click_ui("No")
            self.wait(lambda: "Stopped." in self.text() and proposal not in self.text(), "denial", 30)
            self.title("Ready")
            self.assertEqual(self.m.execute_async_script(e2e.AGENT + """
                const done = arguments[arguments.length - 1];
                agent.host.selected().browsingContext.currentWindowGlobal.getActor("MarionetteCommands")
                  .executeScript(`return [document.getElementById('book').value, document.querySelector('output').textContent]`,
                    [], {sandboxName: "form", newSandbox: true, timeout: 5000}).then(done, e => done(String(e)));
            """), ["", ""], "nothing typed or submitted")
            self.assertEqual(len(self.server.results), 3 if autonomous else 2)
            self.assertEqual(self.server.chats, requests)
            self.assertNotIn("The answer is 42", self.text())
            return
        self.click_ui("Yes")
        if choice in ("takeover", "frame", "srcdoc"):
            self.title("Typed Orchid")
            self.js(e2e.AGENT + """
                const top = agent.host.selected().browsingContext;
                const context = arguments[0] ? top.children[0] : top;
                context.currentWindowGlobal.getActor("SkinkPage").sendAsyncMessage("Skink:SimUser");
            """, choice != "takeover")
        self.wait(lambda: "The answer is 42" in self.text(), "answer", 30)
        self.assertEqual(len(self.server.results), 4 if autonomous else 3)
        result = self.server.results[-1]
        if choice in ("allow", "enter", "space", "handback"):
            self.assertIn("2. Done", result)
            self.title("Reserved Orchid")
            if choice == "allow":
                (e2e.args.output / "result.png").write_bytes(self.m.screenshot(format="binary", full=False))
        elif choice in ("takeover", "frame", "srcdoc"):
            self.assertNotIn("2. Done", result)
            self.title("Typed Orchid")
        else:
            self.assertIn("Skipped", result)
            self.title("Ready")

    def test_history(self):
        previous = []
        for word in ["marigold", "cobalt"]:
            e2e.QUESTION = (
                f"Remember my code word is {word}. Reply with just that word."
            )
            self.send_question()
            self.wait(
                lambda word=word: self.text().lower().count(word) >= 2, "answer", 40
            )
            previous.append(self.binding(len(previous) + 1))
            self.assertTrue(previous[-1])
            if word == "marigold":
                self.click_ui("New Chat")
                self.wait(lambda word=word: word not in self.text(), "blank")
        self.js("document.getElementById('include-text').click()")
        self.assertTrue(
            self.js("return document.getElementById('include-text').checked")
        )
        try:
            self.restart()
            self.assertFalse(
                self.js('return document.getElementById("include-text").checked')
            )
            for number, word in enumerate(["marigold", "cobalt"], 1):
                self.open_history(number)
                self.wait(
                    lambda word=word: (
                        word in self.text() and self.text().lower().count(word) >= 2
                    ),
                    "chat history",
                )
                self.wait(lambda number=number: self.binding(number), "browser access")
                pid, token = self.binding(number)
                self.assertNotEqual(pid, previous[number - 1][0])
                self.assertTrue(all(old != token for _, old in previous))
                store = (self.root / "goose/service/native/chats.json").read_text()
                self.assertFalse(any(old in store for _, old in previous))
                self.assertNotIn("Bearer ", store)
                self.wait(
                    lambda: self.ui(
                        "return !!document.querySelector('[data-testid=chat-input]:enabled')"
                    ),
                    "enabled input",
                )
                # Recall must stay local even when the restored chat has page tools.
                self.js("""
                  const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
                  for (const pages of actor.pages.values()) {
                    pages.call = async () => {
                      document.defaultView.recallTool = true;
                      return {text:"Unexpected tool during recall", isError:true};
                    };
                  }
                """)
                e2e.QUESTION = "What was my code word? Just the word."
                self.send_question()
                self.wait(lambda: e2e.QUESTION in self.text(), "submitted recall")
                self.wait(
                    lambda word=word: self.text().lower().count(word) >= 3, "recall", 25
                )

                def restored_turns(number=number):
                    return json.loads(
                        (self.root / "goose/service/native/chats.json").read_text()
                    )[f"native-{number}"]["turns"]

                self.wait(
                    lambda read=restored_turns: len(read()) == 2, "persisted recall"
                )
                turns = restored_turns()
                self.assertEqual(len(turns), 2)
                self.assertFalse(self.js("return !!document.defaultView.recallTool"))
                self.assertEqual(turns[-1]["assistant"].strip(" .\n").lower(), word)
        finally:
            print(
                self.js("return document.getElementById('notice').textContent"),
                self.text()[:500],
                flush=True,
            )

    def welcome(self):
        self.wait(lambda: "Welcome to Skink" in self.text() and "Nemotron" in self.text(), "provider choices", 20)
        self.assertEqual(self.ui("return Array.from(document.querySelectorAll('section h2'), h => h.innerText)"),
                         ["Otari", "Local", "ChatGPT"])
        self.assertIn("Welcome to Skink", self.text())
        self.assertIn("Nemotron", self.text())
        self.assertNotIn("GGUF file", self.text())
        self.assertNotIn("couldn't start", self.text())
        self.assertFalse(
            self.js("return document.getElementById('local-options').checkVisibility()")
        )

    def test_first_run(self):
        self.welcome()
        self.assertIn("Continue with ChatGPT", self.text())
        self.assertNotIn("Codex", self.text())
        self.click_ui("Continue with ChatGPT")
        self.accept_dialog(cancel=True)
        self.welcome()
        self.assertFalse(self.js('return Services.prefs.prefHasUserValue("skink.agent.model")'))
        (e2e.args.output / "setup.png").write_bytes(self.m.screenshot(format="binary", full=False))

    def connect_chatgpt(self, mode='ok'):
        self.welcome()
        self.assertIn("Continue with ChatGPT", self.text())
        self.install_chatgpt()
        self.fixture(f"fixture.mode = '{mode}'")
        self.click_ui("Continue with ChatGPT")
        self.accept_dialog()
        self.wait_for_chat_document("ChatGPT")
        self.wait_for_chat()
        self.assertEqual(self.fixture("return fixture.invalid"), 400)

    def test_chatgpt(self):
        self.connect_chatgpt("array")
        self.assertEqual(self.js("return document.getElementById('model-file').textContent"),
                         "Default · ChatGPT · test@example.org · Manage providers…")
        self.wait(lambda: "GPT Test" in self.text(), "ChatGPT display name")
        self.assertNotIn("gateway-", self.text())
        self.assertTrue(self.ui("""
            const button = document.querySelector('button[aria-label="Current model, GPT Test"]');
            return button && button.querySelector("[title]")?.title === "GPT Test";
        """))
        self.assertEqual(self.ui('return window.wrappedJSObject.electron.gatewayModelName("gpt-6.3-astra")'),
                         "GPT 6.3 Astra")
        self.js('document.getElementById("chat").focus()')
        self.ui("""document.querySelector('button[aria-label="Current model, GPT Test"]').focus()""")
        key = e2e.Keys.RETURN
        self.m.actions.sequence("key", "keyboard").key_down(key).key_up(key).perform()
        self.wait(lambda: self.ui("""return document.querySelector('[role=menu]')?.innerText.includes('GPT Test')"""),
                  "current model menu")
        self.assertNotIn("gateway-", self.text())
        (e2e.args.output / "chatgpt-model.png").write_bytes(self.m.screenshot(format="binary", full=False))
        key = e2e.Keys.ESCAPE
        self.m.actions.sequence("key", "keyboard").key_down(key).key_up(key).perform()
        self.wait(lambda: self.ui("return !document.querySelector('[role=menu]')"), "model menu dismissed")
        self.js("""
            const ui = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const win = document.defaultView;
            win.fetch(ui.chatGPT.gateway.api + "/chat/completions", {method:"POST"})
                .then(response => win.probeStatus = response.status);
        """)
        self.wait(lambda: self.js("return window.probeStatus === 403"), "unauthorized request refused")
        self.assertEqual(self.fixture("return fixture.requests.length"), 0)
        self.send_question("Name a flower.")
        self.wait(lambda: "orchid" in self.text(), "ChatGPT reply", 20)
        self.assertFalse((self.root / "goose/service/native/codex").exists())

        self.assertEqual(self.fixture("return fixture.exchanges"), 2)
        saved = self.root / "profile/skink-chatgpt.json"
        self.assertEqual(saved.stat().st_mode & 0o777, 0o600)
        self.assertNotIn("refresh2", saved.read_text())
        self.assertTrue(self.js("""
            const ui = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            return !ui.localMemory && !!ui.chatGPT;
        """))
        self.restart()
        self.wait_for_chat()
        self.install_chatgpt()
        self.send_question("Repeat the flower.")
        self.wait(lambda: self.fixture("return fixture.requests.length") > 0, "restart", 20)
        self.assertEqual(self.fixture("return fixture.exchanges"), 0)
        self.wait(lambda: "orchid" in self.text(), "resumed chat", 20)
        self.js("document.getElementById('model-file').click()")
        self.wait(lambda: self.js("return document.getElementById('local-options')?.style.display === 'none'"), "setup")
        self.wait_for_chat_document()
        self.welcome()
        self.click_ui("Sign out of ChatGPT")
        self.wait(lambda: self.fixture("return fixture.revoked"), "refresh token revoked")
        self.wait(lambda: "Sign out of ChatGPT" not in self.text(), "sign-out")
        self.assertEqual(self.fixture("return fixture.models"), 0)
        self.assertEqual(self.ui("""
            return document.querySelector('select[aria-label="ChatGPT account"]').selectedOptions[0].text;
        """), "test@example.org")

    def test_chatgpt_refusal(self):
        self.welcome()
        self.install_chatgpt()
        self.fixture("fixture.mode = 'hold'")
        self.click_ui("Continue with ChatGPT")
        self.accept_dialog()
        self.wait(lambda: self.fixture("return fixture.invalid === 400"), "wrong state ignored")
        self.click_ui("Cancel")
        self.wait(lambda: "Continue with ChatGPT" in self.text(), "cancel")
        for mode, reason in [("deny", "Browser sign-in did not finish"),
                             ("identity", "plan access was not granted"),
                             ("bad", "did not match this sign-in attempt"),
                             ("signature", "Invalid identity signature"),
                             ("extra", "issued for a different app")]:
            self.fixture(f"fixture.mode = '{mode}'")
            self.click_ui("Continue with ChatGPT")
            self.accept_dialog()
            self.wait(lambda: reason in self.text(), mode)
            self.assertEqual(self.fixture("return fixture.models"), 0)
            self.assertNotIn("Sign out of ChatGPT", self.text())
            self.assertFalse(self.js('return Services.prefs.prefHasUserValue("skink.agent.model")'))
        self.assertEqual(self.fixture("return fixture.exchanges"), 4)
        self.welcome()

    def test_chatgpt_switch_model(self):
        self.connect_chatgpt()
        self.send_question("Name a flower.")
        self.wait(lambda: "An orchid." in self.text(), "first turn", 20)
        self.type_question("Which flower?")
        self.js('document.getElementById("chat").focus()')
        self.ui("""document.querySelector('button[aria-label="Current model, ChatGPT · GPT Test"]').focus()""")
        key = e2e.Keys.RETURN
        self.m.actions.sequence("key", "keyboard").key_down(key).key_up(key).perform()
        self.wait(lambda: "GPT Second" in self.text(), "available models")
        self.assertNotIn("Unavailable", self.text())
        self.click_ui("GPT Second")
        self.wait(lambda: "ChatGPT · GPT Second" in self.text(), "new model")
        self.assertEqual(self.ui("return document.querySelector('[data-testid=chat-input]').value"), "Which flower?")
        self.assertEqual(self.fixture("return fixture.requests.length"), 1)
        self.click_ui("Send")
        self.wait(lambda: self.text().count("An orchid.") == 2, "continued conversation", 20)
        self.assertEqual(self.fixture("return fixture.requests.map(r => r.model)"), ["fixture", "second"])
        self.assertIn("An orchid.", self.fixture("return JSON.stringify(fixture.requests[1].input)"))
        self.restart()
        self.wait_for_chat()
        self.install_chatgpt()
        self.open_history(1)
        self.wait(lambda: "ChatGPT · GPT Second" in self.text(), "restored selection")
        self.send_question("Once more.")
        self.wait(lambda: self.fixture("return fixture.requests.length") > 0, "turn after restart", 20)
        self.assertEqual(self.fixture("return fixture.requests[0].model"), "second")
        self.wait(lambda: self.text().count("An orchid.") == 3, "reply after restart")
        self.click_ui("New Chat")
        self.wait(lambda: "Once more." not in self.text(), "new conversation")
        self.send_question("Unrelated message")
        self.wait(lambda: self.fixture("return fixture.requests.length") == 2, "new request", 20)
        self.assertEqual(self.fixture("return fixture.requests[1].model"), "fixture")
        self.assertNotIn("Which flower?", self.fixture("return JSON.stringify(fixture.requests[1].input)"))

    def test_chatgpt_stop(self):
        self.connect_chatgpt()
        self.fixture("fixture.mode = 'stream'")
        self.send_question("Wait for Stop.")
        self.wait(lambda: self.fixture("return fixture.requests.length === 1"), "active request")
        self.wait(lambda: self.ui("""
            return document.querySelector('button[aria-label="Current model, ChatGPT · GPT Test"]')?.disabled;
        """), "model switch locked during reply")
        self.click_ui("Stop")
        self.wait(lambda: self.fixture("return fixture.stopped"), "upstream cancellation")
        self.fixture("fixture.mode = 'ok'")
        self.send_question("Name a flower.")
        self.wait(lambda: "orchid" in self.text(), "chat after stop", 20)

    def test_chatgpt_tools(self):
        self.connect_chatgpt()
        (self.pages / "flower.html").write_text("<title>Garden</title><h1>Flower</h1>")
        self.fixture(f"fixture.openPage = '{self.url}/flower.html'")
        self.send_question("Open the garden.")
        self.wait(lambda: self.fixture("return fixture.requests.length >= 2"), "tool reply", 20)
        self.assertTrue(self.fixture("""
            const items = fixture.requests[1].input;
            return items.some(i => i.type === 'function_call' && i.call_id === 'open') &&
                items.some(i => i.type === 'function_call_output' && i.call_id === 'open' && i.output.includes('flower.html'));
        """))
        self.wait(lambda: "orchid" in self.text(), "answer after opening a page", 20)

    def test_chatgpt_failed_turn(self):
        self.connect_chatgpt()
        self.fixture("fixture.mode = 'drop'")
        self.send_question("Name a flower.")
        note = "Something went wrong, so this didn't finish. Try again."
        shot = lambda name: (e2e.args.output / name).write_bytes(self.m.screenshot(format="binary", full=False))
        # Each hosted account has its own store.
        stores = lambda: list((self.root / "goose").rglob("chats.json"))
        try:
            with self.subTest("live"):
                self.wait(lambda: note in self.text(), "a visible failure", 30)
                self.assertEqual(self.text().count("Name a flower."), 1)
        finally:
            shot("failed.png")
        with self.subTest("saved"):
            self.wait(stores, "the failed turn is saved", 10)
            [store] = stores()
            turns = [t for c in json.loads(store.read_text()).values() for t in c["turns"]]
            self.assertEqual([(t["user"], t["assistant"]) for t in turns], [("Name a flower.", note)])
        with self.subTest("reloaded"):
            self.js("document.getElementById('chat').reload()")
            self.wait_for_chat_document("ChatGPT")
            self.wait_for_chat()
            self.open_history(1)
            try:
                self.wait(lambda: "Name a flower." in self.text(), "the question after a reload", 20)
                self.wait(lambda: note in self.text(), "the note after a reload", 20)
            finally:
                shot("reloaded.png")

    def test_chatgpt_question_once(self):
        # The agent sends each question back; the chat has already drawn it.
        self.connect_chatgpt()
        questions = ["Name a flower.", "Name one more."]
        once = lambda: [self.text().count(question) for question in questions]
        for i, question in enumerate(questions):
            self.send_question(question)
            self.wait(lambda: self.text().count("An orchid.") == i + 1, f"reply {i + 1}", 20)
        self.assertEqual(once(), [1, 1])
        self.js("document.getElementById('chat').reload()")
        self.wait_for_chat_document("ChatGPT")
        self.wait_for_chat()
        self.open_history(1)
        self.wait(lambda: self.text().count("An orchid.") == 2, "the replies after a reload", 20)
        self.assertEqual(once(), [1, 1])

    def test_chatgpt_clear(self):
        # Sent without being drawn, so the agent's copy is the one to show.
        self.connect_chatgpt()
        self.send_question("Name a flower.")
        self.wait(lambda: "An orchid." in self.text(), "reply", 20)
        # Enter belongs to the command menu, which has no match for it.
        self.type_question("/clear")
        self.wait(lambda: self.ui("""
            const send = [...document.querySelectorAll('button[aria-label="Send"]')]
              .find(el => el.getClientRects().length && !el.disabled);
            send?.click();
            return !!send;
        """), "the Send button")
        self.wait(lambda: self.fixture("return fixture.requests.length") == 2, "the second request", 20)
        self.wait(lambda: "An orchid." in self.text(), "reply after clearing", 20)
        self.assertNotIn("Name a flower.", self.text())
        self.assertEqual(self.text().count("/clear"), 1)

    def test_recovery(self):
        self.welcome()
        self.model_place()
        (self.root / "missing.gguf").symlink_to(e2e.args.gguf)
        self.js("document.getElementById('chat').reload()")
        self.wait(
            lambda: self.js("""
            const global = document.getElementById("chat")?.browsingContext?.currentWindowGlobal;
            if (!global?.documentURI.spec.startsWith("resource://skink-ui/")) return false;
            const actor = global.getActor("SkinkUI");
            return !!actor.proc && !actor.setup;
        """),
            "recovered agent",
            60,
        )
        self.wait_for_chat()
        self.assertTrue(
            self.js("return document.getElementById('model-file').checkVisibility()")
        )

    def test_memory_refusal(self):
        self.wait(lambda: "needs more free memory" in self.text(), "memory refusal", 60)
        device = "this Mac" if e2e.MAC else "this device"
        self.assertIn(f"Skink’s AI needs more free memory on {device}. Close some apps and try again.", self.text())
        self.assertNotIn("choose an online AI in Settings", self.text())
        self.assertNotIn("Could not open the saved model", self.text())
        self.assertNotIn("GB is free", self.text())

    def unload_model(self):
        self.wait_for_chat()
        time.sleep(6)
        (self.root / "memory-state").write_text(f"{1 << 30} 0")

    def test_memory_reload_refusal(self):
        self.unload_model()
        self.send_question()
        self.wait(lambda: "needs more free memory" in self.text(), "reload refusal", 60)
        time.sleep(3)
        device = "this Mac" if e2e.MAC else "this device"
        self.assertIn(f"Skink’s AI needs more free memory on {device}.", self.text())
        # On top at its own middle, not only in the document: a toast can cover it.
        shown = lambda: self.ui("""
            return [...document.querySelectorAll('[data-testid="message-container"].user')].some(message => {
              const walker = document.createTreeWalker(message, NodeFilter.SHOW_TEXT);
              while (walker.nextNode()) {
                if (!walker.currentNode.data.includes(arguments[0])) continue;
                const range = document.createRange();
                range.selectNodeContents(walker.currentNode);
                const box = range.getBoundingClientRect();
                return message.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
              }
              return false;
            });
        """, e2e.QUESTION)
        shot = lambda name: (e2e.args.output / name).write_bytes(self.m.screenshot(format="binary", full=False))
        shot("reload-refusal.png")
        with self.subTest("beside the error"):
            self.assertTrue(shown(), "the refused question is visible beside the error")
        store = self.root / "goose/service/native/chats.json"
        with self.subTest("saved"):
            self.assertTrue(store.exists(), "the refused question is saved")
            turns = [t for c in json.loads(store.read_text()).values() for t in c["turns"]]
            self.assertEqual([t["user"] for t in turns], [e2e.QUESTION])
        with self.subTest("restarted"):
            self.restart()
            self.open_history(1)
            try:
                self.wait(shown, "the refused question after a restart", 20)
                self.wait(
                    lambda: ("This Mac" if e2e.MAC else "This device") + " ran short of memory. Close some apps and try again." in self.text(),
                    "the memory note after a restart",
                    20,
                )
            finally:
                shot("restarted.png")

    def test_memory_meeting_refusal(self):
        self.unload_model()
        self.js("""
            document.getElementById("meeting").click();
            document.getElementById("meetingTranscript").textContent = "We agreed to launch on Tuesday.";
            document.getElementById("meetingRetry").click();
        """)
        self.assertTrue(self.js("return document.getElementById('meetingPanel').checkVisibility()"))
        status = lambda: self.js("return document.getElementById('meetingStatus').textContent")
        self.wait(lambda: "Summarizing" not in status(), "summary refused", 60)
        (e2e.args.output / "meeting-refusal.png").write_bytes(self.m.screenshot(format="binary", full=False))
        self.assertIn("needs more free memory", status())
        self.assertNotIn("idle", status())
        self.assertNotIn("Otari", status())
        self.assertFalse(self.js("return document.getElementById('meetingRetry').hidden"))

    def test_memory_retain_retries(self):
        self.wait_for_chat()
        self.js("""
            Services.prefs.setIntPref("skink.memory.backgroundIdleSeconds", 0);
            Services.prefs.setIntPref("skink.memory.retrySeconds", 1);
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            window.sent = [];
            window.fits = false;
            actor.sendMemory = params => {
              window.sent.push(params.name + ":" + (params.arguments.content ?? params.arguments.query));
              return window.fits ? Promise.resolve({}) : Promise.reject(
                Object.assign(new Error("Memory unavailable"), {name:"SkinkNotEnoughMemory", required:2, available:1}));
            };
            actor.memoryRequest({action:"call", name:"retain", arguments:{content:"tea"}})
              .then(() => window.saved = true, () => window.dropped = true);
        """)
        self.wait_js("first attempt", "return window.sent.length >= 1")
        time.sleep(3)
        self.assertFalse(self.js("return !!(window.saved || window.dropped)"), "a refused save is kept")
        self.js("window.fits = true")
        self.wait_js("saved once memory allows", "return window.saved")
        self.assertEqual(self.js("return new Set(window.sent).size"), 1)
        # A forget goes ahead of a save that was refused, and doesn't lose it.
        self.js("""
            window.fits = false;
            window.sent = [];
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            actor.memoryRequest({action:"call", name:"retain", arguments:{content:"coffee"}})
              .then(() => window.coffeeSaved = true, () => {});
        """)
        self.wait_js("refused again", "return window.sent.length >= 1")
        self.js("""
            window.fits = true;
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            actor.memoryRequest({action:"call", name:"retain", forget:true, arguments:{content:"forget Julie"}, _meta:{"skink/provenance":{}}})
              .then(() => window.forgotten = true);
        """)
        self.wait_js("both saved", "return window.forgotten && window.coffeeSaved")
        self.assertEqual(self.js("return window.sent.filter(name => name === 'retain:forget Julie').length"), 1)
        # Turning memory off drops a refused save.
        self.js("""
            window.sent = [];
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            actor.sendMemory = async params => {
              window.sent.push(params.name ?? params.action);
              if (params.name === "retain")
                throw Object.assign(new Error("Memory unavailable"), {name:"SkinkNotEnoughMemory", required:2, available:1});
              return {};
            };
            actor.memoryRequest({action:"call", name:"retain", arguments:{content:"soup"}})
              .catch(() => window.soupDropped = true);
        """)
        self.wait_js("refused before memory is off", "return window.sent.length >= 1")
        self.js("""
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            actor.memoryRequest({action:"disable"});
        """)
        self.wait_js("save dropped with memory off", "return window.soupDropped")
        time.sleep(3)
        self.assertEqual(self.js("return window.sent.at(-1)"), "disable")

    def test_memory_switch_refusal(self):
        self.connect_chatgpt()
        self.send_question("Name a flower.")
        self.wait(lambda: "An orchid." in self.text(), "ChatGPT reply", 20)
        self.open_picker("ChatGPT · GPT Test")
        self.click_ui("Local · This Mac" if e2e.MAC else "Local · This device")
        self.click_ui("Nemotron 3.5")
        self.wait(lambda: "Local · Nemotron 3.5" in self.text(), "local selection")
        self.send_question("Reply with only the name of that flower.")
        self.wait(lambda: "needs more free memory" in self.text(), "switch refusal", 60)
        self.wait(lambda: self.ui("""
            return document.querySelector('button[aria-label="Current model, ChatGPT · GPT Test"]')?.disabled === false;
        """), "the picker goes back to the model that works", 20)
        (e2e.args.output / "switch-refusal.png").write_bytes(self.m.screenshot(format="binary", full=False))
        self.assertIn("Reply with only the name of that flower.", self.text())

    def test_memory_retain_waits(self):
        self.wait_for_chat()
        self.js("""
            Services.prefs.setIntPref("skink.memory.backgroundIdleSeconds", 100000);
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            actor.sendMemory = params => { window.sentRetain = params.name; return Promise.resolve({}); };
            actor.memoryRequest({action:"call", name:"retain", arguments:{content:"x"}}).then(() => window.retainDone = true);
        """)
        time.sleep(5)
        self.assertFalse(self.js("return !!window.sentRetain"))
        self.js('Services.prefs.setIntPref("skink.memory.backgroundIdleSeconds", 0)')
        self.wait_js("retain sent once the user is idle", "return window.sentRetain === 'retain' && window.retainDone")
        self.js("""
            Services.prefs.setIntPref("skink.memory.backgroundIdleSeconds", 100000);
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            window.sent = [];
            actor.sendMemory = params => { window.sent.push(params); return Promise.resolve({}); };
            actor.memoryRequest({action:"call", name:"retain", arguments:{content:"y"}});
        """)
        time.sleep(3)
        self.assertEqual(self.js("return window.sent"), [])
        self.js("""
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            actor.memoryRequest({action:"call", name:"retain", forget:true, arguments:{content:"forget y"}, _meta:{"skink/provenance":{}}});
        """)
        self.wait_js("held retain sent before the forget", "return window.sent.length === 2")
        self.assertEqual(self.js("return window.sent.map(call => call.arguments.content)"), ["y", "forget y"])
        self.assertFalse(self.js("return window.sent.some(call => 'forget' in call)"))
        # During a reply it waits, then takes its date: the agent dates the reply's message at the end.
        self.js("""
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            window.sent = [];
            window.realPrompt = actor.prompt;
            actor.prompt = {finished: new Promise(resolve => window.endTurn = resolve)};
            actor.memoryRequest({action:"call", name:"retain", forget:true, arguments:{content:"forget z"}, _meta:{"skink/provenance":{}}});
        """)
        time.sleep(2)
        self.assertEqual(self.js("return window.sent"), [])
        ended = self.js("""
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            actor.prompt = window.realPrompt;
            window.endTurn();
            return Date.now();
        """)
        self.wait_js("forget sent after the reply", "return window.sent.length === 1")
        self.assertGreaterEqual(
            self.js("return Date.parse(window.sent[0]._meta['skink/provenance'].at)"), ended)

    def model_file(self):
        return (
            self.root
            / "goose/service/models/NVIDIA-Nemotron-3.5-Bolt-E4B-UD-Q4_K_XL.gguf"
        )

    def test_installed_model(self):
        self.welcome()
        self.assertFalse(self.js('return Services.prefs.prefHasUserValue("skink.agent.model")'))
        self.assertNotIn("Could not open the saved model", self.text())
        self.click_ui("Use Nemotron")
        self.local_answer()

    def test_choose_local(self):
        self.welcome()
        self.wait(
            lambda: "Could not open the saved model" in self.text(), "saved model error"
        )
        self.assertIn("Could not open the saved model. Try Skink’s AI or use Otari.", self.text())
        self.assertTrue(self.js("""
            return !document.getElementById('voice').checkVisibility() &&
              document.getElementById('meeting').hidden &&
              typeof skinkPaneHost.dictate === 'undefined';
        """), "Bundled helpers must not turn on legacy voice or Meeting")
        self.click_ui("Use Nemotron")
        self.local_answer()

    def test_bad_cache(self):
        self.welcome()
        self.click_ui("Use Nemotron")
        self.wait(lambda: "damaged" in self.text(), "corrupt model rejected", 60)
        self.assertIn("Download Nemotron", self.text())
        self.assertFalse(
            self.js("return Services.prefs.getStringPref('skink.agent.model', '')")
        )

    def test_download(self):
        # Opt in explicitly. This fetches 5.1 GB from Hugging Face.
        self.welcome()
        label = "Download Nemotron · 5.1 GB"
        self.click_ui(label)
        self.wait(lambda: "Downloading" in self.text(), "download started", 45)
        self.click_ui("Cancel")
        self.wait(lambda: label in self.text(), "cancelled")
        self.assertFalse(any(self.model_file().parent.iterdir()))
        self.model_place()
        self.click_ui(label)
        self.local_answer(timeout=1800)
        self.assertEqual(self.model_file().stat().st_size, MODEL_BYTES)

    def local_answer(self, timeout=90):
        def ready():
            if self.js(
                "return document.getElementById('model-file')?.textContent.includes('Nemotron')"
            ):
                return True
            if self.js(
                "return document.getElementById('chat')?.browsingContext?.currentWindowGlobal?.documentURI.spec.startsWith('resource://skink-ui/')"
            ):
                error = self.ui(
                    "return document.querySelector('[role=alert]')?.innerText"
                )
                self.assertFalse(error, error)
            return False

        self.wait(ready, "chosen model", timeout)
        selected = self.js('return Services.prefs.getStringPref("skink.agent.model")')
        self.assertEqual(Path(selected), self.model_file())
        self.wait_for_chat_document("Nemotron")
        self.wait_for_chat()
        self.send_question("Repeat just the word marigold.")
        self.wait(lambda: self.ui("""
            return [...document.querySelectorAll(".assistant .agent-message-bubble")]
              .some(message => message.innerText.toLowerCase().includes("marigold"));
        """), "Nemotron assistant reply", 45)
        self.assertFalse((self.root / "goose/service/native/codex").exists())

    def install_chatgpt(self):
        self.js("""
            const protocol = Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler);
            protocol.setSubstitution("skink-test", Services.io.newURI(arguments[0]));
            ChromeUtils.importESModule("resource://skink-test/ChatGPTFixture.sys.mjs");
        """, Path(__file__).resolve().parent.as_uri() + "/")

    def fixture(self, script):
        return self.js('const {fixture} = ChromeUtils.importESModule("resource://skink-test/ChatGPTFixture.sys.mjs"); ' + script)

    def test_chatgpt_memory(self):
        self.connect_chatgpt()
        self.js("""
            Services.prefs.setStringPref("skink.ui.skinkMemory", JSON.stringify({backend:"milamem", mode:"turn"}));
        """)
        self.ui("""
            const m = window.wrappedJSObject.electron.memory;
            Promise.all([m.getSettings(), m.listMaps(), m.recallForTurn("codex-1","wood")])
                .then(([settings,maps,hits]) => document.body.dataset.memory =
                    JSON.stringify([settings.backend,maps,hits]));
        """)
        self.wait(lambda: self.ui("return !!document.body.dataset.memory"), "hosted memory status")
        self.assertEqual(self.ui("return document.body.dataset.memory"), '["off",null,[]]')
        self.assertTrue(self.js("""
            const ui = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            return !ui.memory && !ui.localMemory;
        """))
        self.assertTrue(self.m.execute_async_script("""
            const done = arguments[0];
            const ui = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const original = ui.sendAsyncMessage;
            ui.sendAsyncMessage = function(name, event) {
                if (event.type === "message") {
                    const reply = JSON.parse(event.text);
                    if (reply.id === "memory-probe" && !reply.method) {
                        delete ui.sendAsyncMessage;
                        return done(!!reply.error);
                    }
                }
                return original.call(this, name, event);
            };
            ui.handleRequest({name:"Request", data:{action:"send", args:[ui.channel, JSON.stringify({
                jsonrpc:"2.0", id:"memory-probe", method:"_goose/unstable/providers/complete",
                params:{messages:[{role:"user", text:"private sampling probe"}]}
            })]}});
        """))
        self.js("""
            const ui = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const allows = ui.allows;
            ui.allows = function(method, params) {
                if (method === "session/prompt") {
                    params.prompt.unshift({type:"resource", annotations:{audience:["assistant"]},
                        resource:{uri:"skink-memory://recall/0", mimeType:"text/plain", text:"cedar"}});
                    document.documentElement.dataset.recalled = "yes";
                }
                return allows.call(this, method, params);
            };
        """)
        self.send_question("What wood do I prefer for bookshelves?")
        self.wait(lambda: "orchid" in self.text(), "hosted response", 20)
        root = self.root / "goose/service/native"
        log = self.fixture("return JSON.stringify(fixture.requests)")
        self.assertEqual(self.js("return document.documentElement.dataset.recalled"), "yes")
        self.assertNotIn("private sampling probe", log)
        self.assertIn("What wood do I prefer", log)
        self.assertNotIn("cedar", log.lower())
        self.assertIn("pages__web_search", log)
        self.assertFalse((root / "chats.json").exists())

    def test_missing(self):
        self.wait(
            lambda: (
                "Could not start skink-agent"
                in self.js("return document.getElementById('notice').innerText")
            ),
            "visible startup error",
            20,
        )

    def launch(self):
        if self._testMethodName in ("test_memory_refusal", "test_memory_reload_refusal",
                                    "test_memory_meeting_refusal", "test_memory_switch_refusal"):
            state = self.root / "memory-state"
            self.extra_env = {"SKINK_TEST_MEMORY_STATE": str(state)}
            if self._testMethodName in ("test_memory_refusal", "test_memory_switch_refusal"):
                state.write_text(f"{1 << 30} 0")
            else:
                state.write_text(f"{1 << 40} 0")
                self.extra_env["SKINK_TEST_IDLE_SECONDS"] = "3"
        if self._testMethodName in ("test_named_after_writing", "test_named_second_site"):
            folder = self.root / "goose/service/native"
            folder.mkdir(parents=True, exist_ok=True)
            turns = [
                ("hello", "Hello! How can I help?"),
                ("Write a story about a lighthouse.", "The lighthouse keeper saw a strange light off the coast."),
                ("Add a secret.", "Behind the lamp was a hidden drawer marked amber-731."),
                ("Can you check the historical details?",
                 "I can search the web for lighthouse history. I can’t browse directly. What topic should I search for?"),
            ]
            stamp = "2026-01-01T00:00:00Z"
            chat = dict(title="Native chat 1", cwd=str(folder.parent / "workspace"),
                        createdAt=stamp, updatedAt=stamp,
                        turns=[dict(user=q, assistant=a) for q, a in turns])
            (folder / "chats.json").write_text(json.dumps({"native-1": chat}))
        if self._testMethodName == "test_memory_install":
            self.archive = Path(os.environ["SKINK_MEMORY_ARCHIVE"]).resolve(strict=True)
            digest = hashlib.sha256()
            with self.archive.open("rb") as stream:
                for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                    digest.update(chunk)
            app = self.root / e2e.APP
            e2e.copy_app(e2e.args.app.resolve(), app)
            manifest = e2e.resources(app) / "skink-memory.json"
            if manifest.exists():
                self.assertEqual(json.loads(manifest.read_text())["sha256"], digest.hexdigest())
            else:
                # Local development packages have no release manifest.
                manifest.write_text(json.dumps({"build": "1", "sha256": digest.hexdigest()}))
        if self._testMethodName == "test_memory_meeting_refusal":
            # The meeting panel is only installed beside the voice files. Nothing here runs them.
            app = self.root / e2e.APP
            subprocess.run(["ditto", e2e.args.app.resolve(), app] if e2e.MAC else ["cp", "-a", e2e.args.app.resolve(), app], check=True)
            voice = e2e.resources(app) / "bin/parakeet"
            voice.mkdir(parents=True, exist_ok=True)
            (voice / "recognize").touch()
        if self._testMethodName == "test_meeting":
            # Replace the Mac audio binary before launch. No hardware or live call.
            app = self.root / e2e.APP
            e2e.copy_app(e2e.args.app.resolve(), app)
            helper = e2e.resources(app) / "bin/parakeet/meeting-audio"
            helper.unlink(missing_ok=True)
            for name, words in [("meeting", "We agreed to launch on Tuesday. The launch date is Tuesday."),
                                ("mac", "Alice will review the budget and send the budget to the team.")]:
                subprocess.run(["say", "-o", str(self.root / (name + ".wav")), "--data-format=LEI16@16000", words], check=True)
            helper.write_text(f"#!{sys.executable}\n" + """
import array, os, pathlib, sys, time, wave
root = pathlib.Path(__file__).resolve().parents[5]
(root / "opened").write_text(str(os.getpid()))
if (root / "stall").exists():
    sys.stdin.read()
    sys.exit()
sys.stdout.buffer.write(b"ready")
sys.stdout.flush()
while not (root / "play").exists():
    time.sleep(0.05)
with wave.open(str(root / "mac.wav")) as wav:
    pcm = array.array("h", wav.readframes(wav.getnframes()))
sys.stdout.buffer.write(array.array("f", [x / 32768 for x in pcm] + [0] * 2048))
sys.stdout.flush()
sys.stdin.read()
""")
            helper.chmod(0o700)
        if self._testMethodName == "test_missing":
            app = self.root / e2e.APP
            e2e.copy_app(e2e.args.app.resolve(), app)
            (e2e.resources(app) / "bin/skink-agent").unlink()
        if self._testMethodName in ("test_chatgpt_switch_local", "test_memory_switch_refusal", "test_installed_model", "test_choose_local", "test_external_links", "test_provider_switch"):
            source = Path(e2e.args.gguf).expanduser().resolve()
            self.assertTrue(source.is_file(), f"Expected an installed Nemotron GGUF at {source}")
            size = source.stat().st_size
            self.assertEqual(size, MODEL_BYTES, f"{source} has {size} bytes. Expected {MODEL_BYTES} for {self.model_file().name}")
            self.model_place()
            self.model_file().parent.mkdir(parents=True, exist_ok=True)
            self.model_file().symlink_to(source)
        if self._testMethodName == "test_bad_cache":
            self.model_file().parent.mkdir(parents=True, exist_ok=True)
            with self.model_file().open("xb") as damaged:
                damaged.truncate(MODEL_BYTES)
        super().launch()

    def start_stream(self):
        self.wait(
            lambda: self.ui(
                "return !!document.querySelector('[data-testid=chat-input]')"
            ),
            "ready",
            45,
        )
        self.ui("""
            let chunks = 0;
            window.addEventListener("SkinkResponse", event => {
              const r = JSON.parse(event.detail);
              if(r.type !== "message") return;
              const msg = JSON.parse(r.text);
              if(msg.params?.update?.sessionUpdate === "agent_message_chunk")
                document.documentElement.setAttribute("data-chunks", ++chunks);
              if(msg.result?.stopReason) document.documentElement.setAttribute("data-ended",msg.result.stopReason);
            }, false, true);
        """)
        e2e.QUESTION = "Write a detailed 1000 word story about a lighthouse. Start now."
        self.send_question()
        self.wait(
            lambda: self.ui(
                "return Number(document.documentElement.getAttribute('data-chunks')) >= 5"
            ),
            "stream",
            30,
        )

    def test_reload(self):
        self.start_stream()
        pid, _ = self.binding(1)
        self.m.execute_async_script("""
            const done = arguments[arguments.length - 1];
            const chat = document.getElementById("chat");
            const actor = chat.browsingContext.currentWindowGlobal.getActor("SkinkUI");
            actor.prepareReload().then(() => done(true));
        """)
        self.js(
            "Services.tm.dispatchToMainThread(() => document.defaultView.location.reload())"
        )
        self.wait(
            lambda: self.js(
                """
            const global = document.getElementById("chat")?.browsingContext?.currentWindowGlobal;
            if (!global?.documentURI.spec.startsWith("resource://skink-ui/")) return false;
            const proc = global.getActor("SkinkUI").proc;
            return !!proc && proc.pid !== arguments[0];
        """,
                pid,
            ),
            "fresh agent",
            40,
        )
        e2e.QUESTION = "Repeat just the word marigold."
        self.send_question()
        self.wait(lambda: self.text().lower().count("marigold") >= 2, "new agent", 25)

    def test_stop(self):
        self.start_stream()
        self.click_ui("Stop")
        self.wait(
            lambda: self.ui(
                "return document.documentElement.getAttribute('data-ended') === 'cancelled'"
            ),
            "cancelled",
        )
        # The chat ignores Enter until it has finished stopping.
        self.wait(lambda: self.ui("""
            return ![...document.querySelectorAll("button")]
              .some(b => b.innerText.trim() === "Stop" || b.ariaLabel === "Stop");
        """), "stopped", 15)
        e2e.QUESTION = "Repeat just the word marigold."
        self.send_question()
        self.wait(lambda: self.ui("""
            return [...document.querySelectorAll(".assistant .agent-message-bubble")]
              .some(message => message.innerText.toLowerCase().includes("marigold"));
        """), "follow-up", 25)
        store = self.root / "goose/service/native/chats.json"
        self.wait(store.exists, "stored")
        turns = [t for c in json.loads(store.read_text()).values() for t in c["turns"]]
        self.assertIn("lighthouse", turns[0]["user"])
        self.assertEqual(turns[0]["assistant"], "[Cancelled before finishing.]")
        self.assertNotIn("[Cancelled before finishing.]", self.text())
        self.restart()
        self.open_history(1)
        self.wait(lambda: "Write a detailed 1000 word story about a lighthouse." in self.text(), "the cancelled question", 20)
        # The note is its own paragraph, below the partial answer.
        self.wait(lambda: self.ui("""
            return [...document.querySelectorAll(".assistant .agent-message-bubble p")]
              .some(p => p.innerText.trim() === "[Cancelled before finishing.]" &&
                p.previousElementSibling?.innerText.trim());
        """), "the cancelled note after a restart", 20)

    def test_allow(self):
        self.site_action(True)
        self.restart()
        self.open_history(1)
        self.wait(lambda: "George Eliot" in self.text(), "restored answer", 20)
        self.site_action(False)

    def test_deny(self):
        self.site_action(False)

    def site_action(self, allow):
        self.wait(
            lambda: self.ui(
                "return !!document.querySelector('[data-testid=chat-input]')"
            ),
            "ready",
            45,
        )
        self.ui("""
            const root = document.documentElement;
            window.addEventListener("SkinkResponse", event => {
              const r = JSON.parse(event.detail);
              if(r.pane === "pages.call" && r.args[2].endsWith("search_tales"))
                root.setAttribute("data-executed", "true");
              if(r.type !== "message") return;
              const msg = JSON.parse(r.text);
              if(msg.method === "session/request_permission") root.setAttribute("data-duplicate", "true");
              const update = msg.params?.update;
              if(update?.sessionUpdate === "tool_call" && update.title?.endsWith("search_tales"))
                root.setAttribute("data-permission", JSON.stringify(update));
              if(update?.sessionUpdate === "tool_call_update" && root.hasAttribute("data-permission") &&
                 update.toolCallId === JSON.parse(root.getAttribute("data-permission")).toolCallId) {
                root.setAttribute("data-status", update.status);
                root.setAttribute("data-match", String(update.content?.some(c => c.content?.text?.includes("Middlemarch"))));
              }
              if(msg.result?.stopReason) root.setAttribute("data-ended",msg.result.stopReason);
            }, false, true);
        """)
        e2e.QUESTION = "Open https://tale.fyi and read the page. Use the site's search_tales tool to search for Middlemarch. Tell me its author."
        self.send_question()
        self.wait(
            lambda: (
                self.js(
                    "return document.querySelector('#panes browser')?.currentURI?.prePath"
                )
                == "https://tale.fyi"
            ),
            "Tale",
            35,
        )
        self.click_ui("This session" if allow else "No")
        executed = "return document.documentElement.hasAttribute('data-executed')"
        self.wait(
            lambda: self.ui(
                "return document.documentElement.hasAttribute('data-ended')"
            ),
            "turn finished",
            70,
        )
        self.assertFalse(self.ui("return document.documentElement.hasAttribute('data-duplicate')"))
        self.assertEqual(self.ui(executed), allow)
        if allow:
            tool = json.loads(self.ui("return document.documentElement.getAttribute('data-permission')"))
            self.assertEqual(tool["title"], "pages__tale_fyi_page__search_tales")
            self.assertEqual(tool["rawInput"], {"query": "Middlemarch"})
            self.assertEqual(self.ui("return document.documentElement.getAttribute('data-status')"), "completed")
            self.assertEqual(
                self.ui("return document.documentElement.getAttribute('data-match')"),
                "true",
            )
            self.assertIn("George Eliot", self.text())


if __name__ == "__main__":
    e2e.args = SimpleNamespace(
        app=Path(sys.argv[1]), gguf=sys.argv[2], output=Path(sys.argv[3])
    )
    e2e.args.output.mkdir(exist_ok=True, parents=True)
    if not sys.argv[4:] or "Native.test_gateway" in sys.argv[4:]:
        for artifact in ("page-tools.json", "page-form.png"):
            (e2e.args.output / artifact).unlink(missing_ok=True)
    unittest.main(
        argv=[
            "native",
            *(
                sys.argv[4:]
                or [
                    "SlowNativeTurn",
                    *(["Native.test_meeting", "Native.test_voice_preview", "Native.test_named_engine", "Native.test_browser_approvals", "Native.test_voice_click_approval", "Native.test_voice_controls", "Native.test_zoom_after_empty_pane"] if (e2e.resources(e2e.args.app) / "bin/parakeet/recognize").exists() else []),
                    *(["Native.test_overlap", "Native.test_stop_queue", "Native.test_quiet_start"] if os.environ.get("SKINK_VOICE_WAV") else []),
                    "Native.test_named_after_writing",
                    "Native.test_named_destination_guard",
                    "Native.test_named_fresh",
                    "Native.test_named_ambiguous",
                    "Native.test_named_question",
                    "Native.test_named_second_site",
                    "Native.test_native",
                    "Native.test_history",
                    "Native.test_stop",
                    "Native.test_reload",
                    "Native.test_missing",
                    "Native.test_first_run",
                    "Native.test_gateway",
                    "Native.test_gateway_switch_model",
                    "Native.test_gateway_switch_refusal",
                    "Native.test_gateway_switch_replacement",
                    "Native.test_switch_local_memory",
                    "Native.test_gateway_switch_failure",
                    "Native.test_chatgpt_switch_local",
                    "Native.test_gateway_switch_chatgpt",
                    "Native.test_chatgpt_switch_provider",
                    "Native.test_chatgpt_switch_model",
                    "Native.test_gateway_history",
                    "Native.test_gateway_restore",
                    "Native.test_gateway_history_folder",
                    "Native.test_gateway_onboarding",
                    "Native.test_gateway_onboarding_recovery",
                    "Native.test_gateway_focus",
                    "Native.test_composer_focus",
                    "Native.test_gateway_spoken_reply",
                    "Native.test_gateway_reply_focus",
                    "Native.test_gateway_keyboard",
                    "Native.test_gateway_appearance",
                    "Native.test_gateway_composer",
                    "Native.test_provider_switch",
                    "Native.test_gateway_revoke",
                    "Native.test_gateway_sign_out_unreadable",
                    "Native.test_gateway_no_dead_otari_card",
                    "Native.test_gateway_start_needs_yes",
                    "Native.test_gateway_answer",
                    "Native.test_gateway_highlight",
                    "Native.test_gateway_missing_passage",
                    "Native.test_gateway_repeated_fallback",
                    "Native.test_gateway_actions",
                    "Native.test_gateway_deny",
                    "Native.test_gateway_stale",
                    "Native.test_gateway_stop",
                    "Native.test_gateway_takeover",
                    "Native.test_gateway_guide",
                    "Native.test_gateway_auto",
                    "Native.test_gateway_enter",
                    "Native.test_gateway_sensitive",
                    "Native.test_gateway_navigation",
                    "Native.test_gateway_changed",
                    "Native.test_gateway_space",
                    "Native.test_gateway_nested",
                    "Native.test_gateway_handback",
                    "Native.test_gateway_srcdoc",
                    "Native.test_gateway_frame",
                    "Native.test_gateway_external_link",
                    "Native.test_external_ready",
                    "Native.test_external_links",
                    "Native.test_page_apis",
                    "Native.test_gateway_page_permissions",
                    "Native.test_installed_model",
                    "Native.test_choose_local",
                    "Native.test_bad_cache",
                    "Native.test_recovery",
                    "Native.test_page_isolation",
                    "Native.test_bridge",
                    "Native.test_dialogs",
                    "Native.test_native_recall",
                    "Native.test_page_rules",
                    "Native.test_memory_restart",
                    "Native.test_memory_refusal",
                    "Native.test_chatgpt_failed_turn",
                    "Native.test_chatgpt_question_once",
                    "Native.test_chatgpt_clear",
                    "Native.test_memory_reload_refusal",
                    "Native.test_memory_meeting_refusal",
                    "Native.test_memory_retain_waits",
                    "Native.test_memory_retain_retries",
                    "Native.test_memory_switch_refusal",
                    "Native.test_memory_adoption",
                    "Native.test_chatgpt",
                    "Native.test_chatgpt_refusal",
                    "Native.test_chatgpt_tools",
                    "Native.test_chatgpt_stop",
                    "Native.test_chatgpt_memory",
                    "Native.test_memory_sidecar",
                    "Native.test_memory_bad_archive",
                    "Native.test_memory_cancel",
                    "Native.test_memory_consent",
                    "Native.test_browsing_memory",
                    "Native.test_otari_locked",
                    "Native.test_otari_search",
                    "Native.test_otari_oauth",
                    "Native.test_live_chat",
                    "Native.test_site_relay",
                    "Native.test_gateway_site_app",
                    "Native.test_voice_settings",
                    "Native.test_voice_bridge",
                    "Native.test_chat_microphone",
                    "Native.test_dictation",
                    "Native.test_live_voice",
                    "Native.test_voice_peer",
                    "Native.test_live_tools",
                    "Native.test_live_tool_limits",
                    "Native.test_live_tool_review",
                    "Native.test_live_tool_deadline",
                    "Native.test_live_tool_scope",
                    "Native.test_onboarding",
                ]
            ),
        ],
        verbosity=2,
    )
