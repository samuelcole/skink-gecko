"""Overlay only the two startup modules in a disposable build 31 copy."""
import sys
import zipfile
from pathlib import Path

app = Path(sys.argv[1])
archive = app / "browser" / "omni.ja"
new = archive.with_suffix(".new")
parent = "actors/SkinkUIParent.sys.mjs"
helper = "actors/SkinkSubprocess.sys.mjs"
code = Path(__file__).with_name("SkinkSubprocess.sys.mjs").read_bytes()
with zipfile.ZipFile(archive) as before, zipfile.ZipFile(new, "w", zipfile.ZIP_STORED) as after:
    assert before.namelist().count(parent) == 1 and helper not in before.namelist()
    for entry in before.infolist():
        data = before.read(entry)
        if entry.filename == parent:
            old = b'import { Subprocess } from "resource://gre/modules/Subprocess.sys.mjs";'
            assert data.count(old) == 1 and data.count(b"await Subprocess.call({") == 1
            data = data.replace(old, b'import { startWithDiscardedStderr } from "resource:///actors/SkinkSubprocess.sys.mjs";')
            data = data.replace(b"await Subprocess.call({", b"await startWithDiscardedStderr({")
        after.writestr(entry, data, compress_type=zipfile.ZIP_STORED)
    after.writestr(helper, code)
with zipfile.ZipFile(archive) as before, zipfile.ZipFile(new) as after:
    assert set(after.namelist()) - set(before.namelist()) == {helper}
    assert set(before.namelist()) <= set(after.namelist())
    assert [name for name in before.namelist() if before.getinfo(name).CRC != after.getinfo(name).CRC] == [parent]
    assert after.read(helper) == code
new.replace(archive)
