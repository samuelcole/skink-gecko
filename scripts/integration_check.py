"""Put a deadline inside unittest, so the browser's cleanup callbacks still run."""
import runpy
import signal
import sys
import unittest
from pathlib import Path


class Deadline(BaseException):
    pass


def expired(*_):
    raise Deadline('packaged check timed out')


if __name__ == '__main__':
    _, seconds, script, *args = sys.argv
    sys.argv = [script, *args]
    sys.path[0] = str(Path(script).parent)
    signal.signal(signal.SIGALRM, expired)
    # Keep the candidate's own __main__ and test selection. Scope the alarm
    # to the method: in particular don't interrupt stop()'s SIGKILL fallback.
    call = unittest.TestCase._callTestMethod

    def timed_call(case, method):
        signal.alarm(int(seconds))
        try:
            return call(case, method)
        finally:
            signal.alarm(0)

    unittest.TestCase._callTestMethod = timed_call
    runpy.run_path(script, run_name='__main__')
