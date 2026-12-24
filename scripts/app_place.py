"""A folder for one launch of the app under test: skink-app-01, skink-app-02 and
so on in the temporary folder, instead of a new name every time.

macOS adds every path an app was ever opened from to its list of known apps,
and WindowServer keeps memory for each change to that list until the next
restart: about 6.5 MB for each copy in a new folder. With thousands of test
launches that came to 10 GB. A few fixed paths keep the list short.

folder() is used like tempfile.TemporaryDirectory(): empty at the start, gone
at the end. It takes the first place nobody has. A lock says who has it, so it
comes back by itself when a run crashes. Off macOS it is a TemporaryDirectory.
"""

import contextlib
import itertools
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


def _running(path):
    """Whether a program from this place still runs, after a run that crashed.
    It's somebody else's to stop, so the place is left alone."""
    listed = subprocess.run(["ps", "-axww", "-o", "command="], capture_output=True, text=True, errors="replace", check=True)
    return f"{path}/" in listed.stdout


def _open_up(folder):
    """A check may have closed a folder, which would keep it from being deleted."""
    os.chmod(folder, 0o700)
    with os.scandir(folder) as entries:
        for entry in entries:
            if entry.is_dir(follow_symlinks=False):
                _open_up(entry.path)


def _empty(path):
    if path.is_symlink() or path.is_file():
        path.unlink()
    elif path.exists():
        _open_up(path)
        shutil.rmtree(path)


@contextlib.contextmanager
def folder(ignore_cleanup_errors=False):
    if sys.platform != "darwin":
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=ignore_cleanup_errors) as path:
            yield path
        return
    import fcntl

    base = Path(tempfile.gettempdir()).resolve()
    for n in itertools.count(1):
        # Two digits, so that no name is the start of another: checks find
        # their own programs by this path.
        path = base / f"skink-app-{n:02}"
        # Python keeps this open file from the programs a check starts, so an
        # app that outlives its check doesn't hold the lock.
        try:
            lock = os.open(f"{path}.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        except PermissionError:
            if not os.path.exists(f"{path}.lock"):
                raise
            continue  # another user's, in a shared temporary folder
        try:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                continue
            if _running(path):
                continue
            try:
                _empty(path)
            except OSError as error:
                print(f"{path} can't be emptied, so it isn't used: {error}", file=sys.stderr)
                continue
            path.mkdir(mode=0o700)
            try:
                yield str(path)
            finally:
                try:
                    _empty(path)
                except OSError:
                    if not ignore_cleanup_errors:
                        raise
            return
        finally:
            os.close(lock)
