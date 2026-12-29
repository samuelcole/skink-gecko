"""Checks for a signed release, macOS only: that people can really update to
it, and that it gets its memory.

The apps are temporary copies of two published or signed builds, headless,
each on a throwaway profile. No installed app is touched, and nothing is
signed or published. The older app's own updater does the work, as it does for
people: a fault there can't be fixed by the release it installs.

  scripts/slot.sh tool -- ./mach python "$PWD/scripts/test_release.py" \\
      "<last release>/Skink Gecko.app" "<this one>/Skink.app" \\
      --output DIR [--zip Skink-Gecko.zip] [--model PATH] [--skip-builds] Release.test_...

  before publishing   Release.test_the_last_release_updates_to_this_one
                      (needs --zip, with Skink.zip and Skink-Memory.zip alongside)
  after publishing    Release.test_the_last_release_updates_from_github
                      Release.test_memory_from_github (needs --model, the pinned local model)

Use either Skink.app or Skink Gecko.app. The installed copy keeps its name.
Name at least one: the last two use the network, and need a published release.
The first app must be the build just before the second. --skip-builds allows an
older one, for people who missed a release.
"""

import hashlib
import json
import tempfile
import subprocess
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import test_ui_next as harness
import test_update as update

FEED = "https://api.github.com/repos/samuelcole/skink-gecko/releases?per_page=30"
ONLINE = {"network.proxy.type": 5}  # run_app blocks https otherwise
TASK = "Water the ferns on Friday"


class Release(harness.UINext):
    older: Path
    newer: Path
    archive: Path  # Skink-Gecko.zip, as it will be published

    serve = update.Update.setUp  # a release list on 127.0.0.1

    def test_the_last_release_updates_to_this_one(self):
        """From a release list on this computer, so nothing has to be published.
        It serves the signed Skink-Gecko.zip itself."""
        # Check both distribution paths against the candidate, not merely
        # against each other. The signed app pins the third archive.
        with tempfile.TemporaryDirectory() as folder:
            for name, bundle in (("Skink.zip", "Skink.app"), ("Skink-Gecko.zip", "Skink Gecko.app")):
                target = Path(folder) / name.removesuffix(".zip")
                subprocess.run(["ditto", "-x", "-k", self.archive.with_name(name), target], check=True)
                subprocess.run(["diff", "-rq", target / bundle, self.newer], check=True)
        manifest = json.loads((self.newer / "Contents/Resources/skink-memory.json").read_text())
        with self.archive.with_name("Skink-Memory.zip").open("rb") as memory:
            self.assertEqual(hashlib.file_digest(memory, "sha256").hexdigest(), manifest["sha256"], "Skink-Memory.zip")
        self.serve()
        build = update.build_of(self.newer)
        self.files["/Skink-Gecko.zip"] = self.archive
        self.releases.append({
            "tag_name": f"build-{build}", "draft": False, "prerelease": True,
            "assets": [{"name": "Skink-Gecko.zip", "browser_download_url": f"{self.base}/Skink-Gecko.zip"}],
        })
        self.updates({"skink.update.feed": f"{self.base}/releases"}, f"{self.base}/releases")

    def test_the_last_release_updates_from_github(self):
        """The real list and the real download, once this one is published."""
        self.updates(ONLINE, FEED)

    def updates(self, prefs, feed) -> None:
        """The older app updates itself, quits, and is opened again."""
        # run_app and its same-profile relaunch both use the harness default.
        self.enterContext(patch.object(harness, "APP_NAME", self.older.name))
        self.app_src = self.older
        m = self.run_app(None, extra_prefs=prefs)
        app = self.root / harness.APP_NAME
        self.assertEqual(update.build_of(app), update.build_of(self.older))
        self.assertEqual(m.execute_script("return Services.prefs.getStringPref('skink.update.feed')"), feed)

        # What someone has: a setting and a task.
        m.execute_script("""
            Services.prefs.setStringPref("skink.test.kept", "yes");
            Services.prefs.savePrefFile(null);""")
        listed = lambda: any(row["name"] == TASK for row in self.rows(m))
        has_list = update.build_of(self.older) >= 4  # the window with the list came with release 4
        self.assertEqual(m.execute_script("return document.documentURI").endswith("next/shell.xhtml"), has_list, "the window it opens")
        if has_list:
            self.wait_agent_ready(m)
            self.real_type(m, "[data-testid=add-input]", TASK)
            self.real_type(m, "[data-testid=add-input]", harness.Keys.SHIFT + harness.Keys.ENTER)
            self.wait(listed, "the task on the list")
        self.screenshot(m, f"{self._testMethodName}-before")

        # Not awaited in the page: a real download can outlast a script's time.
        check = f"""
            const {{ SkinkUpdate }} = {update.MODULE};
            const done = error => window.checked = JSON.stringify({{...SkinkUpdate.status, app: SkinkUpdate.app, error}});
            window.checked = null;
            SkinkUpdate.check().then(() => done(null), e => done(e.message));"""
        def checked(timeout):
            m.execute_script(check)
            self.wait(lambda: m.execute_script("return window.checked"), "the check for an update", timeout)
            return json.loads(m.execute_script("return window.checked"))
        self.assertEqual(checked(600), {"state": "ready", "build": update.build_of(self.newer), "app": str(app), "error": None})
        log = Path(m.execute_script(f"return PathUtils.join({update.MODULE}.SkinkUpdate.folder, 'install.log')"))

        self.quit_app(m)
        try:
            self.wait(lambda: log.exists() and "install result" in log.read_text(), "the installer to finish", 90)
        finally:
            (self.output / f"{self._testMethodName}-install.log").write_text(log.read_text() if log.exists() else "no installer log")
        self.assertIn("install result: 0", log.read_text())
        self.wait(lambda: [p.name for p in app.iterdir()] == ["Contents"], "the installer to clean up", 30)
        self.assertEqual(update.build_of(app), update.build_of(self.newer))
        self.assertTrue(update.intact(app), "its signature")
        same = subprocess.run(["diff", "-rq", str(app), str(self.newer)], capture_output=True, text=True)
        self.assertEqual((same.returncode, same.stdout), (0, ""), "what arrived is the app that was tested")
        verdict = subprocess.run(["spctl", "--assess", "--type", "execute", str(app)], capture_output=True, text=True)
        self.assertEqual(verdict.returncode, 0, verdict.stderr)

        m = self.run_app(None, again=True)
        self.wait_agent_ready(m)
        if has_list:
            self.wait(listed, "the task, after the update")
        self.assertEqual(m.execute_script("return Services.prefs.getStringPref('skink.test.kept', '')"), "yes")
        self.screenshot(m, f"{self._testMethodName}-after")
        # The loopback override in user.js must not mask a broken shipped feed.
        self.assertEqual(m.execute_script("""
            return Services.prefs.getDefaultBranch("").getStringPref("skink.update.feed");
        """), FEED, "the new app's default update feed")
        # Idle alone also means the updater was off or couldn't identify the app.
        before = self.requests.count("/releases") if feed != FEED else None
        last = checked(60)
        self.assertEqual(last, {"state": "idle", "app": str(app), "error": None}, "nothing newer is left")
        identity = m.execute_script(f"""
            const {{ SkinkUpdate }} = {update.MODULE};
            return [SkinkUpdate.enabled, SkinkUpdate.build, !!SkinkUpdate.requirement,
                    Services.prefs.getStringPref('skink.update.feed')];""")
        self.assertEqual(identity, [True, update.build_of(self.newer), True, feed], "the new app's updater")
        if before is not None:
            self.assertGreater(self.requests.count("/releases"), before, "the new app must request the release list")

    def test_memory_from_github(self):
        """The app as it was signed gets its memory from its own release,
        remembers something, and says so."""
        self.require_model()
        self.enterContext(patch.object(harness, "APP_NAME", self.newer.name))
        self.app_src = self.newer
        m = self.run_app(None, model=True, extra_prefs=ONLINE)
        self.wait_agent_ready(m)
        done = lambda: (self.memory_line(m) or [None])[0] in ("installed", "failed")
        self.wait(done, "memory to download and install", 600)
        time.sleep(3)  # it could still fail to start
        self.screenshot(m, self._testMethodName)
        self.assertEqual(self.memory_line(m)[0], "installed", self.memory_line(m))
        # A turn is saved when it fails too, with a note in place of the answer: read what it says.
        self.run_item(m, "My preferred wood for bookshelves is cedar. Reply only OK.")
        self.wait(lambda: len(self.typed_turns()) == 1, "an answer", 120)
        self.assertRegex(self.typed_turns()[0]["assistant"].strip(), r"(?i)^ok\b")
        # The search index can contain the words before recall can read them.
        self.wait(lambda: any("cedar" in path.read_text(encoding="utf-8")
                              for path in self.data_root.rglob("memory/**/canonical.json")),
                  "the preference to reach the canonical memory store", 240)
        self.run_item(m, "Use your memory. What wood do I prefer for bookshelves? Reply with the wood only.")
        self.wait(lambda: len(self.typed_turns()) == 2, "the answer in a new task", 120)
        self.screenshot(m, f"{self._testMethodName}-remembered")
        self.assertIn("cedar", self.typed_turns()[-1]["assistant"].lower())


