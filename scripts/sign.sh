#!/usr/bin/env bash
# Sign dist/Skink Gecko.app with a Developer ID, notarize it, staple it, and zip it.
# Needs SKINK_SIGNING_IDENTITY (a Developer ID Application certificate in the
# keychain) and SKINK_NOTARY_PROFILE (credentials saved with
# `xcrun notarytool store-credentials`). scripts/release.sh sets both.
# The restricted entitlements (passkeys) are left out until Apple grants them to this app.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${SKINK_SIGNING_IDENTITY:?}" "${SKINK_NOTARY_PROFILE:?}"
app="$PWD/dist/Skink Gecko.app"
# mach's signing command runs in a Firefox tree: SKINK_FIREFOX_DIR, ./firefox, or a build slot.
sign=(./mach macos-sign -v -a "$app" -s "$SKINK_SIGNING_IDENTITY" -e production-without-restricted -c release)
if [ -n "${SKINK_FIREFOX_DIR:-}" ]; then
  (cd "$SKINK_FIREFOX_DIR" && "${sign[@]}")
elif [ -d firefox/.git ]; then
  (cd firefox && "${sign[@]}")
else
  scripts/slot.sh run -- "${sign[@]}"
fi
codesign --verify --strict "$app/Contents/Resources/bin/skink-agent"
ditto -c -k --keepParent "$app" dist/notarize.zip
xcrun notarytool submit dist/notarize.zip --keychain-profile "$SKINK_NOTARY_PROFILE" --wait --timeout 1h
rm dist/notarize.zip
xcrun stapler staple "$app"
ditto -c -k --sequesterRsrc --keepParent "$app" "dist/Skink-Gecko.zip"
