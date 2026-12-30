#!/usr/bin/env bash
# Turn the Windows build in dist/skink into dist/skink-gecko-<version>+<N>-setup.exe.
# This is what Firefox's `mach repackage installer` does, without needing the Firefox tree:
# a self-extracting archive that runs setup.exe on the app in its core folder.
# scripts/build.sh leaves setup.exe and the self-extractor in dist/installer.
# N is SKINK_BUILD_NUMBER (default: the commit count).
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(sed -n 's/^Version=//p' dist/skink/application.ini | head -1 | tr -d '\r')
[[ $version =~ ^[0-9][0-9.]*$ ]] || { echo "Unexpected app version '$version'" >&2; exit 1; }
build=${SKINK_BUILD_NUMBER:-$(git rev-list --count HEAD)}
[[ $build =~ ^[0-9]+$ ]]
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
scripts/check.sh "$root/app/core"
(cd "$root/app" && 7z a -r -t7z ../app.7z -mx -m0=BCJ2 -m1=LZMA:d25 -m2=LZMA:d19 -m3=LZMA:d19 -mb0:1 -mb0s1:2 -mb0s2:3 >/dev/null)
out="dist/skink-gecko-$version+$build-setup.exe"
cat dist/installer/7zSD.Win32.sfx branding/installer.tag "$root/app.7z" > "$out"
echo "$out"
