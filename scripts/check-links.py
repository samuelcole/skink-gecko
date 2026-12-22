"""Prove Skink's default-link-handler delivery on the packaged app: a URL
that cold-starts the app, and a URL delivered to an already-running window,
both reach the UI as an incomingLink event.

This runs test_native.py's existing checks for that mechanism:
Native.test_external_ready (a URL on the command line at cold start, with a
local model), Native.test_external_links (several deliveries to a running
window, including repeats, credentials stripped from the URL, and Firefox's
own explicit and private windows staying on Firefox's own routing) and
Native.test_gateway_external_link (one delivery to a running window, no
local model needed). All three drive the real nsICommandLineHandler ("clh"
and "final-clh") that Gecko calls to handle a command line, whatever started
it: argv at launch, a second invocation's remoting, or (per
toolkit/xre/MacApplicationDelegate.mm's -openURLs:, which builds the same
kind of nsICommandLineRunner with STATE_REMOTE_EXPLICIT and calls Run()) a
macOS Apple-event URL open, which is what `open`, Finder and Slack use.
That source reading is this unit's answer to "do Apple-event opens take the
same path as command-line URLs": yes, both end up at the same handler.

The static declarations a default-link-handler needs (the packaged app's
Info.plist CFBundleURLTypes, and the Linux .deb's .desktop MimeType and
Exec) are checked by scripts/check.sh, not here: they don't need a running
app, and check.sh is the gate every PR already runs.

Usage, from a Firefox tree (see AGENTS.md's "Rendered checks" and "Build"):
  scripts/slot.sh tool -- ./mach python "$PWD/scripts/check-links.py" \
      "<packaged app>" <GGUF model> [output dir]

Pass "unused" for the model to skip the two checks that need a local model
and run only Native.test_gateway_external_link (fast, no model download).
"""

import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent))

import e2e
import test_native  # noqa: F401  defines Native on e2e.Skink; only its import is needed.

GATEWAY_ONLY = ["Native.test_gateway_external_link"]
ALL_LINK_TESTS = [
    "Native.test_external_ready",
    "Native.test_external_links",
    "Native.test_gateway_external_link",
]


def main(argv):
    if len(argv) < 2:
        sys.stderr.write(__doc__)
        return 2
    app = Path(argv[0]).resolve()
    model = argv[1]
    output = (
        Path(argv[2]).resolve()
        if len(argv) > 2
        else Path(__file__).resolve().parents[1] / "dist/check-links-results"
    )
    output.mkdir(parents=True, exist_ok=True)
    e2e.args = SimpleNamespace(app=app, gguf=model, output=output, install_memory=False)
    names = GATEWAY_ONLY if model == "unused" else ALL_LINK_TESTS
    suite = unittest.TestLoader().loadTestsFromNames(names, test_native)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
