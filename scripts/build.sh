#!/usr/bin/env bash
# Build, then package. The packaged app lands in dist/Skink Gecko.app (unsigned).
#
# The Firefox tree is SKINK_FIREFOX_DIR if set, else ./firefox if it exists
# (CI, after scripts/fetch.sh and scripts/apply.sh), else a shared build slot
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

# In a shared slot, run mach as AGENTS.md asks: low priority, capped jobs, and
# a stripped environment, because mach's logs record the whole environment.
mach() {
  if [ -n "${SKINK_SLOT:-}" ]; then
    local keep=(HOME="$HOME" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" USER="${USER:-}" LANG="${LANG:-en_US.UTF-8}"
      MOZCONFIG="$MOZCONFIG" MOZ_PARALLEL_BUILD="${MOZ_PARALLEL_BUILD:-6}" CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-6}")
    [ -n "${MOZBUILD_STATE_PATH:-}" ] && keep+=(MOZBUILD_STATE_PATH="$MOZBUILD_STATE_PATH")
    [ -n "${SKINK_MACOS_SDK:-}" ] && keep+=(SKINK_MACOS_SDK="$SKINK_MACOS_SDK")
    (cd "$ff" && nice -n 15 env -i "${keep[@]}" ./mach "$@")
  else
    (cd "$ff" && ./mach "$@")
  fi
}

if [ -n "$faster" ] && [ -f "$ff/obj-skink/config.status" ]; then
  mach build faster
else
  mach build
fi
mach package
dmg=$(ls "$ff"/obj-skink/dist/skink-*.dmg)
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
