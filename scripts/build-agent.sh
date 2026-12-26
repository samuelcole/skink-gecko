#!/usr/bin/env bash
set -euo pipefail
CDPATH= cd "$(dirname "$0")/.."
# $0 may be relative to the folder the cd above just left.
self="$PWD/scripts/$(basename "$0")"
revision=$(cat agent.txt)
[[ $revision =~ ^[0-9a-f]{40}$ ]] || { echo 'build-agent.sh: agent.txt must contain a full commit ID' >&2; exit 1; }

source_with_pin() {
  local dir prefix
  # git -C can find the pin in a parent repo, but archive needs its root.
  [ -n "$1" ] && dir=$(CDPATH= cd -P -- "$1" 2>/dev/null && pwd -P) &&
    prefix=$(git -C "$dir" rev-parse --show-prefix 2>/dev/null) && [ -z "$prefix" ] &&
    GIT_NO_LAZY_FETCH=1 git -C "$dir" cat-file -e "$revision^{commit}" 2>/dev/null &&
    printf '%s\n' "$dir"
}
resolve_source() {
  if source_with_pin "${SKINK_AGENT_SOURCE:-}" || source_with_pin ../skink-agent; then
    return 0
  fi
  # The first entry lists the main checkout, even from a linked worktree.
  local root
  if IFS= read -r -d '' root < <(git worktree list --porcelain -z 2>/dev/null) &&
    [[ $root == 'worktree '* ]] && source_with_pin "${root#worktree }/../skink-agent"; then
    return 0
  fi
  echo "build-agent.sh: no skink-agent checkout with commit $revision; set SKINK_AGENT_SOURCE" >&2
  return 1
}
source_dir=$(resolve_source)
if [[ ${1:-} == --resolve-source ]]; then
  printf '%s\n' "$source_dir"
  exit 0
fi

# Git's bash on Windows has sha256sum but not shasum.
command -v shasum >/dev/null || shasum() { shift 2; sha256sum "$@"; }

# The oldest macOS Skink runs on. Without it, the agent needs the macOS it was built on.
if [[ $(uname) == Darwin ]]; then
  MACOSX_DEPLOYMENT_TARGET=$(cat macos.txt)
  export MACOSX_DEPLOYMENT_TARGET
  # Using anything newer without asking first stops the build. The program would not start there.
  for flags in CFLAGS CXXFLAGS OBJCFLAGS OBJCXXFLAGS; do
    case " ${!flags-} " in *" -Werror=unguarded-availability-new "*) ;; *) export "$flags=${!flags:+${!flags} }-Werror=unguarded-availability-new" ;; esac
  done
fi

