#!/usr/bin/env bash
# Turn the Windows build in dist/skink into dist/skink-<version>+<N>-setup.exe.
# This is what Firefox's `mach repackage installer` does, without needing the Firefox tree:
# a self-extracting archive that runs setup.exe on the app in its core folder.
# scripts/build.sh leaves setup.exe and the self-extractor in dist/installer.
# N is SKINK_BUILD_NUMBER (default: the commit count).
# Set SKINK_WINDOWS_CHECK_DIR to a new path to keep the staged app for a separate check.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(sed -n 's/^Version=//p' dist/skink/application.ini | head -1 | tr -d '\r')
[[ $version =~ ^[0-9][0-9.]*$ ]] || { echo "Unexpected app version '$version'" >&2; exit 1; }
build=${SKINK_BUILD_NUMBER:-$(git rev-list --count HEAD)}
[[ $build =~ ^[1-9][0-9]*$ ]]
test -f dist/skink/bin/skink-agent.exe
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mkdir "$root/app"
cp -a dist/skink "$root/app/core"
cp dist/installer/setup.exe "$root/app/"
# The browser needs its own app-local CRT. Use the agent's exact DLLs so the
# launcher only prefers a system msvcp140 at least as new as the agent's copy.
# List everything added after Firefox packaged the app for upgrade and removal.
(cd "$root/app/core" && {
  for dll in msvcp140.dll msvcp140_1.dll vcruntime140.dll vcruntime140_1.dll; do
    cp "bin/$dll" "$dll"
    printf 'remove "%s"\n' "$dll"
  done
  if [ -f skink-memory.json ]; then echo 'remove "skink-memory.json"'; fi
  find bin -type f | sed 's/.*/remove "&"/'
  find bin -depth -type d | sed 's|.*|rmdir "&/"|'
} >> precomplete)
# This script also runs during signing. Inspect the payload without launching it.
python3 scripts/check-dlls.py "$root/app/core"
python3 scripts/check-dlls.py "$root/app/core/bin"
(cd "$root/app" && 7z a -r -t7z ../app.7z -mx -m0=BCJ2 -m1=LZMA:d25 -m2=LZMA:d19 -m3=LZMA:d19 -mb0:1 -mb0s1:2 -mb0s2:3 >/dev/null)
out="dist/skink-$version+$build-setup.exe"
# Brand the standalone stub, not the already bundled or signed installer.
icon=branding/firefox.ico
python3 scripts/windows-installer-icon.py "$icon" dist/installer/7zSD.Win32.sfx "$version+$build" --output "$root/skink.sfx"
cat "$root/skink.sfx" branding/installer.tag "$root/app.7z" > "$out"
python3 scripts/windows-installer-icon.py "$icon" "$out" "$version+$build"
if [ -n "${SKINK_WINDOWS_CHECK_DIR:-}" ]; then
  test ! -e "$SKINK_WINDOWS_CHECK_DIR"
  mv "$root/app/core" "$SKINK_WINDOWS_CHECK_DIR"
fi
echo "$out"
