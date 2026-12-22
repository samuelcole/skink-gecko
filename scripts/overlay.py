#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
"""Put this worktree's own files into an app that is already built.

Most changes touch only files Skink adds, which Firefox packages as they are.
For those, an app from an earlier full build (a "base") with this worktree's
files swapped in is the app a full build would make. scripts/build.sh calls
this; nobody needs to run it by hand.

  overlay.py key                 what a base must match for this worktree
  overlay.py find                print the matching base, or exit 1
  overlay.py save KEY APP TREE   keep APP as a base, if TREE's files give it back
  overlay.py apply APP TREE      put TREE's files into APP

TREE is a Firefox source tree, or a folder laid out like one that holds only
Skink's files. Anything a base can't stand in for is part of its key: the
Firefox release, mozconfig and SDK, the patches, the branding, which files src/ has,
and the contents of any that Firefox changes or packages somewhere not listed
in PLACES. Bases are in
~/Code/skink-gecko-builds/bases (SKINK_SLOT_ROOT/bases).
"""

import hashlib
import os
import platform
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
BASES = Path(os.environ.get("SKINK_SLOT_ROOT") or Path.home() / "Code/skink-gecko-builds") / "bases"
KEEP = 4
OMNI = "Contents/Resources/browser/omni.ja"
APP = "Skink Gecko.app"

# Where a source folder's files go in omni.ja.
SKINK = "browser/base/content/skink/"
PLACES = {
    "browser/actors/": "actors/",
    SKINK: "chrome/browser/content/browser/skink/",
}
# Folders packaged whole, whatever is in them, but for any file in PREPROCESSED.
WHOLE = (SKINK + "ui/", SKINK + "next/")
# Written by scripts/build-renderer.sh, not in src/.
GENERATED = ("browser/actors/SkinkServices.sys.mjs", "browser/actors/SkinkObserve.sys.mjs", SKINK + "directCommand.mjs")
# Changed by Firefox's build on the way in (the * lines in jar.mn).
PREPROCESSED = (SKINK + "skink.xhtml", SKINK + "next/shell.xhtml")


def source_files():
    """src/'s files that Firefox's build names one by one."""
    src = REPO / "src"
    names = sorted(p.relative_to(src).as_posix() for p in src.rglob("*") if p.is_file() and p.name != ".DS_Store")
    return [n for n in names if not n.endswith(".md") and (n in PREPROCESSED or not n.startswith(WHOLE))]


def packaged_name(name):
    """Where the file is in omni.ja, or None if it can't be swapped in."""
    if name in PREPROCESSED:
        return None
    for folder, place in PLACES.items():
        rest = name.removeprefix(folder)
        if rest != name and (folder == SKINK or "/" not in rest):
            return place + rest
    return None


def key():
    digest = hashlib.sha256()

    def add(name, data):
        digest.update(f"{name}\0{len(data)}\0".encode() + data)

    add("machine", platform.machine().encode())
    add("sdk", os.environ.get("SKINK_MACOS_SDK", "").encode())
    files = [REPO / "firefox.txt", REPO / "mozconfig", REPO / "scripts/overlay.py"]
    files += [REPO / "src" / name for name in source_files() if not packaged_name(name)]
    for folder in ("patches", "branding"):
        files += sorted(p for p in (REPO / folder).rglob("*") if p.is_file() and p.name != ".DS_Store")
    for path in files:
        add(path.relative_to(REPO).as_posix(), path.read_bytes())
    add("src", "\n".join(source_files()).encode())
    return digest.hexdigest()[:16]


def skink_entries(tree):
    """Every file of Skink's in the app: its name in omni.ja, and its bytes."""
    names = [n for n in {*source_files(), *GENERATED} if packaged_name(n)]
    for folder in WHOLE:
        found = [p.relative_to(tree).as_posix() for p in (tree / folder).rglob("*") if p.is_file() and p.name != ".DS_Store"]
        if not found:
            sys.exit(f"overlay.py: nothing in {tree / folder}")
        names += found
    return {packaged_name(n): (tree / n).read_bytes() for n in names if packaged_name(n)}


