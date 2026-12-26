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

os=$(uname)
shareable= overrides=("")
if [[ $os == Darwin ]]; then
  shareable=1
  # Only the ordinary toolchain shares. Check caller settings before adding
  # the deployment and availability flags below. Never print their values.
  while IFS= read -r name; do
    case $name in
      CC | CXX | ASM | OBJC | OBJCXX | CFLAGS | CXXFLAGS | ASMFLAGS | OBJCFLAGS | OBJCXXFLAGS | CPPFLAGS | LDFLAGS | \
      SDKROOT | DEVELOPER_DIR | TOOLCHAINS | CPATH | C_INCLUDE_PATH | CPLUS_INCLUDE_PATH | OBJC_INCLUDE_PATH | \
      LIBRARY_PATH | DYLD_* | LD_PRELOAD | CMAKE_* | PKG_CONFIG* | CURL_*)
        shareable=
        overrides+=("$name=${!name}") ;;
    esac
  done < <(compgen -e | LC_ALL=C sort)
fi

apply_macos_flags() {
  local flags
  # The oldest macOS Skink runs on. Without it, the agent needs the macOS it was built on.
  MACOSX_DEPLOYMENT_TARGET=$(cat macos.txt)
  export MACOSX_DEPLOYMENT_TARGET
  # Using anything newer without asking first stops the build. The program would not start there.
  for flags in CFLAGS CXXFLAGS OBJCFLAGS OBJCXXFLAGS; do
    case " ${!flags-} " in *" -Werror=unguarded-availability-new "*) ;; *) export "$flags=${!flags:+${!flags} }-Werror=unguarded-availability-new" ;; esac
  done
}

identify_tools() {
  local tool path version
  for tool in "$@"; do
    case $tool in
      */*) path=$tool ;;
      *) path=$(type -P -- "$tool") || return 1 ;;
    esac
    [[ $path == /* ]] || path="$PWD/$path"
    version=$("$path" --version) && [[ -n $version ]] || return 1
    tools+=("$path" "$version")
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

# CMake uses the bare xcrun SDK when there is no explicit sysroot. Check
# that we know the ordinary toolchain before permitting any shared access.
if [[ -n $shareable ]]; then
  tools=()
  if ! { ninja=$(ninja_on_path) && [[ ${ninja##*/} == ninja ]] &&
         identify_tools cmake "$ninja" cc c++ &&
         clang=$(xcrun --find clang) && [[ -x $clang ]] &&
         clang_version=$(xcrun clang --version) && [[ -n $clang_version ]] &&
         sdk=$(xcrun --show-sdk-path) &&
         [[ -f $sdk/SDKSettings.plist || -f $sdk/SDKSettings.json ]]; }; then
    shareable=
  fi
fi

# CMake caches compiler and environment flags on first configure.
options=(-G Ninja -DCMAKE_BUILD_TYPE=Release -DGGML_CCACHE=OFF -DBUILD_TESTING=OFF)
key=$({
  # Hash the flags CMake will get, but keep the caller's environment intact
  # for a queue re-exec so our own flags aren't mistaken for overrides.
  if [[ $os == Darwin ]]; then apply_macos_flags; fi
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
  if [[ -n $shareable ]]; then
    printf '%s\0' "${tools[@]}"
    for tool in xcrun ar ld ranlib nm strip install_name_tool otool objdump pkg-config; do
      printf '%s\0' "$(type -P "$tool" || true)"
    done
    # The SDK path can be unversioned, so include settings behind it.
    printf '%s\n' "$clang" "$clang_version"
    printf '%s\0' "$sdk"
    for settings in "$sdk/SDKSettings.plist" "$sdk/SDKSettings.json"; do
      if [[ -f $settings ]]; then shasum -a 256 "$settings" || exit 1; fi
    done
  else
    printf '%s\0' "$PATH" "${overrides[@]}"
    cmake --version || exit 1
  fi
} | shasum -a 256 | cut -d' ' -f1)

# Finished agents, shared by every worktree on this Mac, by commit and
# toolchain. The --faster overlay opts in explicitly; release and standalone
# builds compile locally even if their caller also uses the shared cache.
agents="${SKINK_SLOT_ROOT:-$HOME/Code/skink-gecko-builds}/agents"
shared="$agents/$revision-$key"
if [[ -n $shareable && ${2:-} == --shared && $("$shared" --version 2>/dev/null) == "skink-agent 0.2.0" ]]; then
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
if [[ $os == Darwin && -x /usr/bin/lockf && -z ${SKINK_AGENT_PLACE:-} ]]; then
  exec scripts/slot.sh agent -- "$self" "$@"
fi
if [[ $os == Darwin ]]; then apply_macos_flags; fi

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
if [[ -n $shareable ]]; then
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
