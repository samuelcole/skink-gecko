#!/usr/bin/env bash
# Exercise scripts/overlay.py with a tiny stand-in app: no Firefox, a few seconds.
set -uo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fail=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: got '$3', want '$2'"; fail=1; fi; }

wt="$tmp/wt"
mkdir -p "$wt/scripts"
cp "$repo/scripts/overlay.py" "$wt/scripts/"
cp -R "$repo/src" "$repo/patches" "$repo/branding" "$repo/firefox.txt" "$repo/mozconfig" "$wt/"
export SKINK_BUILDS="$tmp/builds"
overlay() { python3 "$wt/scripts/overlay.py" "$@"; }

# What build-renderer.sh leaves in a tree, in miniature.
tree="$tmp/tree"
stage() {
  rm -rf "$tree"
  cp -R "$wt/src" "$tree"
  local skink="$tree/browser/base/content/skink"
  mkdir -p "$skink/ui/assets" "$skink/next/bundle"
  echo "$1" | tee "$skink/ui/index.html" "$skink/next/bundle/shell.js" "$skink/directCommand.mjs" \
    "$tree/browser/actors/SkinkServices.sys.mjs" "$tree/browser/actors/SkinkObserve.sys.mjs" >/dev/null
  echo "$1" >"$skink/ui/assets/chunk-$1.js"
}
# A stand-in for what Firefox's build packages from that tree.
full_build() {
  rm -rf "$1"
  python3 - "$tree" "$1" <<'PY'
import sys, zipfile
from pathlib import Path
tree, app = Path(sys.argv[1]), Path(sys.argv[2])
browser = app / "Contents/Resources/browser"
browser.mkdir(parents=True)
with zipfile.ZipFile(browser / "omni.ja", "w") as omni:
    omni.writestr("chrome.manifest", "firefox's own")
    omni.writestr("modules/PageActions.sys.mjs", "firefox's own")
    for f in sorted((tree / "browser/actors").glob("*.mjs")):
        omni.write(f, "actors/" + f.name)
    skink = tree / "browser/base/content/skink"
    for f in sorted(p for p in skink.rglob("*") if p.is_file()):
        omni.write(f, "chrome/browser/content/browser/skink/" + f.relative_to(skink).as_posix())
PY
}
contents() { python3 -c 'import sys, zipfile, hashlib
z = zipfile.ZipFile(sys.argv[1] + "/Contents/Resources/browser/omni.ja")
for n in sorted(z.namelist()): print(n, hashlib.sha256(z.read(n)).hexdigest())' "$1"; }

overlay find >/dev/null; check "no base to begin with" 1 $?

stage one; full_build "$tmp/one.app"
key=$(overlay key)
overlay save "$key" "$tmp/one.app" "$tree" 2>/dev/null; check "a finished app is kept" 0 $?
base=$(overlay find); check "and found again" "$SKINK_BUILDS/bases/$key/Skink Gecko.app" "$base"

# Change our own files: one actor, one window script, and a renamed bundle chunk.
echo "// changed" >>"$wt/src/browser/actors/SkinkUIHost.sys.mjs"
echo "// changed" >>"$wt/src/browser/base/content/skink/next/shell.mjs"
stage two; full_build "$tmp/two.app"
check "changing them needs no new base" "$base" "$(overlay find)"
cp -R "$base" "$tmp/swapped.app"
overlay apply "$tmp/swapped.app" "$tree"; check "they go in" 0 $?
check "the result is what a full build packages" "$(contents "$tmp/two.app")" "$(contents "$tmp/swapped.app")"

overlay save "$key" "$tmp/one.app" "$tree" 2>/dev/null; check "an app that doesn't match its source isn't kept" 1 $?

# Anything a base can't stand in for must need a new one.
needs_build() {
  overlay find >/dev/null; check "$1 needs a full build" 1 $?
}
changed() { cp "$wt/$2" "$tmp/saved"; echo "$3" >>"$wt/$2"; needs_build "$1"; cp "$tmp/saved" "$wt/$2"; }
changed "a patch to Firefox" "patches/skink.patch" "x"
changed "a new Firefox release" "firefox.txt" "# x"
changed "a build setting" "mozconfig" "# x"
changed "branding" "branding/pref/firefox-branding.js" "// x"
changed "skink.xhtml" "src/browser/base/content/skink/skink.xhtml" "x"
changed "a file packaged elsewhere" "src/browser/components/aiwindow/models/PageActions.sys.mjs" "// x"
echo x >"$wt/src/browser/actors/New.sys.mjs"; needs_build "a new file"; rm "$wt/src/browser/actors/New.sys.mjs"
check "with all of them undone, the base is back" "$base" "$(overlay find)"

[ "$fail" = 0 ] && echo "all passed"
exit "$fail"
