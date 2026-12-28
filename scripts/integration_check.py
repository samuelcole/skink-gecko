"""Put a deadline inside unittest, so the browser's cleanup callbacks still run."""
import runpy
import signal
import sys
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
    signal.alarm(int(seconds))
    try:
        runpy.run_path(script, run_name='__main__')
    finally:
        signal.alarm(0)
