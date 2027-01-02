#!/usr/bin/env bash
# Build, then package. The packaged app lands in dist/Skink Gecko.app (unsigned),
# or dist/skink on Linux and Windows.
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
#                               the same as without --faster. In ./firefox or
#                               SKINK_FIREFOX_DIR it's `mach build faster`,
#                               which compiles nothing: a patch to Firefox's
#                               compiled code needs a full build
set -euo pipefail
cd "$(dirname "$0")/.."
faster=
[ "${1:-}" = "--faster" ] && faster=1

# One build at a time in a worktree: they share dist/, goose/ and ui/.
if [ "$(uname)" = Darwin ] && [ -z "${SKINK_FIREFOX_DIR:-}${SKINK_BUILD_LOCKED:-}" ]; then
  mkdir -p .agent-build
  lockf -k -s -t 0 .agent-build/build.lock true || echo "build.sh: waiting for another build in this worktree" >&2
  SKINK_BUILD_LOCKED=1 exec lockf -k .agent-build/build.lock "$PWD/scripts/build.sh" "$@"
fi

# Speech files go in only when asked for: SKINK_VOICE=1, on a Mac. Check them
# before using a build slot or copying a packaged app.
voice=
if [ "$(uname)" = Darwin ] && [ "${SKINK_VOICE:-}" = 1 ]; then voice=1; fi
if [ -n "$voice" ]; then scripts/build-voice.sh --prepare; fi

# Check the agent pin before touching a Firefox tree or copying a packaged app.
# Windows builds the agent separately from a Visual Studio developer prompt.
case "$(uname)" in
  MINGW* | MSYS*) ;;
  *)
    SKINK_AGENT_SOURCE=$(scripts/build-agent.sh --resolve-source)
    export SKINK_AGENT_SOURCE
    ;;
esac

# Copy a finished app that fits this worktree to $stage, or fail. Copied before
# the slow steps, so that another session's save can't delete it meanwhile.
take_base() {
  local base
  base_key=$(python3 scripts/overlay.py key) || return 1
  base=$(python3 scripts/overlay.py find) || return 1
  stage=$(mktemp -d) || return 1
  trap 'rm -rf "$stage"' EXIT
  cp -cR "$base" "$stage/Skink Gecko.app" || { rm -rf "$stage"; return 1; }
  echo "build.sh: using a finished app, without a build slot: $base" >&2
}

if [ -n "${SKINK_FIREFOX_DIR:-}" ]; then
  ff=$SKINK_FIREFOX_DIR
elif [ -d firefox/.git ]; then
  ff=$PWD/firefox
elif [ -n "$faster" ] && [ "$(uname)" = Darwin ] && take_base; then
  renice -n 15 $$ >/dev/null
  cp -R src "$stage/tree"
  SKINK_FIREFOX_DIR="$stage/tree" scripts/build-renderer.sh
  python3 scripts/overlay.py apply "$stage/Skink Gecko.app" "$stage/tree"
  if [ "$(python3 scripts/overlay.py key)" != "$base_key" ]; then
    echo "build.sh: files that need a full build changed during this one; run it again" >&2
    exit 1
  fi
  rm -rf dist && mkdir dist
  mv "$stage/Skink Gecko.app" dist/
  scripts/build-agent.sh "dist/Skink Gecko.app/Contents/Resources/bin" --shared
  if [ -n "$voice" ]; then scripts/build-voice.sh "dist/Skink Gecko.app/Contents/Resources/bin"; fi
  echo "dist/Skink Gecko.app"
  exit
else
  exec scripts/slot.sh run -- "$PWD/scripts/build.sh" "$@"
fi

export SKINK_FIREFOX_DIR="$ff"
# The Windows runner builds the renderer before its separately bounded configure step.
case "$(uname):${SKINK_WINDOWS_PRECONFIGURED:-}" in
  MINGW*:1 | MSYS*:1) test -f "$ff/obj-skink/config.status" ;;
  *) scripts/build-renderer.sh ;;
esac
export MOZCONFIG="$PWD/mozconfig"

# In a slot, scripts/slot.sh already runs this script at low priority, with
# capped jobs and a stripped environment.
mach() { (cd "$ff" && ./mach "$@"); }
# mach ignores MOZ_PARALLEL_BUILD in the environment (it reads that name only
# from a mozconfig), so pass slot.sh's cap as -j. 0 is mach's own default.
jobs=${MOZ_PARALLEL_BUILD:-0}

# A slot may have been built last from another worktree, so `faster` could
# leave that one's compiled code in this app.
if [ -n "${SKINK_SLOT:-}" ]; then faster=; fi
if [ -n "$faster" ] && [ -f "$ff/obj-skink/config.status" ]; then
  mach build -j "$jobs" faster
else
  mach build -j "$jobs"
fi
# A tree that built the app under another display name still has that name's helper
# programs beside the new ones, and mach would package both.
if [[ $(uname) == Darwin ]]; then
  for plist in "$ff"/obj-skink/dist/{bin,"Skink Gecko.app/Contents/MacOS","skink/Skink Gecko.app/Contents/MacOS"}/*-helper.app/Contents/Info.plist; do
    [ -f "$plist" ] || continue
    program=$(plutil -extract CFBundleExecutable raw "$plist")
    find "$(dirname "$plist")/MacOS" -type f ! -name "$program" -print -delete
  done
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
# Keep it for later --faster builds. Only a slot's build is known to be whole,
# and slot.sh noted the key before it synced. The app is good either way.
if [ -n "${SKINK_SLOT:-}" ] && [ -s "$SKINK_SLOT/base-key" ]; then
  python3 scripts/overlay.py save "$(cat "$SKINK_SLOT/base-key")" "dist/Skink Gecko.app" "$ff" || true
fi
scripts/build-agent.sh "dist/Skink Gecko.app/Contents/Resources/bin"
if [ -n "$voice" ]; then scripts/build-voice.sh "dist/Skink Gecko.app/Contents/Resources/bin"; fi
echo "dist/Skink Gecko.app"