tool_identity() {
  local tool path version
  for tool in "$@"; do
    case $tool in
      */*) path=$tool ;;
      *) path=$(type -P -- "$tool") || return 1 ;;
    esac
    [[ $path == /* ]] || path="$PWD/$path"
    version=$("$path" --version) || return 1
    printf '%s\0' "$path" "$version"
  done
}

ninja_on_path() {
  # Match CMakeNinjaFindMake's NAMES_PER_DIR search on the default PATH.
  local rest="$PATH:" dir name
  while [[ $rest == *:* ]]; do
    dir=${rest%%:*}; rest=${rest#*:}
    for name in ninja-build ninja samu; do
      if [[ -f ${dir:-.}/$name && -x ${dir:-.}/$name ]]; then
        printf '%s\n' "${dir:-.}/$name"
        return
      fi
    done
  done
  return 1
}

# CMake caches compiler and environment flags on first configure.
options=(-G Ninja -DCMAKE_BUILD_TYPE=Release -DGGML_CCACHE=OFF -DBUILD_TESTING=OFF)
key=$({
  printf '%s\0' "${options[@]}" "${CC-}" "${CXX-}" "${CFLAGS-}" "${CXXFLAGS-}" "${OBJCFLAGS-}" "${OBJCXXFLAGS-}" \
    "${LDFLAGS-}" "${SDKROOT-}" "${MACOSX_DEPLOYMENT_TARGET-}" "${DEVELOPER_DIR-}" \
    "${CPATH-}" "${CPLUS_INCLUDE_PATH-}" "${C_INCLUDE_PATH-}" "${LIBRARY_PATH-}" \
    "${OBJC_INCLUDE_PATH-}" "${CMAKE_PREFIX_PATH-}" "${CMAKE_TOOLCHAIN_FILE-}" "${CMAKE_OSX_ARCHITECTURES-}" \
    "${VCToolsVersion-}" "${WindowsSDKVersion-}"
  # CMake may resolve a relative toolchain file from its build/source tree.
  if [[ -f ${CMAKE_TOOLCHAIN_FILE-} ]]; then
    shasum -a 256 "$CMAKE_TOOLCHAIN_FILE" || exit 1
  fi
  uname -m || exit 1
  if [[ $(uname) == Darwin ]]; then
    # The usual macOS Ninja build finds cc, c++ and ninja in PATH. Record
    # those tools instead of unrelated PATH entries. Leave CMake's search
    # alone when a compiler, toolchain or alternate search is configured.
    ninja=$(ninja_on_path) || ninja=
    if [[ -z ${CC-}${CXX-}${CMAKE_TOOLCHAIN_FILE-}${CMAKE_PREFIX_PATH-}${CMAKE_PROGRAM_PATH-} && ${ninja##*/} == ninja ]] &&
       tool_identity cmake "$ninja" cc c++; then
      for tool in xcrun ar ld ranlib nm strip install_name_tool otool objdump pkg-config; do
        printf '%s\0' "$(type -P "$tool" || true)"
      done
    else
      printf '%s\0' "$PATH" "${CMAKE_PROGRAM_PATH-}"
      tool_identity cmake || exit 1
      [[ -z $ninja ]] || tool_identity "$ninja" || true
      # CC/CXX can include arguments. Probe plain executable overrides; let
      # CMake interpret compound commands and custom toolchain files.
      tool_identity "${CC:-cc}" 2>/dev/null || true
      tool_identity "${CXX:-c++}" 2>/dev/null || true
    fi
    xcrun --find clang || exit 1
    xcrun clang --version || exit 1
    # With no explicit sysroot, Apple clang uses the bare xcrun SDK. Its
    # path can be an unversioned symlink; include settings behind that link.
    if [[ -d ${SDKROOT-} ]]; then
      sdk=$SDKROOT
    elif [[ -n ${SDKROOT-} && $SDKROOT != */* ]]; then
      sdk=$(xcrun --sdk "$SDKROOT" --show-sdk-path) || exit 1
    else
      sdk=$(xcrun --show-sdk-path) || exit 1
    fi
    printf '%s\0' "$sdk"
    for settings in "$sdk/SDKSettings.plist" "$sdk/SDKSettings.json"; do
      if [[ -f $settings ]]; then shasum -a 256 "$settings" || exit 1; fi
    done
  else
    printf '%s\0' "$PATH"
    cmake --version || exit 1
  fi
} | shasum -a 256 | cut -d' ' -f1)

# Finished agents, shared by every worktree on this Mac, by commit and
# toolchain. The --faster overlay opts in explicitly; release and standalone
# builds compile locally even if their caller also uses the shared cache.
agents="${SKINK_SLOT_ROOT:-$HOME/Code/skink-gecko-builds}/agents"
shared="$agents/$revision-$key"
if [[ ${2:-} == --shared && $("$shared" --version 2>/dev/null) == "skink-agent 0.2.0" ]]; then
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

# Compiling takes a turn in slot.sh's agent queue. This reruns the whole script
# once it holds a place (SKINK_AGENT_PLACE), so a --faster build that waited
# takes an agent finished meanwhile. The environment is unchanged, and so is $key.
if [[ $(uname) == Darwin && -x /usr/bin/lockf && -z ${SKINK_AGENT_PLACE:-} ]]; then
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
