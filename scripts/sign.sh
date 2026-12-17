#!/usr/bin/env bash
# Sign dist/Skink Gecko.app with a Developer ID, notarize it, staple it, and zip it.
# Needs: SIGNING_IDENTITY, APPLE_ID, APPLE_ID_PASSWORD (app-specific), APPLE_TEAM_ID.
# The restricted entitlements (passkeys) are left out until Apple grants them to this app.
set -euo pipefail
cd "$(dirname "$0")/.."
app="$PWD/dist/Skink Gecko.app"
# Firefox's signing list doesn't cover Skink's agent: sign it first, with the hardened runtime, then the app around it.
codesign --force --options runtime --timestamp --entitlements scripts/goose-entitlements.plist -s "$SIGNING_IDENTITY" "$app/Contents/Resources/bin/skink"
codesign --force --options runtime --timestamp -s "$SIGNING_IDENTITY" "$app/Contents/Resources/skink-memory-runtime/bin/uv"
(cd firefox && ./mach macos-sign -v -a "$app" -s "$SIGNING_IDENTITY" -e production-without-restricted -c release)
ditto -c -k --keepParent "$app" dist/notarize.zip
xcrun notarytool submit dist/notarize.zip --apple-id "$APPLE_ID" --password "$APPLE_ID_PASSWORD" --team-id "$APPLE_TEAM_ID" --wait --timeout 1h
rm dist/notarize.zip
xcrun stapler staple "$app"
ditto -c -k --sequesterRsrc --keepParent "$app" "dist/Skink-Gecko.zip"
