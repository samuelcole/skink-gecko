#!/usr/bin/env bash
# Build, then package. The packaged app lands in dist/Skink Gecko.app (unsigned),
# or dist/skink on Linux.
#
# The Firefox tree is SKINK_FIREFOX_DIR if set, else ./firefox if it exists
# (after scripts/fetch.sh and scripts/apply.sh), else a shared build slot
# (scripts/slot.sh), synced from this worktree first.
#
#   scripts/build.sh            full build (incremental once the tree has built)
#   scripts/build.sh --faster   for changes to front-end files only. If a
#                               finished app that differs from this worktree
#                               only in Skink's own files is on hand, put the
#                               files into a copy of it: no Firefox tree, no
#                               slot, no waiting (scripts/overlay.py). If not,
#                               `mach build faster` in a slot, or a full build
#                               when that tree has never been built
set -euo pipefail
cd "$(dirname "$0")/.."
faster=
[ "${1:-}" = "--faster" ] && faster=1

if [ -n "${SKINK_FIREFOX_DIR:-}" ]; then
  ff=$SKINK_FIREFOX_DIR
elif [ -d firefox/.git ]; then
  ff=$PWD/firefox
elif [ -n "$faster" ] && [ "$(uname)" = Darwin ] && base=$(python3 scripts/overlay.py find); then
  echo "build.sh: using a finished app, without a build slot: $base" >&2
  renice -n 15 $$ >/dev/null
  stage=$(mktemp -d)
  trap 'rm -rf "$stage"' EXIT
  # Copied before the slow steps, so that another session's save can't delete it meanwhile.
  cp -cR "$base" "$stage/Skink Gecko.app"
  cp -R src "$stage/tree"
  SKINK_FIREFOX_DIR="$stage/tree" scripts/build-renderer.sh
  python3 scripts/overlay.py apply "$stage/Skink Gecko.app" "$stage/tree"
  rm -rf dist && mkdir dist
  mv "$stage/Skink Gecko.app" dist/
  SKINK_SHARED_AGENT=1 scripts/build-agent.sh "dist/Skink Gecko.app/Contents/Resources/bin"
  if [[ -n "${SKINK_PARAKEET_MODEL:-}" ]]; then
    scripts/build-voice.sh "dist/Skink Gecko.app/Contents/Resources/bin"
  fi
  echo "dist/Skink Gecko.app"
  exit
else
  exec scripts/slot.sh run -- "$PWD/scripts/build.sh" "$@"
fi

export SKINK_FIREFOX_DIR="$ff"
# What this app can stand in for later, noted before the build reads the files.
base_key=$(python3 scripts/overlay.py key)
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
dmg=$(ls "$ff"/obj-skink/dist/skink-*.dmg)
mnt=$(mktemp -d)
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$mnt" "$dmg"
ditto "$mnt/Skink Gecko.app" "dist/Skink Gecko.app"
hdiutil detach -quiet "$mnt"
# Keep it for later --faster builds. The app is good either way.
python3 scripts/overlay.py save "$base_key" "dist/Skink Gecko.app" "$ff" || true
scripts/build-agent.sh "dist/Skink Gecko.app/Contents/Resources/bin"
if [[ -n "${SKINK_PARAKEET_MODEL:-}" ]]; then
  scripts/build-voice.sh "dist/Skink Gecko.app/Contents/Resources/bin"
fi
echo "dist/Skink Gecko.app"
