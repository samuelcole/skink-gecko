"""Gives the older Linux package the page tools of Release 6, for the trial only."""
import os
import subprocess
import sys
import zipfile

jar = sys.argv[1]
names = ["SkinkPageChild", "SkinkOutline", "SkinkAct", "SkinkSearchChild"]
new = {f"actors/{n}.sys.mjs": subprocess.run(["git", "show", f"build-6:src/browser/actors/{n}.sys.mjs"], check=True, capture_output=True).stdout for n in names}
with zipfile.ZipFile(jar) as old, zipfile.ZipFile(jar + ".new", "w", zipfile.ZIP_STORED) as out:
    assert "actors/SkinkPageChild.sys.mjs" in old.namelist()
    for name in old.namelist():
        if name not in new:
            out.writestr(name, old.read(name))
    for name, data in new.items():
        out.writestr(name, data)
os.replace(jar + ".new", jar)
