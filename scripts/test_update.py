"""Rendered check for Skink's updater (SkinkUpdate.sys.mjs), macOS only.

Drives the updater inside the packaged app, headless, with a throwaway
profile, against a release feed on 127.0.0.1. The apps it updates are
temporary copies of two published, notarized builds, so signatures and
Gatekeeper's answer are real; nothing is signed and no installed app is
touched. Relaunching is checked with a stand-in for /usr/bin/open, because
the real one would start a published build on the user's own profile.

  scripts/slot.sh tool -- ./mach python "$PWD/scripts/test_update.py" \\
      "<path>/Skink Gecko.app" "<older build>/Skink Gecko.app" \\
      "<newer build>/Skink Gecko.app" [--output DIR] [unittest args...]
"""

import json
import os
import subprocess
import sys
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import app_place
import test_ui_next as harness

MODULE = 'ChromeUtils.importESModule("resource:///actors/SkinkUpdate.sys.mjs")'


def build_of(app: Path) -> int:
    return int(json.loads((app / "Contents/Resources/skink-memory.json").read_text())["build"])


def clone(source: Path, target: Path) -> Path:
    # APFS clones: a copy of a 330 MB app costs neither time nor disk.
    subprocess.run(["cp", "-Rcp", str(source), str(target)], check=True)
    return target


def intact(app: Path) -> bool:
    return subprocess.run(["codesign", "--verify", "--deep", "--strict", str(app)], capture_output=True).returncode == 0


