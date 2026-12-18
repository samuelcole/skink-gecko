#!/usr/bin/env bash
# Full build, then package. The packaged app lands in dist/Skink Gecko.app (unsigned).
set -euo pipefail
cd "$(dirname "$0")/.."
scripts/build-renderer.sh
export MOZCONFIG="$PWD/mozconfig"
(cd firefox && ./mach build && ./mach package)
dmg=$(ls firefox/obj-skink/dist/skink-*.dmg)
rm -rf dist && mkdir dist
mnt=$(mktemp -d)
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$mnt" "$dmg"
ditto "$mnt/Skink Gecko.app" "dist/Skink Gecko.app"
hdiutil detach -quiet "$mnt"
scripts/build-agent.sh "dist/Skink Gecko.app/Contents/Resources/bin"
if [[ -n "${SKINK_PARAKEET_MODEL:-}" ]]; then
  scripts/build-voice.sh "dist/Skink Gecko.app/Contents/Resources/bin"
fi
echo "dist/Skink Gecko.app"
