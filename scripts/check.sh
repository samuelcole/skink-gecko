#!/usr/bin/env bash
# Check a built app: its identity, that its data stays apart from Firefox's, and (with --signed) that macOS accepts it.
#   scripts/check.sh "<path>/Skink Gecko.app" [--signed]
set -uo pipefail
app="$1"; signed="${2:-}"
fail=0
expect() { if [ "$2" = "$3" ]; then echo "ok   $1: $2"; else echo "FAIL $1: got '$2', want '$3'"; fail=1; fi; }
plist() { /usr/libexec/PlistBuddy -c "Print $1" "$app/Contents/Info.plist" 2>/dev/null; }
ini() { sed -n "s/^$1=//p" "$app/Contents/Resources/application.ini" 2>/dev/null | head -1; }
expect "bundle ID" "$(plist CFBundleIdentifier)" "io.github.samuelcole.skink-gecko"
expect "executable" "$(plist CFBundleExecutable)" "skink"
expect "name" "$(plist CFBundleName)" "Skink Gecko"
expect "data folder" "$(ini Profile)" "Skink Gecko"
expect "single-instance name" "$(ini RemotingName)" "skink-default"
# The data folder and single-instance name are compiled into the binary too; it must not carry Firefox's.
if strings "$app/Contents/MacOS/skink" 2>/dev/null | grep -qx "Skink Gecko"; then echo "ok   binary carries the Skink data folder"; else echo "FAIL binary doesn't carry the Skink data folder"; fail=1; fi
# Fluent needs every file a window links: one missing file leaves every string in the window blank, Firefox's too.
res="$app/Contents/Resources"
links=$(unzip -p "$res/browser/omni.ja" chrome/browser/content/browser/skink/skink.xhtml 2>/dev/null | sed -n 's/.*rel="localization" href="\([^"]*\)".*/\1/p')
[ -n "$links" ] || { echo "FAIL found no localization links in skink.xhtml"; fail=1; }
# An exact name match, and awk reads all of unzip's output: exiting early would kill unzip, and pipefail would count that as missing.
has() { unzip -l "$1" "$2" 2>/dev/null | awk -v n="$2" '$4 == n { found = 1 } END { exit !found }'; }
for f in $links; do
  if has "$res/browser/omni.ja" "localization/en-US/$f" || has "$res/omni.ja" "localization/en-US/$f"; then
    echo "ok   packaged $f"
  else
    echo "FAIL skink.xhtml links $f, which isn't packaged"; fail=1
  fi
done
# Skink's agent ships in the app; nothing outside it is needed.
agent="$res/bin/skink-agent"
if [ -e "$res/bin/skink" ]; then echo "FAIL unexpected Goose executable"; fail=1; fi
if v=$("$agent" --version 2>/dev/null); then
  expect "agent version" "$v" "skink-agent 0.2.0"
else
  echo "FAIL missing or broken skink-agent"; fail=1
fi
if unzip -p "$res/browser/omni.ja" chrome/browser/content/browser/skink/ui/index.html | grep 'id="root"' >/dev/null; then echo "ok   React renderer"; else echo "FAIL missing React renderer"; fail=1; fi
for asset in actors/SkinkObserve.sys.mjs actors/SkinkServices.sys.mjs chrome/browser/content/browser/skink/ui/audio-capture-worklet.js; do
  if has "$res/browser/omni.ja" "$asset"; then
    echo "ok   packaged $asset"
  else
    echo "FAIL missing $asset"
    fail=1
  fi
done
if [ "$signed" = "--signed" ]; then
  if ! python3 - "$res/skink-memory.json" "$(dirname "$app")/Skink-Memory.zip" <<'PY'
import hashlib, json, sys
with open(sys.argv[1]) as manifest, open(sys.argv[2], "rb") as archive:
    metadata = json.load(manifest)
    digest = hashlib.sha256()
    for chunk in iter(lambda: archive.read(1024 * 1024), b""):
        digest.update(chunk)
    if not metadata["build"].isdigit() or digest.hexdigest() != metadata["sha256"]:
        raise SystemExit("Memory archive does not match this build")
PY
  then echo "FAIL memory archive"; fail=1; fi
  if codesign --verify --strict "$agent"; then echo "ok   signed agent"; else echo "FAIL unsigned agent"; fail=1; fi
  if codesign --verify --deep --strict "$app" 2>&1; then echo "ok   codesign"; else echo "FAIL codesign"; fail=1; fi
  src=$(spctl --assess --type execute -vv "$app" 2>&1 | sed -n 's/^source=//p')
  expect "Gatekeeper" "$src" "Notarized Developer ID"
  if xcrun stapler validate "$app" >/dev/null 2>&1; then echo "ok   stapled"; else echo "FAIL not stapled"; fail=1; fi
fi
exit $fail
