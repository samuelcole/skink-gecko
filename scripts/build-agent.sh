#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
# This script's own path, valid from here on: $0 may have been relative to
# a cwd the cd above just left (a caller a directory away, like
# ../gecko/scripts/build-agent.sh), so re-execing "$0" after it would look
# in the wrong place.
self="$PWD/scripts/$(basename "$0")"
# Git's bash on Windows has sha256sum but not shasum.
command -v shasum >/dev/null || shasum() { shift 2; sha256sum "$@"; }
source_dir=${SKINK_AGENT_SOURCE:-../skink-agent}
revision=$(cat agent.txt)
[[ $revision =~ ^[0-9a-f]{40}$ ]] || exit 1
git -C "$source_dir" cat-file -e "$revision^{commit}"

# CMake caches compiler and environment flags on first configure.
options=(-G Ninja -DCMAKE_BUILD_TYPE=Release -DGGML_CCACHE=OFF -DBUILD_TESTING=OFF)
key=$({
  printf '%s\0' "${options[@]}" "$PATH" "${CC-}" "${CXX-}" "${CFLAGS-}" "${CXXFLAGS-}" \
    "${LDFLAGS-}" "${SDKROOT-}" "${MACOSX_DEPLOYMENT_TARGET-}" "${DEVELOPER_DIR-}" \
    "${CPATH-}" "${CPLUS_INCLUDE_PATH-}" "${C_INCLUDE_PATH-}" "${LIBRARY_PATH-}" \
    "${OBJC_INCLUDE_PATH-}" "${CMAKE_PREFIX_PATH-}" "${CMAKE_TOOLCHAIN_FILE-}" "${CMAKE_OSX_ARCHITECTURES-}" \
    "${VCToolsVersion-}" "${WindowsSDKVersion-}"
  if [[ -n ${CMAKE_TOOLCHAIN_FILE-} ]]; then
    shasum -a 256 "$CMAKE_TOOLCHAIN_FILE"
  fi
  cmake --version
  uname -m
  if [[ $(uname) == Darwin ]]; then
    xcrun --show-sdk-path
    xcrun clang --version
  fi
} | shasum -a 256 | cut -d' ' -f1)

# Finished agents, shared by every worktree on this Mac, by commit and
# toolchain. Only `scripts/build.sh --faster` uses one (SKINK_SHARED_AGENT);
# any other build, a release's included, compiles its own.
agents="${SKINK_SLOT_ROOT:-$HOME/Code/skink-gecko-builds}/agents"
shared="$agents/$revision-$key"
if [[ -n ${SKINK_SHARED_AGENT:-} && $("$shared" --version 2>/dev/null) == "skink-agent 0.2.0" ]]; then
  mkdir -p "$1"
  tmp=$(mktemp "$1/.agent.XXXXXX")
  # Another session may clear it away just now; then compile.
  if cp "$shared" "$tmp"; then
    echo "build-agent.sh: using the finished agent $shared" >&2
    touch -c "$shared"
    chmod 755 "$tmp"
    mv -f "$tmp" "$1/skink-agent"
    exit
  fi
  rm -f "$tmp"
fi

# Compiling (llama.cpp via cmake, -j 6) is CPU-bound work, so it takes a
# turn in its own queue rather than running however many at once land
# together. Re-exec through it once: SKINK_AGENT_PLACE, set by slot.sh once
# it holds a place, marks the second pass so it goes straight to the cache
# lock and compile below instead of looping. The environment reaches that
# second pass unchanged (slot.sh's agent queue is a bare semaphore, with no
# tree and no stripping), so `key` above is identical on both passes. A
# build that already has a place to reuse (SKINK_AGENT_PLACE set, or no
# /usr/bin/lockf, or not on a Mac) skips this, same as scripts/slot.sh's own
# other kinds.
if [[ $(uname) == Darwin && -x /usr/bin/lockf && -z ${SKINK_AGENT_PLACE:-} ]]; then
  # The re-exec reruns this whole script, finished-agent check included: if
  # another session finished the agent while we waited for a place, the
  # second pass takes it above and exits without ever compiling or waiting
  # again for anything else.
  exec scripts/slot.sh agent -- "$self" "$@"
fi

cache="$PWD/.agent-build/$revision/$key"
mkdir -p "$cache"
mkdir "$cache/lock" || { echo "Agent build locked at $cache/lock" >&2; exit 1; }
trap 'rmdir "$cache/lock"' EXIT
mkdir -p "$1"
tmp=$(mktemp -d "$(cd "$1" && pwd)/.agent.XXXXXX")
trap 'rm -rf "$tmp"; rmdir "$cache/lock"' EXIT

# Restore the exact archive without touching unchanged source timestamps.
mkdir "$tmp/src"
git -C "$source_dir" archive "$revision" | tar -xf - -C "$tmp/src"
if command -v rsync >/dev/null; then
  rsync -rc --delete "$tmp/src/" "$cache/src/"
else
  rm -rf "$cache/src"
  cp -a "$tmp/src" "$cache/src"
fi
# The archived dependencies must not inherit the enclosing Gecko revision.
export GIT_CEILING_DIRECTORIES="$cache"
cmake -S "$cache/src" -B "$cache/build" "${options[@]}"
cmake --build "$cache/build" --target skink-agent -j 6
cmake --install "$cache/build" --component Agent --prefix "$tmp/stage"
agent="$tmp/stage/bin/skink-agent"
version=$("$agent" --version)
test "$version" = "skink-agent 0.2.0"
if [[ $(uname) == Darwin ]]; then
  # Named only once whole, so no other session starts half a file.
  mkdir -p "$agents"
  cp "$agent" "$agents/.new-$$"
  mv -f "$agents/.new-$$" "$shared"
  ls -t "$agents" | tail -n +7 | while read -r old; do rm -f "$agents/$old"; done
fi
if [[ -f "$agent.exe" ]]; then
  # The agent's install step leaves out anything the build machine has in System32,
  # which includes Visual C++'s runtime. A clean Windows doesn't have that.
  redist=$(cygpath -u "${VCToolsRedistDir:?}")
  cp "$redist"/x64/Microsoft.VC*.CRT/*.dll "$redist"/x64/Microsoft.VC*.OpenMP/*.dll "$tmp/stage/bin/"
  mv -f "$tmp"/stage/bin/* "$1/"
else
  mv -f "$agent" "$1/skink-agent"
fi
