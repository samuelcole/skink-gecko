"""Put this worktree's updater into an unpacked Windows app, for scripts/test_windows_update.py.

  python scripts/overlay-windows.py <app folder>

Only the updater's own files: the app's other files stay at its release. Its
programs aren't touched, so they stay signed.
"""

import sys
import zipfile
from pathlib import Path

SRC = Path(__file__).resolve().parent.parent / "src/browser"
FILES = {
    "actors/SkinkUpdate.sys.mjs": SRC / "actors/SkinkUpdate.sys.mjs",
    "chrome/browser/content/browser/skink/app.mjs": SRC / "base/content/skink/app.mjs",
    "chrome/browser/content/browser/skink/next/update.mjs": SRC / "base/content/skink/next/update.mjs",
}

app = Path(sys.argv[1])
omni = app / "browser/omni.ja"
new = omni.with_name("omni.ja.new")
left = dict(FILES)
with zipfile.ZipFile(omni) as old, zipfile.ZipFile(new, "w", zipfile.ZIP_STORED) as out:
    for info in old.infolist():
        file = left.pop(info.filename, None)
        out.writestr(info, file.read_bytes() if file else old.read(info))
if left:
    sys.exit(f"{omni} has no {', '.join(left)}")
new.replace(omni)
(app / "browser/.purgecaches").touch()
