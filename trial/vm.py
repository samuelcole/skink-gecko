"""The Mac's window half, for vm-checks.sh: vm.py <app> --output <folder> [trial.py options]"""
import plistlib
import sys
from pathlib import Path

app, _, output, *rest = sys.argv[1:]
binary = Path(app) / "Contents/MacOS" / plistlib.loads((Path(app) / "Contents/Info.plist").read_bytes())["CFBundleExecutable"]
sys.argv = ["trial.py", str(binary), output, "--screen", *rest]
import trial
trial.main()
