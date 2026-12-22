"""A place in the real-model test queue (scripts/slot.sh's `model` kind): at
most SKINK_MODEL_COUNT real-model test runs load a model at once, so they
take turns instead of all landing on the GPU together. See AGENTS.md's
slot.sh bullet and docs/agent-workflow.md's "Local models" bullet.

Plain python3 can import and exercise this file: it never imports
marionette, and take() no-ops everywhere the queue doesn't apply (off
macOS, without /usr/bin/lockf, or already inside an outer `slot.sh model`).
"""

import os
import subprocess
import sys
from pathlib import Path
from time import monotonic

MAC = sys.platform == "darwin"
LOCKF = Path("/usr/bin/lockf")
SLOT_SH = Path(__file__).resolve().with_name("slot.sh")


class _NoPlace:
    """Nothing was queued, so there's nothing to release."""

    def release(self):
        pass


def _end(proc):
    """Ends proc, whatever it's doing. The pipe is open from the start, so
    closing our end is EOF to a --hold client as soon as it reads; terminate
    then kill cover a client that's slower to notice, or isn't reading yet."""
    try:
        proc.stdin.close()
    except OSError:
        pass
    for stop in (None, proc.terminate, proc.kill):
        if stop:
            stop()
        try:
            proc.wait(timeout=5)
            return
        except subprocess.TimeoutExpired:
            pass
    proc.wait()


class _Place:
    """Holds one place until release(), which is idempotent."""

    def __init__(self, proc):
        self._proc = proc
        self._released = False

    def release(self):
        if self._released:
            return
        self._released = True
        _end(self._proc)


def take(label):
    """Block for a model place, then return a handle whose release() frees
    it. Logs how long it waited, and that it doesn't count toward the
    caller's own time limits, to stderr. Raises if slot.sh ends before
    printing "ready": this must never let a real-model run start unqueued.
    """
    if not MAC or not LOCKF.exists() or os.environ.get("SKINK_MODEL_PLACE"):
        return _NoPlace()
    env = dict(os.environ)
    env["SKINK_MODEL_LABEL"] = label
    started = monotonic()
    # Nothing the caller launches afterward may inherit this pipe's write
    # end (Python's close_fds=True default keeps it out of any other
    # Popen), or slot.sh would never see release()'s EOF.
    proc = subprocess.Popen(
        [str(SLOT_SH), "model", "--hold"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=None,
        env=env,
        text=True,
    )
    try:
        line = proc.stdout.readline()
    except BaseException:
        # A handle is only returned once it actually holds a place; an
        # interrupted wait (KeyboardInterrupt included) must not leak one.
        _end(proc)
        raise
    if line.strip() != "ready":
        _end(proc)
        raise RuntimeError(f"slot.sh model --hold ended before it was ready for {label!r}")
    waited = monotonic() - started
    print(f"model_place: waited {waited:.1f}s for a model place ({label}); not counted toward this run's own time limits", file=sys.stderr)
    return _Place(proc)
