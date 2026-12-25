"""Checks for a signed release, macOS only: that people can really update to
it, and that it gets its memory.

The apps are temporary copies of two published or signed builds, headless,
each on a throwaway profile. No installed app is touched, and nothing is
signed or published. The older app's own updater does the work, as it does for
people: a fault there can't be fixed by the release it installs.

  scripts/slot.sh tool -- ./mach python "$PWD/scripts/test_release.py" \\
      "<last release>/Skink Gecko.app" "<this one>/Skink Gecko.app" \\
      --output DIR [--model PATH] Release.test_...

  before publishing   Release.test_the_last_release_updates_to_this_one
  after publishing    Release.test_the_last_release_updates_from_github
                      Release.test_memory_from_github (needs --model, the pinned local model)

Name at least one: the last two use the network, and need a published release.
"""

import json
import subprocess
import sys
import time
import unittest
from pathlib import Path

import test_ui_next as harness
import test_update as update

FEED = "https://api.github.com/repos/samuelcole/skink-gecko/releases?per_page=30"
ONLINE = {"network.proxy.type": 5}  # run_app keeps a release off the network otherwise
TASK = "Water the ferns on Friday"


class Release(harness.UINext):
    older: Path
    newer: Path

    serve = update.Update.setUp  # a release list on 127.0.0.1
    publish = update.Update.publish

    def test_the_last_release_updates_to_this_one(self):
        """From a release list on this computer, so nothing has to be published."""
        self.serve()
        self.publish(update.build_of(self.newer), self.newer)
        self.updates({"skink.update.feed": f"{self.base}/releases"}, f"{self.base}/releases")

    def test_the_last_release_updates_from_github(self):
        """The real list and the real download, once this one is published."""
        app = self.updates(ONLINE, FEED)
        same = subprocess.run(["diff", "-rq", str(app), str(self.newer)], capture_output=True, text=True)
        self.assertEqual((same.returncode, same.stdout), (0, ""), "GitHub gives the app that was tested")

    def updates(self, prefs, feed) -> Path:
        """The older app updates itself, quits, and is opened again."""
        self.app_src = self.older
        m = self.run_app(None, extra_prefs=prefs)
        app = self.root / harness.APP_NAME
        self.assertEqual(update.build_of(app), update.build_of(self.older))
        self.assertEqual(m.execute_script("return Services.prefs.getStringPref('skink.update.feed')"), feed)

        # What someone has: a setting, a task and a file of the agent's.
        m.execute_script("""
            Services.prefs.setStringPref("skink.test.kept", "yes");
            Services.prefs.savePrefFile(null);""")
        listed = lambda: m.execute_script("return document.documentElement.textContent.includes(arguments[0])", script_args=[TASK])
        has_list = m.execute_script("return document.documentURI").endswith("next/shell.xhtml")  # not before release 4
        if has_list:
            self.wait_agent_ready(m)
            self.real_type(m, "[data-testid=add-input]", TASK)
            self.real_type(m, "[data-testid=add-input]", harness.Keys.SHIFT + harness.Keys.ENTER)
            self.wait(listed, "the task on the list")
        kept = self.data_root / "service/native/kept.txt"
        kept.parent.mkdir(parents=True, exist_ok=True)
        kept.write_text("kept")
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
        verdict = subprocess.run(["spctl", "--assess", "--type", "execute", str(app)], capture_output=True, text=True)
        self.assertEqual(verdict.returncode, 0, verdict.stderr)

        m = self.run_app(None, again=True)
        self.wait_agent_ready(m)
        if has_list:
            self.wait(listed, "the task, after the update")
        self.assertEqual(m.execute_script("return Services.prefs.getStringPref('skink.test.kept', '')"), "yes")
        self.assertEqual(kept.read_text(), "kept")
        self.screenshot(m, f"{self._testMethodName}-after")
        self.assertEqual(checked(60)["state"], "idle", "nothing newer is left")
        return app

    def test_memory_from_github(self):
        """The app as it was signed gets its memory from its own release,
        remembers something, and says so."""
        if not self.model:
            self.skipTest("needs --model PATH")
        self.app_src = self.newer
        m = self.run_app(None, model=True, extra_prefs=ONLINE)
        self.wait_agent_ready(m)
        done = lambda: (self.memory_line(m) or [None])[0] in ("installed", "failed")
        self.wait(done, "memory to download and install", 600)
        time.sleep(3)  # it could still fail to start
        self.screenshot(m, self._testMethodName)
        self.assertEqual(self.memory_line(m)[0], "installed", self.memory_line(m))
        self.run_item(m, "My preferred wood for bookshelves is cedar. Reply only OK.")
        self.wait(lambda: len(self.typed_turns()) == 1, "an answer", 120)
        self.wait(lambda: self.kept("cedar"), "it to be remembered", 120)


if __name__ == "__main__":
    args = sys.argv[1:]
    output, args = harness.take_option(args, "--output")
    model, args = harness.take_option(args, "--model")
    if len(args) < 3 or not output or not harness.MAC:
        sys.exit(__doc__)
    Release.older, Release.newer = (Path(p).resolve() for p in args[:2])
    if update.build_of(Release.older) >= update.build_of(Release.newer):
        sys.exit("the first app must be an older build than the second")
    Release.output = Path(output).resolve()
    Release.output.mkdir(parents=True, exist_ok=True)
    Release.model = Path(model).expanduser().resolve() if model else None
    unittest.main(argv=["test_release", *args[2:]], verbosity=2)
