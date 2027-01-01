"""Check Skink's updater (SkinkUpdate.sys.mjs) in a real app, Windows only.

Drives the updater inside a temporary copy of an app folder, headless, against
a release list on 127.0.0.1. Signatures are real: the app's own, and those of a
published installer. Run scripts/test-windows-update.ps1 first: it leaves the
stand-in installer that one check lets the updater start.

  python scripts/test_windows_update.py <app folder> <signed Skink installer> [--output DIR] [unittest args...]

The app's skink.exe must be signed by Skink. scripts/overlay-windows.py can put
this worktree's updater in a published app, whose programs stay signed.
"""

import hashlib
import json
import os
import shutil
import sys
import threading
import unittest
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import quote

import app_place
import test_ui_next as harness

MODULE = 'ChromeUtils.importESModule("resource:///actors/SkinkUpdate.sys.mjs")'
STAND_INS = Path(os.environ.get("PUBLIC", "/")) / "skink-update-test"


class WindowsUpdate(unittest.TestCase):
    app_src: Path
    signed: Path
    output: Path

    NO_DOWNLOADS = harness.UINext.NO_DOWNLOADS
    run_app = harness.UINext.run_app
    launch = harness.UINext.launch
    quit_app = harness.UINext.quit_app
    stop = harness.UINext.stop
    wait = harness.UINext.wait
    screenshot = harness.UINext.screenshot

    def setUp(self):
        self.site = Path(self.enterContext(app_place.folder())).resolve()
        self.releases = []
        site = self.site

        class Handler(SimpleHTTPRequestHandler):
            def __init__(self, *args):
                super().__init__(*args, directory=site)

            def log_message(self, *args):
                pass

        server = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Handler))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        self.base = f"http://127.0.0.1:{server.server_port}"

    def publish(self, build: int, installer: Path, digest=None) -> None:
        name = f"skink-162.0.1+{build}-setup.exe"
        shutil.copyfile(installer, self.site / name)
        digest = digest or hashlib.sha256(installer.read_bytes()).hexdigest()
        self.releases.append({"tag_name": f"build-{build}", "draft": False, "assets": [
            {"name": "Skink-Gecko.zip", "browser_download_url": f"{self.base}/missing"},
            {"name": name, "browser_download_url": f"{self.base}/{quote(name)}", "digest": f"sha256:{digest}"}]})
        (self.site / "releases").write_text(json.dumps(self.releases))

    def open_app(self, **env):
        m = self.run_app(True, extra_env=env, extra_prefs={"skink.update.feed": f"{self.base}/releases"})
        m.timeout.script = 120
        m.execute_script(f"""
            const {{ WindowsUpdater }} = {MODULE};
            window.testUpdater = new WindowsUpdater(Services.dirsvc.get("XREExeF", Ci.nsIFile).parent.path);
            // Apart from the app's own updater, which starts with the window.
            testUpdater.folder = PathUtils.join(PathUtils.profileDir, "test-updates");
        """)
        return m

    def run_async(self, m, code, *args):
        value = m.execute_async_script(f"""
            const done = arguments[arguments.length - 1], args = [...arguments].slice(0, -1);
            (async () => {{ {code} }})().then(value => done({{value}}), error => done({{error: String(error)}}));
        """, script_args=list(args))
        self.assertNotIn("error", value)
        return value.get("value")

    def check(self, m, inside=None):
        """Run one update check. `inside`: the build number to read from the installer, whatever it says."""
        return self.run_async(m, """
            if (args[0]) testUpdater.buildIn = () => args[0];
            let error = null;
            try { await testUpdater.check(); } catch (e) { error = e.message; }
            const files = await IOUtils.getChildren(testUpdater.folder, {ignoreAbsent: true});
            return {...testUpdater.status, error, files: files.map(f => PathUtils.filename(f))};
        """, inside)

    def refused(self, installer, why, inside=None, digest=None):
        self.publish(99, installer, digest)
        status = self.check(self.open_app(), inside)
        self.assertEqual((status["state"], status["files"]), ("idle", []), status)
        self.assertIn(why, status["error"])

    def test_knows_who_signed_the_running_app(self):
        m = self.open_app()
        publisher = self.run_async(m, "await testUpdater.identify(); return testUpdater.publisher")
        print("publisher", publisher, file=sys.stderr)
        self.assertRegex(publisher or "", r"^1\.3\.6\.1\.4\.1\.311\.97\.\d+\.\d+")
        self.assertFalse(publisher.startswith("1.3.6.1.4.1.311.97.1."))

    def test_an_unsigned_app_never_updates(self):
        self.publish(99, self.signed)
        m = self.open_app()
        unsigned = str(STAND_INS / "old")
        shutil.copytree(self.root / "skink", unsigned, ignore=lambda folder, names: [n for n in names if n != "skink-memory.json"])
        self.addCleanup(shutil.rmtree, unsigned)
        shutil.copyfile(STAND_INS / "old.exe", Path(unsigned) / "skink.exe")
        m.execute_script("testUpdater.app = arguments[0]", script_args=[unsigned])
        self.assertEqual(self.check(m, 99), {"state": "idle", "error": None, "files": []})

    def test_downloads_a_newer_signed_build(self):
        self.publish(99, self.signed)
        m = self.open_app()
        self.assertEqual(self.check(m, 99), {"state": "ready", "build": 99, "error": None, "files": ["build-99"]})
        staged = self.root / "profile/test-updates/build-99"
        self.assertEqual([f.name for f in staged.iterdir()], ["skink-setup.exe"])
        self.assertEqual((staged / "skink-setup.exe").read_bytes(), self.signed.read_bytes())

    def test_refuses_a_build_number_other_than_the_one_offered(self):
        # This one is signed by Skink, so only its build number can be wrong.
        self.refused(self.signed, "it is build 98, offered as 99", inside=98)

    def test_refuses_an_older_build(self):
        self.publish(99, self.signed)
        m = self.open_app()
        m.execute_script("testUpdater.build = 100")
        self.assertEqual(self.check(m, 99), {"state": "idle", "error": None, "files": []})
        error = self.run_async(m, """
            await IOUtils.copy(args[0], PathUtils.join(testUpdater.folder, "old.exe"));
            try { await testUpdater.verify(PathUtils.join(testUpdater.folder, "old.exe"), 99); } catch (e) { return e.message; }
        """, str(self.signed))
        self.assertIn("it is build 99, offered as 99 to build 100", error)

    def test_refuses_a_file_changed_after_signing(self):
        changed = bytearray(self.signed.read_bytes())
        changed[len(changed) // 2] ^= 1
        file = self.site / "changed.exe"
        file.write_bytes(changed)
        self.refused(file, "its signature isn't Skink's or it was changed", inside=99)

    def test_refuses_an_unsigned_installer(self):
        self.refused(STAND_INS / "stub.exe", "its signature isn't Skink's or it was changed", inside=99)

    def test_refuses_somebody_elses_signature(self):
        # Signed by Microsoft, and Windows trusts it.
        self.refused(Path(shutil.which("pwsh")), "its signature isn't Skink's or it was changed", inside=99)

    def test_refuses_skinks_number_under_another_root(self):
        self.publish(99, self.signed)
        m = self.open_app()
        self.run_async(m, "await testUpdater.identify(); testUpdater.root = 'another'")
        status = self.check(m, 99)
        self.assertEqual(status["state"], "idle")
        self.assertIn("its signature isn't Skink's", status["error"])

    def test_a_window_that_stays_open_keeps_the_update_waiting(self):
        m = self.open_app(SKINK_TEST_FOLDER=str(self.site), PUBLIC=os.environ["PUBLIC"])
        self.stand_in(m, STAND_INS / "setup/setup.exe")
        m.execute_script("""
            window.ownWindow = window.browserDOMWindow;
            window.asked = 0;
            window.browserDOMWindow = {
              QueryInterface: ChromeUtils.generateQI(["nsIBrowserDOMWindow"]),
              canClose() { window.asked++; return false; },
            };
            testUpdater.restart();
        """)
        state = lambda: m.execute_script("return [asked, testUpdater.status.state, !!testUpdater.status.failed]")
        self.wait(lambda: state()[0] == 1, "the window to be asked to close", 60)
        self.assertEqual(state(), [1, "starting", False], "the installer is still waiting")
        self.wait(lambda: state()[1] == "ready", "the installer to give up", 150)
        self.assertEqual(state(), [1, "ready", True])
        self.assertTrue((self.root / "skink/omni.ja").exists())
        self.assertFalse((self.site / "opened.txt").exists(), "Skink is open already")
        m.execute_script("window.browserDOMWindow = ownWindow")

    def test_an_unfinished_update_keeps_its_installer(self):
        """The next sign-in runs it again. Once the update is finished, it goes."""
        m = self.open_app()
        old = self.root / "skink.before-update"
        old.mkdir()
        (old / "skink.exe").write_bytes(b"old")
        start = """
            await testUpdater.identify();
            const folder = PathUtils.join(testUpdater.folder, `build-${testUpdater.build}`);
            await IOUtils.makeDirectory(folder);
            await testUpdater.start({registerTimer() {}, unregisterTimer() {}});
            return IOUtils.exists(folder);
        """
        self.assertTrue(self.run_async(m, start))
        shutil.rmtree(old)
        self.assertFalse(self.run_async(m, start))

    def test_refuses_a_file_other_than_the_published_one(self):
        self.refused(self.signed, "it isn't the file that was published", inside=99, digest="0" * 64)

    def test_refuses_a_download_changed_while_it_waited(self):
        self.publish(99, self.signed)
        m = self.open_app()
        self.assertEqual(self.check(m, 99)["state"], "ready")
        staged = self.root / "profile/test-updates/build-99/skink-setup.exe"
        shutil.copyfile(STAND_INS / "setup/setup.exe", staged)
        self.assertEqual(self.run_async(m, "await testUpdater.restart(); return testUpdater.status"), {"state": "idle"})
        self.assertFalse(staged.exists())
        self.assertTrue((self.root / "skink/omni.ja").exists())

    def stand_in(self, m, installer: Path) -> None:
        """Have an update ready whose installer is one of the unsigned stand-ins."""
        self.run_async(m, """
            testUpdater.verify = async () => {};
            testUpdater.staged = () => args[0];
            testUpdater.set({state: "ready", build: 99});
        """, str(installer))

    def test_an_installer_that_gets_no_permission_leaves_skink_open(self):
        m = self.open_app(SKINK_TEST_FOLDER=str(self.site))
        self.stand_in(m, STAND_INS / "old.exe")  # It ends without saying Skink may close.
        status = self.run_async(m, "await testUpdater.restart(); return testUpdater.status")
        self.assertEqual(status, {"state": "ready", "build": 99, "failed": True})
        self.assertIsNone(self.proc.poll())

    def test_restart_to_update_replaces_and_reopens_skink(self):
        m = self.open_app(SKINK_TEST_FOLDER=str(self.site), PUBLIC=os.environ["PUBLIC"])
        self.stand_in(m, STAND_INS / "setup/setup.exe")
        m.execute_script("Services.tm.dispatchToMainThread(() => testUpdater.restart())")
        self.proc.wait(timeout=90)
        app, opened = self.root / "skink", self.site / "opened.txt"
        self.wait(lambda: opened.exists() and opened.read_text().split() == ["new"], "the new version to open", 120)
        self.assertTrue((app / "last.txt").exists(), "the new version's files")
        self.assertTrue((app / "omni.ja").exists(), "files the installer doesn't know stay")
        self.wait(lambda: sorted(p.name for p in self.root.glob("skink*")) == ["skink"], "nothing left beside it", 30)

    def test_the_bar(self):
        m = self.open_app()
        for status, text, button in (
            ({"state": "ready", "build": 99}, "An update is ready. Windows may ask for your permission", "Restart to update"),
            ({"state": "starting", "build": 99}, "Starting the update…", None),
            ({"state": "ready", "build": 99, "failed": True}, "Skink wasn’t updated. Nothing has changed.", "Try again"),
        ):
            shown = m.execute_script(f"""
                {MODULE}.SkinkUpdate.set(arguments[0]);
                const bar = document.getElementById("skink-update");
                return [bar.querySelector("span").textContent, bar.querySelector("button")?.textContent ?? null];
            """, script_args=[status])
            self.assertIn(text, shown[0])
            self.assertEqual(shown[1], button)
            self.screenshot(m, f"update-{status['state']}{'-failed' if 'failed' in status else ''}")


if __name__ == "__main__":
    if len(sys.argv) < 3 or sys.platform != "win32":
        sys.exit(__doc__)
    WindowsUpdate.app_src, WindowsUpdate.signed = (Path(p).resolve() for p in sys.argv[1:3])
    rest = sys.argv[3:]
    output = Path("results")
    if rest[:1] == ["--output"]:
        output, rest = Path(rest[1]), rest[2:]
    output.mkdir(exist_ok=True, parents=True)
    WindowsUpdate.output = output.resolve()
    unittest.main(argv=["test_windows_update", *rest], verbosity=2)
