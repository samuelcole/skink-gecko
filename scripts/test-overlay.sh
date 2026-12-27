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
export SKINK_SLOT_ROOT="$tmp/builds"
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
        # Firefox's build changes these two on the way in.
        made = b"built from " if f.name in ("skink.xhtml", "shell.xhtml") else b""
        omni.writestr("chrome/browser/content/browser/skink/" + f.relative_to(skink).as_posix(), made + f.read_bytes())
PY
}
contents() { python3 -c 'import sys, zipfile, hashlib
z = zipfile.ZipFile(sys.argv[1] + "/Contents/Resources/browser/omni.ja")
for n in sorted(z.namelist()): print(n, hashlib.sha256(z.read(n)).hexdigest())' "$1"; }

overlay find >/dev/null; check "no base to begin with" 1 $?

stage one; full_build "$tmp/one.app"
key=$(overlay key)
overlay save "$key" "$tmp/one.app" "$tree" 2>/dev/null; check "a finished app is kept" 0 $?
base=$(overlay find); check "and found again" "$SKINK_SLOT_ROOT/bases/$key/Skink Gecko.app" "$base"

# Change our own files: one actor, one window script, and a renamed bundle chunk.
echo "// changed" >>"$wt/src/browser/actors/SkinkUIHost.sys.mjs"
echo "// changed" >>"$wt/src/browser/base/content/skink/next/shell.mjs"
stage two; full_build "$tmp/two.app"
check "changing them needs no new base" "$base" "$(overlay find)"
cp -R "$base" "$tmp/swapped.app"
overlay apply "$tmp/swapped.app" "$tree"; check "they go in" 0 $?
check "the result is what a full build packages" "$(contents "$tmp/two.app")" "$(contents "$tmp/swapped.app")"

overlay save "$key" "$tmp/one.app" "$tree" 2>/dev/null; check "an app that doesn't match its source isn't kept" 1 $?

cp -R "$tmp/one.app" "$tmp/cut.app"
python3 - "$tmp/one.app" "$tmp/cut.app" <<'PY'
import sys, zipfile
old, new = (zipfile.ZipFile(app + "/Contents/Resources/browser/omni.ja", mode) for app, mode in zip(sys.argv[1:], "rw"))
with old, new:
    for n in old.namelist():
        new.writestr(n, old.read(n)[:500] if n.endswith("next/shell.xhtml") else old.read(n))
PY
rm -rf "$SKINK_SLOT_ROOT/bases"; mv "$tmp/tree" "$tmp/tree-two"
cp -R "$wt/src" "$tmp/src-two"; cp -R "$repo/src/." "$wt/src/"; stage one
overlay save "$key" "$tmp/cut.app" "$tree" 2>/dev/null; check "nor is one with a window file cut off" 1 $?
overlay save "$key" "$tmp/one.app" "$tree" 2>/dev/null; check "the whole one is" 0 $?
rm -rf "$wt/src" "$tree"; mv "$tmp/src-two" "$wt/src"; mv "$tmp/tree-two" "$tree"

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
changed "the new UI's shell.xhtml" "src/browser/base/content/skink/next/shell.xhtml" "x"
changed "a file packaged elsewhere" "src/browser/components/aiwindow/models/PageActions.sys.mjs" "// x"
echo x >"$wt/src/browser/actors/New.sys.mjs"; needs_build "a new file"; rm "$wt/src/browser/actors/New.sys.mjs"
check "with all of them undone, the base is back" "$base" "$(overlay find)"

SKINK_MACOS_SDK=/other overlay find >/dev/null; check "another SDK needs a full build" 1 $?

# build.sh itself, with stand-ins for the slow steps.
cp "$repo/scripts/build.sh" "$wt/scripts/"
script() { printf '#!/usr/bin/env bash\n%s\n' "$2" >"$wt/scripts/$1"; chmod +x "$wt/scripts/$1"; }
script slot.sh 'echo "went to a slot"'
script build-agent.sh 'if [ "$1" = --resolve-source ]; then
  printf "%s\n" "$PWD/agent"
else
  [ "${SKINK_AGENT_SOURCE:-}" = "$PWD/agent" ] || exit 1
  mkdir -p "$1" && echo agent >"$1/skink-agent"
fi'
renderer='cp -R "$TREE/." "$SKINK_FIREFOX_DIR/"'
script build-renderer.sh "$renderer"
stage three; full_build "$tmp/three.app"
faster() { env -u SKINK_FIREFOX_DIR -u SKINK_SLOT TREE="$tree" "$wt/scripts/build.sh" --faster 2>/dev/null; }
if [ "$(uname)" = Darwin ]; then
  check "build.sh --faster uses the base" "dist/Skink Gecko.app" "$(faster)"
  check "and packages this worktree's files" "$(contents "$tmp/three.app")" "$(contents "$wt/dist/Skink Gecko.app")"
  script build-renderer.sh "$renderer; echo '# x' >>\"$wt/mozconfig\""
  faster >/dev/null; check "a setting changed during the build fails it" 1 $?
  check "the next build goes to a slot" "went to a slot" "$(faster)"

  # In a slot, --faster still compiles, and only an app whose key was noted is kept.
  script build-renderer.sh ":"
  slot="$tmp/slot"
  mkdir -p "$slot/firefox/obj-skink/dist" "$tmp/bin"
  cp -R "$tree/." "$slot/firefox/"
  touch "$slot/firefox/obj-skink/config.status" "$slot/firefox/obj-skink/dist/skink-1.dmg"
  printf '#!/usr/bin/env bash\necho "$@" >>"%s/mach.log"\n' "$tmp" >"$slot/firefox/mach"
  printf '#!/usr/bin/env bash\n[ "$1" = attach ] || exit 0\ncp -R "%s" "${@: -2:1}/Skink Gecko.app"\n' "$tmp/three.app" >"$tmp/bin/hdiutil"
  chmod +x "$slot/firefox/mach" "$tmp/bin/hdiutil"
  in_slot() { PATH="$tmp/bin:$PATH" SKINK_SLOT="$slot" SKINK_FIREFOX_DIR="$slot/firefox" "$wt/scripts/build.sh" --faster >/dev/null 2>&1; }
  in_slot; check "a slot build works" 0 $?
  check "with --faster it still compiles" "build -j 0" "$(head -1 "$tmp/mach.log")"
  overlay find >/dev/null; check "without a noted key the app isn't kept" 1 $?
  overlay key >"$slot/base-key"
  in_slot; overlay find >/dev/null; check "with one it is" 0 $?
fi

[ "$fail" = 0 ] && echo "all passed"
exit "$fail"
