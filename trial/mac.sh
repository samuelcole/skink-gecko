#!/bin/bash
# Headless on this Mac: trial/mac.sh <packaged app> <output> [trial.py options]
set -eu
here=$(cd "$(dirname "$0")" && pwd); app=$1 out=$2; shift 2
cat > "$TMPDIR/skk875-run.py" <<PY
import runpy, subprocess, sys
sys.path[:0] = ["$here", "$here/../scripts"]
import app_place
source, sys.argv = sys.argv[1], ["trial.py", *sys.argv[2:]]
with app_place.folder(ignore_cleanup_errors=True) as place:
    subprocess.run(["ditto", source, place + "/Skink Gecko.app"], check=True)
    import glob, plistlib
    name = plistlib.load(open(place + "/Skink Gecko.app/Contents/Info.plist", "rb"))["CFBundleExecutable"]
    sys.argv[1:1] = [place + "/Skink Gecko.app/Contents/MacOS/" + name]
    sys.argv += ["--root", place]
    runpy.run_path("$here/trial.py", run_name="__main__")
PY
cd "$here/.." && exec scripts/slot.sh tool -- ./mach python "$TMPDIR/skk875-run.py" "$app" "$out" "$@"
