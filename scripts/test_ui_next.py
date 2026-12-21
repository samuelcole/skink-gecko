"""Rendered check for the new UI's own bundle (skink.ui.next; see SKK-428).

Starts a fresh copy of the packaged app twice, headless, each with its own
profile, skink.goose.dataRoot and Marionette port (never the maintainer's own
app or profile; see AGENTS.md's "Rendered checks" section): once with
skink.ui.next on, to check that the skink:app window is the new shell, that
it reaches `data-ready="true"`, and that the in-process config round trip
(SkinkUIHost.sys.mjs -> computeSkinkConfig()) actually ran; once with the
pref off (the default), to check nothing changed — the window is still the
old skink.xhtml.

Run with the Firefox checkout's ./mach python, from a build slot, with
absolute paths:

  scripts/slot.sh run -- ./mach python "$PWD/scripts/test_ui_next.py" \\
      "<path>/Skink Gecko.app" [--output DIR] [unittest args...]
"""

import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

from marionette_driver.marionette import Marionette

MAC = sys.platform == "darwin"
APP_NAME = "Skink Gecko.app" if MAC else "skink"


def resources(app: Path) -> Path:
    return app / "Contents/Resources" if MAC else app


def executable(app: Path) -> Path:
    return app / "Contents/MacOS/skink" if MAC else app / "skink"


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
