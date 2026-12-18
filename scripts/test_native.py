import json
import os
import time
import subprocess
import sys
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace

import e2e


class Native(e2e.Skink):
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

    def test_native_recall(self):
        self.wait_for_chat()
        self.exercise_memory("second")
        self.send_question("Use your memory. What wood do I prefer for bookshelves? Reply with the wood only.")
        store = self.root / "goose/service/native/chats.json"
        self.wait(lambda: store.exists() and json.loads(store.read_text())["native-1"]["turns"],
                  "saved answer", 60)
        turn = json.loads(store.read_text())["native-1"]["turns"][0]
        self.assertNotIn("cedar", turn["user"].lower())
        self.assertIn("cedar", turn["assistant"].lower())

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

    def test_zoom_after_empty_pane(self):
        self.wait_for_chat()
        self.assertEqual(self.say("Zoom in."), "In chat")
        self.assertEqual(self.say("Zoom and"), "In chat")
        (self.pages / "zoom.html").write_text("<title>Zoom test</title><p>Test page</p>")
        self.assertEqual(self.say(f"Open {self.url}/zoom.html using webpane_open."), "In chat")
        self.title("Zoom test")
        self.assertEqual(self.say("Zoom in."), "In chat")
        self.assertAlmostEqual(self.js("return window.skinkPaneHost.selected().fullZoom"), 1.1, places=2)

    def test_voice_controls(self):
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
            self.js("document.defaultView.confirm = msg => msg.includes('The Time Machine')")
            self.assertEqual(self.say("Open the time machine."),"In chat")
            self.title("opened")
            zoom = lambda: self.js("return window.skinkPaneHost.selected().fullZoom")
            for i in range(4):
                self.assertEqual(self.say("Zoom in."),"In chat")
                self.assertAlmostEqual(zoom(),1.1+i/10,places=2)
            self.wait(lambda: "Shortcut · zoom in" in self.text(), "rendered shortcut receipt")
            self.ui("localStorage.setItem('skink.acting', JSON.stringify({ceiling:1}))")
            self.assertIn("guiding only",self.say("Zoom in."))
            self.assertAlmostEqual(zoom(),1.4,places=2)
            self.ui("localStorage.removeItem('skink.acting')")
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
            self.restart()
            self.wait_for_chat()
            self.open_history(1)
            self.wait(lambda:self.text().count("Shortcut · zoom in") == 2, "offline receipt", 30)
        finally:
            print(self.text()[-650:],flush=True)

    def test_native(self):
        self.assertFalse(
            (self.root / "Skink Gecko.app/Contents/Resources/bin/skink").exists()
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

    def restart(self):
        self.js(
            "Services.tm.dispatchToMainThread(() => Services.startup.quit(Ci.nsIAppStartup.eForceQuit))"
        )
        self.app.wait(timeout=20)
        self.launch()
        self.wait(self.window, "reopened")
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

    def test_gateway_permission(self):
        self.gateway(True)

    def gateway(self, public):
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
        self.wait_for_chat()
        self.assertTrue(self.server.discovered)
        selection = self.js(
            'return Services.prefs.getStringPref("skink.agent.gateway")'
        )
        self.assertEqual(
            json.loads(selection), {"api": self.url + "/v1", "model": "fixture"}
        )
        if public:
            url = "https://tale.fyi"
        else:
            url = self.url + "/lookup.html"
            (self.pages / "lookup.html").write_text(
                "<title>Library</title><p>Book list</p>"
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
        if public:
            self.wait(lambda: "Allow Once" in self.text(), "approval", 20)
            self.assertEqual(len(self.server.results), 2)
            (e2e.args.output / "gateway-permission.png").write_bytes(
                self.m.screenshot(format="binary", full=False)
            )
            self.click_ui("Allow Once")
        self.wait(lambda: "The answer is 42" in self.text(), "gateway answer", 30)
        self.assertIn("Middlemarch" if public else "Book list", self.server.results[-1])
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
                self.assertEqual(turns[-1]["assistant"].strip(" .\n").lower(), word)
        finally:
            print(
                self.js("return document.getElementById('notice').textContent"),
                self.text()[:500],
                flush=True,
            )

    def welcome(self):
        self.wait(lambda: "Use Codex" in self.text(), "provider choices", 20)
        self.assertIn("Welcome to Skink", self.text())
        self.assertIn("Nemotron", self.text())
        self.assertNotIn("GGUF file", self.text())
        self.assertNotIn("couldn't start", self.text())
        self.assertFalse(
            self.js("return document.getElementById('local-options').checkVisibility()")
        )

    def test_first_run(self):
        self.welcome()
        self.click_ui("Use Codex")
        self.accept_dialog(cancel=True)
        self.wait(
            lambda: self.ui("return !!document.querySelector('button:enabled')"),
            "choices restored",
        )
        self.welcome()
        self.assertFalse((self.root / "goose/service/native/codex").exists())

    def test_recovery(self):
        self.welcome()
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

    def model_file(self):
        return (
            self.root
            / "goose/service/models/NVIDIA-Nemotron-3.5-Bolt-E4B-UD-Q4_K_XL.gguf"
        )

    def test_choose_local(self):
        self.welcome()
        self.wait(
            lambda: "Could not open the saved model" in self.text(), "saved model error"
        )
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
        self.click_ui(label)
        self.local_answer(timeout=1800)
        self.assertEqual(self.model_file().stat().st_size, 5_060_482_240)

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
        self.wait_for_chat()
        e2e.QUESTION = "Repeat just the word marigold."
        self.send_question()
        self.wait(
            lambda: self.text().lower().count("marigold") >= 2, "local answer", 30
        )
        self.assertFalse((self.root / "goose/service/native/codex").exists())

    def choose_codex(self):
        self.welcome()
        self.click_ui("Use Codex")
        self.accept_dialog()
        self.wait(
            lambda: self.js(
                """
                const chat = document.getElementById("chat")?.browsingContext?.currentWindowGlobal;
                return document.getElementById('model-file')?.textContent.includes('Codex') &&
                    chat?.documentURI.spec.startsWith("resource://skink-ui/") && !!chat.getActor("SkinkUI").proc;
                """
            ),
            "provider reload",
            20,
        )
        self.wait_for_chat()

    def test_codex_memory(self):
        self.choose_codex()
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
        self.wait(lambda: "orchid" in self.text(), "offline Codex answer", 30)
        root = self.root / "goose/service/native"
        log = (root / "codex/workspace/inputs").read_text()
        self.assertEqual(self.js("return document.documentElement.dataset.recalled"), "yes")
        self.assertNotIn("private sampling probe", log)
        self.assertIn("What wood do I prefer", log)
        self.assertNotIn("cedar", log.lower())
        self.assertIn("pages__web_search", log)
        self.assertFalse((root / "chats.json").exists())

    def test_codex(self):
        # Opt-in only. Send synthetic page content through the installed CLI.
        self.choose_codex()
        self.assertFalse(
            self.js("return document.getElementById('include-text').checked")
        )
        (self.pages / "sample.html").write_text(
            "<title>Sample</title><p>The flower is freesia.</p>"
        )
        e2e.QUESTION = (
            f"Open {self.url}/sample.html with webpane_open. What is the flower?"
        )
        self.send_question()
        store = self.root / "goose/service/native/codex/chats.json"
        self.wait(
            lambda: store.exists() and "freesia" in store.read_text().lower(),
            "Codex page answer",
            90,
        )
        self.assertIn(
            "freesia",
            json.loads(store.read_text())["codex-1"]["turns"][0]["assistant"].lower(),
        )
        self.assertFalse((store.parent.parent / "chats.json").exists())
        self.js("document.getElementById('model-file').click()")
        self.wait(
            lambda: self.js(
                "return document.getElementById('local-options')?.style.display === 'none'"
            ),
            "switch provider",
            20,
        )
        self.welcome()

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
        if self._testMethodName == "test_codex_memory":
            # Keep the real CLI and home directory out of the child process.
            app = self.root / "Skink Gecko.app"
            subprocess.run(["ditto", e2e.args.app.resolve(), app], check=True)
            agent = app / "Contents/Resources/bin/skink-agent"
            real = agent.rename(agent.with_suffix(".real"))
            cli = self.root / "codex"
            cli.write_text(f"#!{sys.executable}\n" + Path(__file__).with_name("codex_fixture.py").read_text())
            cli.chmod(0o700)
            agent.write_text(
                f"#!{sys.executable}\nimport os, sys\n"
                f"os.execve({str(real)!r}, sys.argv, {{'HOME': {str(self.root)!r}, 'PATH': {str(self.root)!r}}})\n"
            )
            agent.chmod(0o700)
        if self._testMethodName == "test_missing":
            app = self.root / "Skink Gecko.app"
            subprocess.run(["ditto", e2e.args.app.resolve(), app], check=True)
            (app / "Contents/Resources/bin/skink-agent").unlink()
        if self._testMethodName == "test_choose_local":
            self.model_file().parent.mkdir(parents=True, exist_ok=True)
            self.model_file().symlink_to(e2e.args.gguf)
        if self._testMethodName == "test_bad_cache":
            self.model_file().parent.mkdir(parents=True, exist_ok=True)
            with self.model_file().open("xb") as damaged:
                damaged.truncate(5_060_482_240)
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
        e2e.QUESTION = "Repeat just the word marigold."
        self.send_question()
        self.wait(lambda: self.text().lower().count("marigold") >= 2, "follow-up", 25)
        store = self.root / "goose/service/native/chats.json"
        self.wait(store.exists, "stored")
        self.assertNotIn("lighthouse", store.read_text())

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
              if(msg.method === "session/request_permission")
                root.setAttribute("data-permission", JSON.stringify(msg.params.toolCall));
              const update = msg.params?.update;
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
        self.click_ui("This session")
        self.wait(lambda: "Allow Once" in self.text(), "approval", 40)
        tool = json.loads(
            self.ui("return document.documentElement.getAttribute('data-permission')")
        )
        self.assertEqual(tool["title"], "pages__tale_fyi_page__search_tales")
        self.assertEqual(tool["rawInput"], {"query": "Middlemarch"})
        executed = "return document.documentElement.hasAttribute('data-executed')"
        self.assertFalse(self.ui(executed))
        self.click_ui("Allow Once" if allow else "Deny")
        self.wait(
            lambda: self.ui(
                "return document.documentElement.hasAttribute('data-ended')"
            ),
            "turn finished",
            70,
        )
        self.assertEqual(self.ui(executed), allow)
        self.assertEqual(
            self.ui("return document.documentElement.getAttribute('data-status')"),
            "completed" if allow else "failed",
        )
        if allow:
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
    unittest.main(
        argv=[
            "native",
            *(
                sys.argv[4:]
                or [
                    *(["Native.test_voice_controls", "Native.test_zoom_after_empty_pane"] if (e2e.args.app / "Contents/Resources/bin/parakeet/recognize").exists() else []),
                    *(["Native.test_overlap", "Native.test_stop_queue", "Native.test_quiet_start"] if os.environ.get("SKINK_VOICE_WAV") else []),
                    "Native.test_native",
                    "Native.test_history",
                    "Native.test_stop",
                    "Native.test_reload",
                    "Native.test_missing",
                    "Native.test_first_run",
                    "Native.test_gateway",
                    "Native.test_choose_local",
                    "Native.test_bad_cache",
                    "Native.test_recovery",
                    "Native.test_page_isolation",
                    "Native.test_bridge",
                    "Native.test_dialogs",
                    "Native.test_native_recall",
                    "Native.test_codex_memory",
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