def whole(entry):
    if entry in [PLACES[SKINK] + n.removeprefix(SKINK) for n in PREPROCESSED]:
        return False
    return entry.startswith(tuple(packaged_name(folder) for folder in WHOLE))


def differences(app, entries):
    """How the app's copies of Skink's files differ from `entries`."""
    with zipfile.ZipFile(app / OMNI) as omni:
        names = set(omni.namelist())
        wrong = [f"missing: {n}" for n in entries if n not in names]
        wrong += [f"different: {n}" for n in entries if n in names and omni.read(n) != entries[n]]
        wrong += [f"extra: {n}" for n in names if whole(n) and n not in entries]
    return sorted(wrong)


def find():
    base = BASES / key()
    return base if (base / APP / OMNI).is_file() else None


def clone(app, to):
    # APFS clones share the disk blocks, so a copy costs almost nothing.
    subprocess.run(["cp", "-cR", str(app), str(to)], check=True)


def save(wanted, app, tree):
    if wanted != key():
        sys.exit("overlay.py: the worktree changed during the build, so the app isn't kept as a base")
    wrong = differences(app, skink_entries(tree))
    # These two can't be compared with their source, but a failed build can leave one cut off.
    with zipfile.ZipFile(app / OMNI) as omni:
        for name in (PLACES[SKINK] + n.removeprefix(SKINK) for n in PREPROCESSED):
            if name not in omni.namelist() or not omni.read(name).rstrip().endswith(b"</window>"):
                wrong.append(f"cut off: {name}")
    if wrong:
        sys.exit("overlay.py: the app doesn't match its source, so it isn't kept as a base:\n  " + "\n  ".join(wrong[:20]))
    BASES.mkdir(parents=True, exist_ok=True)
    base = BASES / wanted
    if not base.exists():
        new = Path(tempfile.mkdtemp(prefix=".new-", dir=BASES))
        clone(app, new / APP)
        try:
            new.rename(base)
        except OSError:  # another session kept the same one first
            shutil.rmtree(new)
    os.utime(base)
    kept = sorted((p for p in BASES.iterdir() if not p.name.startswith(".")), key=lambda p: p.stat().st_mtime, reverse=True)
    for old in kept[KEEP:]:
        # Renamed first, so no session finds a half-deleted base.
        gone = BASES / f".old-{os.getpid()}-{old.name}"
        old.rename(gone)
        shutil.rmtree(gone)
    for left in BASES.glob(".*-*"):  # from runs that were interrupted
        if time.time() - left.stat().st_mtime > 86400:
            shutil.rmtree(left, ignore_errors=True)
    print(f"overlay.py: kept as base {wanted}", file=sys.stderr)


def apply(app, tree):
    entries = skink_entries(tree)
    omni = app / OMNI
    new = omni.with_name("omni.ja.new")
    left = dict(entries)
    with zipfile.ZipFile(omni) as old, zipfile.ZipFile(new, "w", zipfile.ZIP_STORED) as out:
        for info in old.infolist():
            if info.filename in entries:
                out.writestr(info, left.pop(info.filename))
            elif not whole(info.filename):
                out.writestr(info, old.read(info))
        for name in sorted(left):
            if not whole(name):
                sys.exit(f"overlay.py: the base has no {name}")
            out.writestr(zipfile.ZipInfo(name, (2010, 1, 1, 0, 0, 0)), left[name])
    new.replace(omni)
    # A base keeps its build ID, so tell Firefox not to trust a profile's
    # cached scripts. `mach build faster` does the same.
    (app / "Contents/Resources/browser/.purgecaches").touch()
    wrong = differences(app, entries)
    if wrong:
        sys.exit("overlay.py: the app doesn't match its source:\n  " + "\n  ".join(wrong[:20]))


def main(args):
    match args:
        case ["key"]:
            print(key())
        case ["find"]:
            base = find()
            if not base:
                sys.exit(1)
            os.utime(base)
            print(base / APP)
        case ["save", wanted, app, tree]:
            save(wanted, Path(app), Path(tree))
        case ["apply", app, tree]:
            apply(Path(app), Path(tree))
        case _:
            sys.exit(__doc__)


main(sys.argv[1:])
