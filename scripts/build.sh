#!/usr/bin/env bash
# Full build, then package. The packaged app lands in dist/Skink Gecko.app (unsigned).
set -euo pipefail
cd "$(dirname "$0")/.."
scripts/build-renderer.sh
(cd goose/ui/desktop && node scripts/prepare-memory-runtime.mjs)
export MOZCONFIG="$PWD/mozconfig"
(cd firefox && ./mach build && ./mach package)
dmg=$(ls firefox/obj-skink/dist/skink-*.dmg)
rm -rf dist && mkdir dist
mnt=$(mktemp -d)
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$mnt" "$dmg"
ditto "$mnt/Skink Gecko.app" "dist/Skink Gecko.app"
hdiutil detach -quiet "$mnt"
# Skink's agent ships inside the app (scripts/fetch-goose.sh and build-goose.sh first).
goose=${CARGO_TARGET_DIR:-goose/target}/release/skink
[ -x "$goose" ] || { echo "no $goose: run scripts/fetch-goose.sh and scripts/build-goose.sh" >&2; exit 1; }
mkdir -p "dist/Skink Gecko.app/Contents/Resources/bin"
cp "$goose" "dist/Skink Gecko.app/Contents/Resources/bin/skink"
ditto goose/ui/desktop/src/skink-memory-runtime "dist/Skink Gecko.app/Contents/Resources/skink-memory-runtime"
echo "dist/Skink Gecko.app"