if __name__ == "__main__":
    args = sys.argv[1:]
    output, args = harness.take_option(args, "--output")
    model, args = harness.take_option(args, "--model")
    archive, args = harness.take_option(args, "--zip")
    skip = "--skip-builds" in args
    args = [a for a in args if a != "--skip-builds"]
    if len(args) < 3 or not output or not harness.MAC or any(not a.startswith("Release.test_") for a in args[2:]):
        sys.exit(__doc__)
    Release.older, Release.newer = (Path(p).resolve() for p in args[:2])
    if any(app.name not in ("Skink.app", "Skink Gecko.app") for app in (Release.older, Release.newer)):
        sys.exit("use Skink.app or Skink Gecko.app")
    if not model and any("memory" in name for name in args[2:]):
        sys.exit("the memory check needs --model PATH")
    if not archive and any("to_this_one" in name for name in args[2:]):
        sys.exit("the check before publishing needs --zip, the signed Skink-Gecko.zip")
    Release.archive = Path(archive).resolve() if archive else None
    if archive and (Release.archive.name != "Skink-Gecko.zip" or not Release.archive.is_file()):
        sys.exit("--zip must be the signed Skink-Gecko.zip")
    builds = update.build_of(Release.older), update.build_of(Release.newer)
    print(f"from build {builds[0]} to build {builds[1]}", file=sys.stderr)
    if builds[0] >= builds[1]:
        sys.exit("the first app must be an older build than the second")
    if builds[0] != builds[1] - 1 and not skip:
        sys.exit("the first app isn't the build just before the second (--skip-builds allows it)")
    Release.output = Path(output).resolve()
    Release.output.mkdir(parents=True, exist_ok=True)
    Release.model = Path(model).expanduser().resolve() if model else None
    unittest.main(argv=["test_release", *args[2:]], verbosity=2)
