#!/usr/bin/env bash
# Full build, then package. The packaged app lands in dist/Skink Gecko.app (unsigned).
set -euo pipefail
cd "$(dirname "$0")/.."
export MOZCONFIG="$PWD/mozconfig"
(cd firefox && ./mach build && ./mach package)
dmg=$(ls firefox/obj-skink/dist/skink-*.dmg)
rm -rf dist && mkdir dist
mnt=$(mktemp -d)
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$mnt" "$dmg"
ditto "$mnt/Skink Gecko.app" "dist/Skink Gecko.app"
hdiutil detach -quiet "$mnt"
echo "dist/Skink Gecko.app"
