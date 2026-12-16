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
if [ "$signed" = "--signed" ]; then
  if codesign --verify --deep --strict "$app" 2>&1; then echo "ok   codesign"; else echo "FAIL codesign"; fail=1; fi
  src=$(spctl --assess --type execute -vv "$app" 2>&1 | sed -n 's/^source=//p')
  expect "Gatekeeper" "$src" "Notarized Developer ID"
  if xcrun stapler validate "$app" >/dev/null 2>&1; then echo "ok   stapled"; else echo "FAIL not stapled"; fail=1; fi
fi
exit $fail
