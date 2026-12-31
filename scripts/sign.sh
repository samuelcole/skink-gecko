#!/usr/bin/env bash
# Sign dist/Skink Gecko.app with a Developer ID, notarize it, staple it, and zip it twice:
# Skink.zip holds it as Skink.app, for people to download, and Skink-Gecko.zip as
# "Skink Gecko.app", the name installed copies look for in an update. A signature doesn't cover that name.
# Needs SKINK_SIGNING_IDENTITY (a Developer ID Application certificate in the
# keychain) and an App Store Connect API key for notarization: SKINK_NOTARY_KEY
# (the .p8 file's path), SKINK_NOTARY_KEY_ID and SKINK_NOTARY_ISSUER.
# scripts/release.sh checks them.
# The restricted entitlements (passkeys) are left out until Apple grants them to this app.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${SKINK_SIGNING_IDENTITY:?}" "${SKINK_NOTARY_KEY:?}" "${SKINK_NOTARY_KEY_ID:?}" "${SKINK_NOTARY_ISSUER:?}"
app="$PWD/dist/Skink Gecko.app"
# mach's signing command runs in a Firefox tree: SKINK_FIREFOX_DIR, ./firefox, or the shared tools tree.
# mach logs its whole environment, and only notarytool below needs the notary credentials.
sign=(env -u SKINK_NOTARY_KEY -u SKINK_NOTARY_KEY_ID -u SKINK_NOTARY_ISSUER ./mach macos-sign -v -a "$app" -s "$SKINK_SIGNING_IDENTITY" -e production-without-restricted -c release)
if [ -n "${SKINK_FIREFOX_DIR:-}" ]; then
  (cd "$SKINK_FIREFOX_DIR" && "${sign[@]}")
elif [ -d firefox/.git ]; then
  (cd firefox && "${sign[@]}")
else
  scripts/slot.sh tool -- "${sign[@]}"
fi
codesign --verify --strict "$app/Contents/Resources/bin/skink-agent"
# Reject missing or incorrectly signed speech code before sending anything to notarization.
python3 scripts/check-macos.py --signed "$app"
ditto -c -k --keepParent "$app" dist/notarize.zip
xcrun notarytool submit dist/notarize.zip --key "$SKINK_NOTARY_KEY" --key-id "$SKINK_NOTARY_KEY_ID" --issuer "$SKINK_NOTARY_ISSUER" --wait --timeout 1h
rm dist/notarize.zip
xcrun stapler staple "$app"
ditto -c -k --sequesterRsrc --keepParent "$app" "dist/Skink-Gecko.zip"
named=$(mktemp -d "$PWD/dist/named.XXXXXX")
trap 'rm -rf "$named"' EXIT
cp -cR "$app" "$named/Skink.app"
ditto -c -k --sequesterRsrc --keepParent "$named/Skink.app" "dist/Skink.zip"
