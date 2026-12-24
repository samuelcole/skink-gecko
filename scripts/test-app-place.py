"""Tests app_place.folder() with stand-in files: starts no app. Run it with python3."""
import contextlib
import os
import signal
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import app_place

HOLD = "import app_place, sys, time\nwith app_place.folder() as p:\n    open(p + '/left', 'w').close(); print(p, flush=True); sys.stdin.read()"


@unittest.skipUnless(sys.platform == "darwin", "only macOS has the list")
class Place(unittest.TestCase):
    def setUp(self):
        base = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.addCleanup(setattr, tempfile, "tempdir", tempfile.tempdir)
        tempfile.tempdir = str(base)
        self.first, self.second = base / "skink-app-01", base / "skink-app-02"

    def other(self):
        """Another run, which holds a place until it's told to end."""
        env = dict(os.environ, TMPDIR=tempfile.tempdir, PYTHONPATH=str(Path(__file__).resolve().parent))
        run = subprocess.Popen([sys.executable, "-c", HOLD], env=env, stdin=-1, stdout=-1, text=True)
        self.addCleanup(run.communicate)
        self.addCleanup(run.kill)
        return run, run.stdout.readline().strip()

    def test_the_same_path_again_and_empty(self):
        for _ in range(3):
            with app_place.folder() as path:
                self.assertEqual((path, os.listdir(path)), (str(self.first), []))
                sealed = Path(path, "Skink Gecko.app/Contents")
                sealed.mkdir(parents=True)
                (sealed / "changed").touch()
                sealed.chmod(0o300)
            self.assertFalse(self.first.exists())

    def test_two_at_once_never_share(self):
        run, path = self.other()
        self.assertEqual(path, str(self.first))
        with app_place.folder() as mine, app_place.folder() as third:
            self.assertEqual(mine, str(self.second))
            self.assertNotIn(third, (path, mine))
        self.assertTrue((self.first / "left").exists(), "another run's files were touched")
        run.communicate("")
        with app_place.folder() as mine:
            self.assertEqual(mine, str(self.first))

    def test_a_crashed_run_gives_its_place_back_clean(self):
        run, _ = self.other()
        run.send_signal(signal.SIGKILL)
        run.wait()
        self.assertTrue((self.first / "left").exists())
        with app_place.folder() as path:
            self.assertEqual((path, os.listdir(path)), (str(self.first), []))

    def test_a_program_that_outlived_its_run_is_left_alone(self):
        self.first.mkdir()
        program = self.first / "app"
        program.write_text("#!/bin/sh\nsleep 30 & wait\n")
        program.chmod(0o755)
        left = subprocess.Popen([str(program)], start_new_session=True)
        self.addCleanup(left.wait)
        self.addCleanup(os.killpg, left.pid, signal.SIGKILL)
        time.sleep(0.3)
        with app_place.folder() as path:
            self.assertEqual(path, str(self.second))
        self.assertTrue(program.exists())

    def test_no_name_is_the_start_of_another(self):
        with contextlib.ExitStack() as held:
            names = [held.enter_context(app_place.folder()) for _ in range(12)]
        self.assertEqual([(a, b) for a in names for b in names if a != b and b.startswith(a)], [])

    def test_a_place_that_cannot_be_emptied_is_passed_over(self):
        self.first.mkdir()
        (self.first / "kept").touch()
        os.chflags(self.first / "kept", stat.UF_IMMUTABLE)
        self.addCleanup(os.chflags, self.first / "kept", 0)
        with app_place.folder() as path:
            self.assertEqual(path, str(self.second))

    def test_a_link_in_its_place_is_never_followed(self):
        with tempfile.TemporaryDirectory() as elsewhere:
            kept = Path(elsewhere, "kept")
            kept.touch()
            self.first.symlink_to(elsewhere)
            with app_place.folder() as path:
                self.assertFalse(Path(path).is_symlink())
            self.assertTrue(kept.exists())


if __name__ == "__main__":
    unittest.main()
