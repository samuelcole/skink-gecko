#!/usr/bin/env python3
"""Check the default no-admin install path in the patched Firefox source."""
import re
import sys
from pathlib import Path, PureWindowsPath


def main(tree):
    tree = Path(tree)
    branding = Path(__file__).resolve().parents[1] / "branding" / "branding.nsi"
    brand = re.search(r'^!define BrandFullName\s+"([^"]+)"', branding.read_text(), re.M)[1]
    data = PureWindowsPath(r"%LOCALAPPDATA%\Skink")
    expected = PureWindowsPath(r"%LOCALAPPDATA%\Programs\Skink")
    for file, dest in (
        ("toolkit/mozapps/installer/windows/nsis/common.nsh", "$INSTDIR"),
        ("browser/installer/windows/nsis/postupdate_helper.nsh", "$1"),
    ):
        source = (tree / file).read_text(encoding="utf-8")
        match = re.search(
            rf'^\s*\$\{{GetLocalAppDataFolder\}} (\$\w+)\s*\n'
            rf'(?:[ \t]*;[^\n]*\n)*[ \t]*StrCpy {re.escape(dest)} "\1\\([^"]+)"', source, re.M
        )
        if not match:
            raise SystemExit(f"FAIL {file}: missing local install path")
        install = PureWindowsPath("%LOCALAPPDATA%", match[2].replace("${BrandFullName}", brand))
        if data.is_relative_to(install) or install.is_relative_to(data):
            raise SystemExit(f"FAIL {file}: install path {install} overlaps agent data {data}")
        if install != expected:
            raise SystemExit(f"FAIL {file}: expected {expected}, got {install}")
        print(f"ok: {file}: {install}")


if __name__ == "__main__":
    main(sys.argv[1])