class Update(unittest.TestCase):
    app_src: Path
    older: Path
    newer: Path
    output: Path

    NO_DOWNLOADS = harness.UINext.NO_DOWNLOADS
    run_app = harness.UINext.run_app
    launch = harness.UINext.launch  # run_app's own
    stop = harness.UINext.stop
    wait = harness.UINext.wait
    screenshot = harness.UINext.screenshot
    shot_pixels = harness.UINext.shot_pixels

    def setUp(self):
        self.root = Path(self.enterContext(app_place.folder())).resolve()
        self.requests = []
        self.releases = []
        self.files = {}
        test = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                test.requests.append(self.path)
                if self.path == "/releases":
                    body = json.dumps(test.releases).encode()
                    self.send_response(200)
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                file = test.files.get(self.path)
                if not file:
                    self.send_error(404)
                    return
                self.send_response(200)
                self.send_header("Content-Length", str(file.stat().st_size))
                self.end_headers()
                with file.open("rb") as stream:
                    while chunk := stream.read(1 << 20):
                        self.wfile.write(chunk)

            def log_message(self, *args):
                pass

        self.server = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Handler))
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.shutdown)
        self.base = f"http://127.0.0.1:{self.server.server_port}"

    def publish(self, build: int, app: Path, **extra) -> None:
        archive = self.root / f"release-{build}.zip"
        subprocess.run(["ditto", "-c", "-k", "--zlibCompressionLevel", "0", "--keepParent", str(app), str(archive)], check=True)
        self.files[f"/{build}.zip"] = archive
        self.releases.append({
            "tag_name": f"build-{build}", "draft": False, "prerelease": True,
            "assets": [{"name": "Skink-Gecko.zip", "browser_download_url": f"{self.base}/{build}.zip"}],
            **extra,
        })

    def installed(self, source: Path, name="Skink Gecko.app") -> Path:
        folder = self.root / "Applications"
        folder.mkdir()
        return clone(source, folder / name)

    def open_app(self, ui_next=False):
        m = self.run_app(ui_next)
        m.timeout.script = 120
        m.execute_script("Services.prefs.setStringPref('skink.update.feed', arguments[0])",
                         script_args=[f"{self.base}/releases"])
        return m

    def check(self, m, app: Path) -> dict:
        """Run one update check for the app at `app`, keeping the updater for later calls."""
        return m.execute_async_script(f"""
            const [app, done] = arguments;
            (async () => {{
              const {{ Updater }} = {MODULE};
              const updater = window.testUpdater = new Updater(app);
              let error = null;
              try {{ await updater.check(); }} catch (e) {{ error = e.message; }}
              return {{...updater.status, error}};
            }})().then(done, e => done({{state: "broken", error: String(e)}}));
        """, script_args=[str(app)])

    def exited(self, pid: int) -> None:
        # Until this parent collects it, an exited process still counts as running.
        self.wait(lambda: os.waitpid(pid, os.WNOHANG)[0] == pid, "the app to quit", 30)

    def helper(self, app: Path, staged: Path, pid=None, relaunch="/usr/bin/true", tries="4", m=None):
        """Run the real install script the way the app does on quit."""
        script, requirement = m.execute_async_script(f"""
            const [app, done] = arguments;
            const {{ INSTALL_SCRIPT, requirementFor }} = {MODULE};
            requirementFor(app).then(r => done([INSTALL_SCRIPT, r]));
        """, script_args=[str(self.newer)])
        if pid is None:
            gone = subprocess.Popen(["/usr/bin/true"])
            gone.wait()
            pid = gone.pid
        return subprocess.run(
            ["/bin/sh", "-c", script, "skink-update", str(pid), str(app), str(staged),
             requirement, relaunch, str(self.root / "install.log"), tries],
            check=False, timeout=120).returncode

    def test_stages_a_newer_signed_build_and_installs_it_on_quit(self):
        app = self.installed(self.older)
        self.publish(build_of(self.newer), self.newer)
        m = self.open_app()
        self.assertEqual(self.check(m, app), {"state": "ready", "build": build_of(self.newer), "error": None})
        self.assertEqual(build_of(app), build_of(self.older), "nothing may change before the app quits")
        pid, log = m.execute_script("""
            window.testUpdater.watchQuit();
            Services.tm.dispatchToMainThread(() => Services.startup.quit(Ci.nsIAppStartup.eForceQuit));
            return [Services.appinfo.processID, PathUtils.join(window.testUpdater.folder, "install.log")];
        """)
        self.exited(pid)
        try:
            self.wait(lambda: build_of_or_none(app) == build_of(self.newer), "the update to be installed after quitting", 60)
        finally:
            text = Path(log).read_text() if Path(log).exists() else "no installer log"
            (self.output / "install.log").write_text(text)
        self.wait(lambda: [p.name for p in app.iterdir()] == ["Contents"], "the installer to clean up", 30)
        self.assertTrue(intact(app), "the updated app's signature must be intact")
        verdict = subprocess.run(["spctl", "--assess", "--type", "execute", str(app)], capture_output=True, text=True)
        self.assertEqual(verdict.returncode, 0, verdict.stderr)

    def test_restart_to_update_installs_and_reopens_the_app(self, name="Skink Gecko.app"):
        app = self.installed(self.older, name)
        self.publish(build_of(self.newer), self.newer)
        opened = self.root / "opened"
        opener = self.root / "open"
        opener.write_text(f'#!/bin/sh\nprintf %s "$1" > "{opened}.part" && mv "{opened}.part" "{opened}"\n')
        opener.chmod(0o755)
        m = self.open_app()
        self.assertEqual(self.check(m, app)["state"], "ready")
        # The real restart(), with the app's windows open: they close before the quit is confirmed.
        pid = m.execute_script("""
            window.testUpdater.opener = arguments[0];
            window.testUpdater.watchQuit();
            Services.tm.dispatchToMainThread(() => window.testUpdater.restart());
            return Services.appinfo.processID;
        """, script_args=[str(opener)])
        self.exited(pid)
        self.wait(lambda: build_of_or_none(app) == build_of(self.newer), "the update to be installed", 60)
        self.wait(opened.exists, "the installer to reopen the app", 30)
        self.assertEqual(opened.read_text(), str(app))
        self.assertTrue(intact(app), "the updated app's signature must be intact")
        self.assertEqual([p.name for p in app.parent.iterdir()], [name], "the app keeps its own file name")

    def test_an_app_called_skink_updates_and_keeps_its_name(self):
        """New downloads hold Skink.app, but an update's zip still holds "Skink Gecko.app"."""
        self.test_restart_to_update_installs_and_reopens_the_app("Skink.app")

    def test_a_refused_restart_leaves_a_later_quit_ordinary(self):
        app = self.installed(self.older)
        self.publish(build_of(self.newer), self.newer)
        opened = self.root / "opened"
        opener = self.root / "open"
        opener.write_text(f'#!/bin/sh\ntouch "{opened}"\n')
        opener.chmod(0o755)
        m = self.open_app()
        self.assertEqual(self.check(m, app)["state"], "ready")
        asked = m.execute_script("""
            window.testUpdater.opener = arguments[0];
            window.testUpdater.watchQuit();
            const cancel = subject => subject.QueryInterface(Ci.nsISupportsPRBool).data = true;
            Services.obs.addObserver(cancel, "quit-application-requested");
            window.testUpdater.restart();
            Services.obs.removeObserver(cancel, "quit-application-requested");
            // Then a window that won't close.
            let asked = 0;
            const own = window.browserDOMWindow;
            window.browserDOMWindow = {
              QueryInterface: ChromeUtils.generateQI(["nsIBrowserDOMWindow"]),
              canClose() { asked++; return false; },
            };
            window.testUpdater.restart();
            window.browserDOMWindow = own;
            return [asked, Services.startup.attemptingQuit];
        """, script_args=[str(opener)])
        self.assertEqual(asked, [1, False], "the window must have refused, and the app must stay open")
        pid, log = m.execute_script("""
            Services.tm.dispatchToMainThread(() => Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit));
            return [Services.appinfo.processID, PathUtils.join(window.testUpdater.folder, "install.log")];
        """)
        self.exited(pid)
        self.wait(lambda: Path(log).exists() and "install result: 0" in Path(log).read_text(), "the update to be installed", 60)
        self.wait(lambda: [p.name for p in app.iterdir()] == ["Contents"], "the installer to clean up", 30)
        time.sleep(1)
        self.assertEqual(build_of(app), build_of(self.newer))
        self.assertFalse(opened.exists(), "an ordinary quit must not reopen the app")

    def test_ignores_releases_that_are_not_newer(self):
        app = self.installed(self.newer)
        self.publish(build_of(self.older), self.older)
        self.publish(build_of(self.newer), self.newer)
        self.publish(99, self.newer, draft=True)
        self.releases.append({"tag_name": "build-98", "draft": False, "assets": []})
        self.releases.append({"tag_name": "nightly-97", "draft": False, "assets": self.releases[0]["assets"]})
        m = self.open_app()
        self.assertEqual(self.check(m, app), {"state": "idle", "error": None})
        self.assertEqual(self.requests, ["/releases"], "nothing may be downloaded")

    def test_refuses_an_older_signed_build_offered_as_newer(self):
        app = self.installed(self.newer)
        self.publish(99, self.older)
        m = self.open_app()
        status = self.check(m, app)
        self.assertEqual(status["state"], "idle")
        self.assertIn(f"build {build_of(self.older)}", status["error"])

    def test_refuses_a_changed_or_differently_signed_build(self):
        app = self.installed(self.older)
        build = build_of(self.newer)
        m = self.open_app()
        for name, expected in (("tampered", "signature"), ("adhoc", "signature")):
            with self.subTest(name):
                folder = self.root / name
                folder.mkdir()
                bad = clone(self.newer, folder / "Skink Gecko.app")
                (bad / "Contents/Resources/extra.txt").write_text("not Skink's")
                if name == "adhoc":
                    subprocess.run(["codesign", "--force", "--deep", "-s", "-", str(bad)], check=True, capture_output=True)
                    self.assertTrue(intact(bad), "the ad hoc copy must be intact, so only its signer is wrong")
                self.releases.clear()
                self.publish(build, bad)
                status = self.check(m, app)
                self.assertEqual(status["state"], "idle")
                self.assertIn(expected, status["error"])
        staged = m.execute_async_script("""
            const [done] = arguments;
            IOUtils.getChildren(window.testUpdater.folder, {ignoreAbsent: true}).then(done);
        """)
        self.assertEqual(staged, [], "a refused update must leave nothing behind")

    def test_refuses_skinks_own_build_when_the_running_app_has_another_team(self):
        app = self.installed(self.older)
        self.publish(build_of(self.newer), self.newer)
        m = self.open_app()
        shown = subprocess.run(["codesign", "-dv", str(self.older)], capture_output=True, text=True, check=True).stderr
        team = next(line.split("=", 1)[1] for line in shown.splitlines() if line.startswith("TeamIdentifier="))
        result = m.execute_async_script(f"""
            const [app, done] = arguments;
            (async () => {{
              const {{ Updater, requirementFor }} = {MODULE};
              const requirement = await requirementFor(app);
              const updater = new Updater(app);
              updater.requirement = requirement.replace(/"[A-Z0-9]{{10}}"$/, '"AAAAAAAAAA"');
              const error = await updater.check().then(() => null, e => e.message);
              return {{requirement, error, state: updater.status.state}};
            }})().then(done, e => done({{error: String(e)}}));
        """, script_args=[str(app)])
        self.assertTrue(result["requirement"].endswith(f'certificate leaf[subject.OU] = "{team}"'))
        self.assertIn("signature", result["error"] or "")
        self.assertEqual(result["state"], "idle")

    def test_asks_nobody_when_off_or_unsigned(self):
        self.publish(build_of(self.newer), self.newer)
        m = self.open_app()
        unsigned = self.root / "unsigned"
        unsigned.mkdir()
        dev = clone(self.app_src, unsigned / "Skink Gecko.app")
        (dev / "Contents/Resources/skink-memory.json").write_text('{"build":"1","sha256":""}')
        self.assertEqual(self.check(m, dev), {"state": "idle", "error": None})
        m.execute_script("Services.prefs.setBoolPref('skink.update.enabled', false)")
        self.assertEqual(self.check(m, self.installed(self.older)), {"state": "idle", "error": None})
        self.assertEqual(self.requests, [])

    def test_says_when_it_cannot_write_to_its_own_folder(self):
        app = self.installed(self.older)
        self.publish(build_of(self.newer), self.newer)
        app.chmod(0o555)
        self.addCleanup(app.chmod, 0o755)
        m = self.open_app()
        self.assertEqual(self.check(m, app)["state"], "unwritable")
        self.assertEqual(self.requests, ["/releases"], "it must not download what it can't install")

    def test_installer_failures_leave_the_app_as_it_was(self):
        app = self.installed(self.older)
        m = self.open_app()
        bad = clone(self.newer, self.root / "bad.app")
        (bad / "Contents/Resources/extra.txt").write_text("changed after staging")
        opened = self.root / "opened"
        opener = self.root / "open"
        opener.write_text(f'#!/bin/sh\nprintf %s "$1" > "{opened}"\n')
        opener.chmod(0o755)

        self.assertNotEqual(self.helper(app, bad, m=m, relaunch=str(opener)), 0)
        self.assertEqual(opened.read_text(), str(app), "a failed update still reopens the app when asked to")
        opened.unlink()
        self.assertNotEqual(self.helper(app, self.root / "missing.app", m=m), 0)
        self.assertNotEqual(self.helper(app, self.newer, m=m, pid=os.getpid()), 0, "it must not replace a running app")
        # A second copy started from the same bundle is found by name, not by pid.
        running = Path(m.execute_script("return Services.dirsvc.get('XREExeF', Ci.nsIFile).path")).parents[2]
        self.assertNotEqual(self.helper(running, self.newer, m=m), 0, "it must not replace another running copy")
        self.assertIn("still running", (self.root / "install.log").read_text())
        self.assertEqual(build_of(app), build_of(self.older))
        self.assertEqual([p.name for p in app.iterdir()], ["Contents"])
        self.assertTrue(intact(app))

        # The app must be whole at every moment of the install. A gap
        # can slip between two looks: this caught a two-rename swap 2 times in 3.
        gaps, finished = [], threading.Event()

        def watch():
            while not finished.is_set():
                try:
                    os.stat(app / "Contents/MacOS/skink")
                except FileNotFoundError:
                    gaps.append(1)

        watcher = threading.Thread(target=watch)
        watcher.start()
        try:
            self.assertEqual(self.helper(app, self.newer, m=m, relaunch=str(opener)), 0)
        finally:
            finished.set()
            watcher.join()
        self.assertEqual(len(gaps), 0, "the app was missing its contents during the swap")
        self.assertEqual(build_of(app), build_of(self.newer))
        self.assertEqual(opened.read_text(), str(app))

    def test_startup_keeps_a_good_staged_update_and_schedules_the_check(self):
        app = self.installed(self.older)
        m = self.open_app()
        folder = Path(m.execute_script("return PathUtils.join(PathUtils.localProfileDir, 'skink-updates')"))
        good = build_of(self.newer)
        for name, source in ((f"build-{good}", self.newer), ("build-99", self.newer),
                             (f"build-{build_of(self.older)}", self.older), ("part", self.older)):
            (folder / name).mkdir(parents=True)
            clone(source, folder / name / "Skink Gecko.app")
        clone(self.older, app / ".skink-update.app")
        result = m.execute_async_script(f"""
            const [app, done] = arguments;
            const updater = new ({MODULE}.Updater)(app);
            updater.start().then(() => done({{
              ...updater.status, scheduled: Services.prefs.prefHasUserValue("app.update.lastUpdateTime.skink-update"),
            }}), e => done({{error: String(e)}}));
        """, script_args=[str(app)])
        self.assertEqual(result, {"state": "ready", "build": good, "scheduled": True})
        self.assertEqual([p.name for p in folder.iterdir()], [f"build-{good}"])
        self.assertEqual([p.name for p in app.iterdir()], ["Contents"], "an interrupted install's leftovers go")

    def test_the_daily_timer_runs_the_check(self):
        app = self.installed(self.older)
        self.publish(build_of(self.newer), self.newer)
        m = self.open_app()
        m.execute_async_script(f"""
            const [app, done] = arguments;
            const updater = window.testUpdater = new ({MODULE}.Updater)(app);
            updater.start().then(() => {{
              // The manager's own tick, without its 30-second wait. A timer that never ran is due.
              const tick = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
              Cc["@mozilla.org/updates/timer-manager;1"].getService(Ci.nsITimerCallback).notify(tick);
              done();
            }}).catch(e => done(String(e)));
        """, script_args=[str(app)])
        self.wait(lambda: m.execute_script("return window.testUpdater.status.state") == "ready",
                  "the timer to find and stage the update", 40)

    @unittest.skipUnless(os.environ.get("SKINK_UNNOTARIZED_APP"), "set SKINK_UNNOTARIZED_APP to a team-signed build")
    def test_refuses_a_build_skink_signed_but_apple_did_not_notarize(self):
        app = self.installed(self.older)
        self.publish(99, Path(os.environ["SKINK_UNNOTARIZED_APP"]))
        status = self.check(self.open_app(), app)
        self.assertEqual(status["state"], "idle")
        self.assertIn("macOS doesn't accept it", status["error"])

    def test_new_ui_offers_a_restart(self):
        m = self.open_app(ui_next=True)
        self.assertIsNone(m.execute_script("return document.getElementById('skink-update')"))
        m.execute_script(f"{MODULE}.SkinkUpdate.set({{state: 'unwritable', build: 9}})")
        self.assertIn("Applications", m.execute_script("return document.getElementById('skink-update').textContent"))
        self.screenshot(m, "update-unwritable")
        m.execute_script(f"{MODULE}.SkinkUpdate.set({{state: 'ready', build: 9}})")
        shown = m.execute_script("""
            const bar = document.getElementById("skink-update").getBoundingClientRect();
            const button = document.querySelector("#skink-update button").getBoundingClientRect();
            const body = document.getElementById("shell-body").getBoundingClientRect();
            return {bar: bar.height, inside: button.right <= innerWidth && button.bottom <= bar.bottom,
                    clear: body.top >= bar.bottom, label: document.querySelector("#skink-update button").textContent};
        """)
        self.assertTrue(shown["bar"] > 0 and shown["inside"] and shown["clear"], shown)
        self.assertEqual(shown["label"], "Restart to update")
        self.wait(lambda: m.execute_script("return document.documentElement.dataset.ready") == "true", "the shell")
        text = m.execute_script("""
            const r = document.querySelector("#skink-update span").getBoundingClientRect();
            return [r.left, r.right, r.top, r.bottom].map(v => v * devicePixelRatio);
        """)
        for scheme, dark in (("light", 0), ("dark", 1)):
            m.execute_script("Services.prefs.setIntPref('ui.systemUsesDarkTheme', arguments[0])", script_args=[dark])
            self.wait(lambda: m.execute_script("return matchMedia('(prefers-color-scheme: dark)').matches") == bool(dark), scheme)

            def contrast():
                shot = self.shot_pixels(m, f"update-ready-{scheme}")
                left, right, top, bottom = map(int, text)
                shades = [sum(harness.pixel_at(shot, x, y)) / 3 for y in range(top, bottom) for x in range(left, right)]
                return max(shades) - min(shades)

            self.wait(lambda: contrast() > 120, f"readable text in {scheme} mode", 5)
        clicked = m.execute_script(f"""
            const {{ SkinkUpdate }} = {MODULE};
            let restarts = 0;
            SkinkUpdate.restart = () => restarts++;
            document.querySelector("#skink-update button").click();
            delete SkinkUpdate.restart;
            return restarts;
        """)
        self.assertEqual(clicked, 1)


def build_of_or_none(app: Path):
    try:
        return build_of(app)
    except OSError:
        return None


if __name__ == "__main__":
    if len(sys.argv) < 4 or not harness.MAC:
        sys.exit(f"usage (macOS): {sys.argv[0]} <packaged app> <older signed app> <newer signed app> [--output DIR] [unittest args...]")
    Update.app_src, Update.older, Update.newer = (Path(p).resolve() for p in sys.argv[1:4])
    if build_of(Update.older) >= build_of(Update.newer):
        sys.exit("the second app must be an older build than the third")
    rest = sys.argv[4:]
    output = Path(__file__).resolve().parents[1] / "dist/update-results"
    if rest[:1] == ["--output"]:
        output, rest = Path(rest[1]), rest[2:]
    output.mkdir(exist_ok=True, parents=True)
    Update.output = output
    unittest.main(argv=["test_update", *rest], verbosity=2)
