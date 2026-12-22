#!/usr/bin/env bash
# Build, then package. The packaged app lands in dist/Skink Gecko.app (unsigned),
# or dist/skink on Linux and Windows.
#
# The Firefox tree is SKINK_FIREFOX_DIR if set, else ./firefox if it exists
# (after scripts/fetch.sh and scripts/apply.sh), else a shared build slot
# (scripts/slot.sh), synced from this worktree first.
#
#   scripts/build.sh            full build (incremental once the tree has built)
#   scripts/build.sh --faster   `mach build faster`, for changes to front-end
#                               files only; a full build when the tree has
#                               never been built
set -euo pipefail
cd "$(dirname "$0")/.."
faster=
[ "${1:-}" = "--faster" ] && faster=1

if [ -n "${SKINK_FIREFOX_DIR:-}" ]; then
  ff=$SKINK_FIREFOX_DIR
elif [ -d firefox/.git ]; then
  ff=$PWD/firefox
else
  exec scripts/slot.sh run -- "$PWD/scripts/build.sh" "$@"
fi

export SKINK_FIREFOX_DIR="$ff"
scripts/build-renderer.sh
export MOZCONFIG="$PWD/mozconfig"

# In a slot, scripts/slot.sh already runs this script at low priority, with
# capped jobs and a stripped environment.
mach() { (cd "$ff" && ./mach "$@"); }
# mach ignores MOZ_PARALLEL_BUILD in the environment (it reads that name only
# from a mozconfig), so pass slot.sh's cap as -j. 0 is mach's own default.
jobs=${MOZ_PARALLEL_BUILD:-0}

if [ -n "$faster" ] && [ -f "$ff/obj-skink/config.status" ]; then
  mach build -j "$jobs" faster
else
  mach build -j "$jobs"
fi
mach package
rm -rf dist && mkdir dist
if [[ $(uname) == Linux ]]; then
  tar -xf "$(ls "$ff"/obj-skink/dist/skink-*.tar.*)" -C dist
  scripts/build-agent.sh dist/skink/bin
  echo dist/skink
  exit
fi
if [[ $(uname) == MINGW* || $(uname) == MSYS* ]]; then
  # Git's bash has no unzip; Windows' own tar reads zips.
  "$SYSTEMROOT/System32/tar.exe" -xf "$(ls "$ff"/obj-skink/dist/skink-*.win64.zip)" -C dist
  # No agent yet: it needs Visual Studio's environment, which would change what Firefox's
  # configure finds. Run scripts/build-agent.sh dist/skink/bin from a developer prompt.
  mach build browser/installer/windows/instgen/setup.exe
  mkdir dist/installer
  cp "$ff/obj-skink/browser/installer/windows/instgen/setup.exe" "$ff/other-licenses/7zstub/firefox/7zSD.Win32.sfx" dist/installer/
  echo dist/skink
  exit
fi
dmg=$(ls "$ff"/obj-skink/dist/skink-*.dmg)
mnt=$(mktemp -d)
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$mnt" "$dmg"
ditto "$mnt/Skink Gecko.app" "dist/Skink Gecko.app"
hdiutil detach -quiet "$mnt"
scripts/build-agent.sh "dist/Skink Gecko.app/Contents/Resources/bin"
if [[ -n "${SKINK_PARAKEET_MODEL:-}" ]]; then
  scripts/build-voice.sh "dist/Skink Gecko.app/Contents/Resources/bin"
fi
echo "dist/Skink Gecko.app"
