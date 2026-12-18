#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
source_dir=${SKINK_AGENT_SOURCE:-../skink-agent}
revision=$(cat agent.txt)
[[ $revision =~ ^[0-9a-f]{40}$ ]] || exit 1
git -C "$source_dir" cat-file -e "$revision^{commit}"

# CMake caches compiler and environment flags on first configure.
options=(-G Ninja -DCMAKE_BUILD_TYPE=Release -DGGML_CCACHE=OFF -DBUILD_TESTING=OFF)
key=$({
  printf '%s\0' "${options[@]}" "$PATH" "${CC-}" "${CXX-}" "${CFLAGS-}" "${CXXFLAGS-}" \
    "${LDFLAGS-}" "${SDKROOT-}" "${MACOSX_DEPLOYMENT_TARGET-}" "${DEVELOPER_DIR-}" \
    "${CMAKE_PREFIX_PATH-}" "${CMAKE_TOOLCHAIN_FILE-}" "${CMAKE_OSX_ARCHITECTURES-}"
  cmake --version
  uname -m
  if [[ $(uname) == Darwin ]]; then
    xcrun --show-sdk-path
    xcrun clang --version
  fi
} | shasum -a 256 | cut -d' ' -f1)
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
rsync -rc --delete "$tmp/src/" "$cache/src/"
cmake -S "$cache/src" -B "$cache/build" "${options[@]}"
cmake --build "$cache/build" --target skink-agent -j 6
cmake --install "$cache/build" --component Agent --prefix "$tmp/stage"
agent="$tmp/stage/bin/skink-agent"
test "$("$agent" --version)" = "skink-agent 0.2.0"
mv -f "$agent" "$1/skink-agent"
