#!/usr/bin/env bash
# Exercise the packager with a small local agent instead of building llama.cpp.
set -euo pipefail
cd "$(dirname "$0")/.."
repo=$PWD
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/gecko/scripts" "$tmp/agent"
cp scripts/build-agent.sh scripts/slot.sh "$tmp/gecko/scripts/" # build-agent.sh queues through slot.sh too
cp macos.txt "$tmp/gecko/"
export SKINK_AGENT_SOURCE="$tmp/agent"
export SKINK_SLOT_ROOT="$tmp/builds" # its own shared agents, and agent-build queue root
cd "$tmp/agent"
git init -q
cat > CMakeLists.txt <<'CMAKE'
cmake_minimum_required(VERSION 3.24)
project(probe CXX)
add_executable(skink-agent main.cpp)
install(TARGETS skink-agent RUNTIME DESTINATION bin COMPONENT Agent)
CMAKE
cat > main.cpp <<'CPP'
#include <iostream>
#if __has_include(<setting.h>)
#include <setting.h>
#else
#define SUFFIX "b"
#endif
#ifndef SETTING
#define SETTING 2
#endif
int main(int argc, char **) {
  if (argc == 2) std::cout << "skink-agent 0.2.0";
  else std::cout << "first-" << SETTING << SUFFIX;
}
CPP
pin() {
  git add main.cpp CMakeLists.txt
  git -c user.name=Test -c user.email=test@example.invalid -c commit.gpgsign=false commit -qm probe
  git rev-parse HEAD > ../gecko/agent.txt
}
build() {
  local expected=$1; shift
  ../gecko/scripts/build-agent.sh "test bin" "$@" > "$tmp/build.log"
  test "$("../gecko/test bin/skink-agent")" = "$expected"
}
pin
mkdir a b
echo '#define SUFFIX "a"' > a/setting.h
echo '#define SUFFIX "b"' > b/setting.h
export CPATH="$PWD/a"
export CXXFLAGS=-DSETTING=1
build first-1a
build first-1a
grep -F 'no work to do' "$tmp/build.log"
export CXXFLAGS=-DSETTING=2
build first-2a
export CPATH="$PWD/b"
build first-2b
sed 's/first-/second-/' main.cpp > next.cpp
mv next.cpp main.cpp
pin
build second-2b

# The agent runs on the oldest macOS in macos.txt, whatever this Mac has, and
# a change there builds another one.
if [ "$(uname)" = Darwin ]; then
  oldest() { xcrun vtool -show-build "../gecko/test bin/skink-agent" | awk '/minos/ { print $2 }'; }
  test "$(oldest)" = "$(cat ../gecko/macos.txt)"
  mv ../gecko/macos.txt macos.kept
  echo 15.0 > ../gecko/macos.txt
  build second-2b
  test "$(oldest)" = 15.0
  mv macos.kept ../gecko/macos.txt
  build second-2b
  # Something newer, used without asking whether it's there, doesn't build.
  cp main.cpp main.kept
  sed 's/^#include <iostream>/&\n#include <spawn.h>\nvoid *newer = (void *)posix_spawn_file_actions_addchdir;/' main.kept > main.cpp
  pin
  if ../gecko/scripts/build-agent.sh "test bin" > "$tmp/newer.log" 2>&1; then exit 1; fi
  grep -F 'is only available on macOS 26.0 or newer' "$tmp/newer.log"
  mv main.kept main.cpp
  pin
  build second-2b
fi

# Real-tool sharing checks need the production fixed path. The stand-in
# checks below cover the missing-tool fallback as well.
fixed_path=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
has_fixed_tools() { PATH="$fixed_path" command -v cmake >/dev/null && PATH="$fixed_path" command -v ninja >/dev/null; }
# Only the ordinary build shares. Overrides compile locally even with --shared.
if [ "$(uname)" = Darwin ] && has_fixed_tools; then
  (unset CPATH CXXFLAGS; build second-2b --shared)
  rm -rf ../gecko/.agent-build
  (unset CPATH CXXFLAGS; build second-2b --shared)
  test ! -e ../gecko/.agent-build
  (unset CPATH; CXXFLAGS=-DSETTING=3 build second-3b --shared)
  test -e ../gecko/.agent-build
  (unset CPATH CXXFLAGS; build second-2b --shared)
fi

# --- The agent build queue: compiling (CPU-bound, llama.cpp via cmake)
# takes a turn there instead of running however many land at once, and a
# build waiting for a place reuses one another session finishes meanwhile
# instead of compiling itself. See scripts/slot.sh's `agent` kind;
# build-agent.sh only re-execs through it on a Mac with /usr/bin/lockf,
# same as the --shared block above, so this needs it too.
check() { [ "$1" = "$2" ] || { echo "FAIL  $3: expected '$1', got '$2'" >&2; exit 1; }; echo "ok    $3"; }
if [ "$(uname)" = Darwin ] && has_fixed_tools; then
  export SKINK_AGENT_COUNT=1 CPATH="$PWD/a" # one place, whatever the default
  slot="$tmp/gecko/scripts/slot.sh"
  wait_for() { # wait_for <seconds> <command...>: poll until it succeeds
    local tries=$(($1 * 10)); shift
    until "$@" >/dev/null 2>&1; do tries=$((tries - 1)); [ "$tries" -gt 0 ] || return 1; sleep 0.1; done
  }
  # grep -q here would quit (and close its end of the pipe) right after its
  # first match, and "$slot status" writing more status lines into that
  # closed pipe would die of SIGPIPE; under this script's pipefail that's
  # the pipeline's exit status even though the match was real. grep -c
  # always reads to EOF, so it doesn't race the producer this way.
  agent_held() { [ "$("$slot" status 2>/dev/null | grep -c '^agent-1: held')" -ge 1 ]; }
  agent_waiting() { [ "$("$slot" status 2>/dev/null | grep -c 'waiting for an agent slot')" -ge 1 ]; }
  hold='touch "$1"; until [ -e "$1.go" ]; do sleep 0.1; done'

  # 1. A compile takes a place, and the flags its cache key hashed survive
  # the wait for one. A dedicated output dir, not build()'s shared "test
  # bin": that path's own content is part of the later, pre-existing
  # tests' state, which this must not disturb.
  # CXXFLAGS alone changes the cache key, not agent.txt's pinned revision,
  # so no new pin() is needed for it.
  export CXXFLAGS=-DSETTING=4
  "$slot" agent -- bash -c "$hold" _ "$tmp/agent.held" &
  hold_pid=$!
  wait_for 10 test -e "$tmp/agent.held"
  (../gecko/scripts/build-agent.sh "$tmp/queued" > "$tmp/queued.log" 2>&1) &
  bpid=$!
  wait_for 10 agent_waiting
  check yes "$(agent_held && echo yes || echo no)" "a compile takes an agent place (held while a second request queues)"
  check yes "$(agent_waiting && echo yes || echo no)" "...and the second request waits for it"
  touch "$tmp/agent.held.go"
  wait "$hold_pid" 2>/dev/null || true
  wait "$bpid"
  check second-4a "$("$tmp/queued/skink-agent")" "the queued compile finishes with the cache key's own flags, unchanged through the wait"

  # 2. A build waiting for a place reuses the agent another session
  # finishes meanwhile, instead of compiling it itself.
  unset CPATH CXXFLAGS
  rm -rf "$SKINK_SLOT_ROOT/agents" # the fixture's own finished agents
  "$slot" agent -- bash -c "$hold" _ "$tmp/agent.held2" &
  hold_pid=$!
  wait_for 10 test -e "$tmp/agent.held2"
  (../gecko/scripts/build-agent.sh "test bin2" --shared > "$tmp/build2.log" 2>"$tmp/build2.err") &
  wpid=$!
  wait_for 10 grep -q 'waiting for an agent' "$tmp/build2.err"
  # "Another session" finishes the identical build directly: bypassing the
  # (already held) queue stands in for a second worktree that got the
  # place first, and its successful compile shares its result exactly as
  # any build-agent.sh run does on Darwin, win or lose the queue.
  # build-agent.sh's own output-dir argument is relative to its repo root
  # (it cd's there itself), not to the caller's cwd, so pass it absolute.
  SKINK_AGENT_PLACE=bypass ../gecko/scripts/build-agent.sh "$tmp/other" --shared > "$tmp/other.log" 2>&1
  test -x "$tmp/other/skink-agent"
  touch "$tmp/agent.held2.go" # release the hold, so build2 can take the place next
  wait "$hold_pid" 2>/dev/null || true
  wait "$wpid"
  test "$("../gecko/test bin2/skink-agent")" = second-2b
  check yes "$(grep -qc 'using the finished agent' "$tmp/build2.err" && echo yes || echo no)" "a waiting build reuses the agent finished meanwhile, instead of compiling"

  # 3. A reuse doesn't wait while the place is held: the finished-agent
  # check runs before the re-exec, so it never enters the queue at all.
  # Its own dedicated output dir too, for the same reason as step 1's.
  "$slot" agent -- bash -c "$hold" _ "$tmp/agent.held3" &
  hold_pid=$!
  wait_for 10 test -e "$tmp/agent.held3"
  start=$(date +%s)
  ../gecko/scripts/build-agent.sh "$tmp/reused" --shared > "$tmp/reused.log" 2>&1
  elapsed=$(( $(date +%s) - start ))
  check second-2b "$("$tmp/reused/skink-agent")" "a reuse gets the right, already-shared agent"
  check yes "$([ "$elapsed" -lt 5 ] && echo yes || echo no)" "a reuse doesn't wait while the agent place is held"
  touch "$tmp/agent.held3.go"
  wait "$hold_pid" 2>/dev/null || true
fi

# With stand-in tools, count configures, not files left in the local cache.
# Keep the real-tool tests above for flags and the macOS deployment target.
if [ "$(uname)" = Darwin ]; then
  unset CPATH CXXFLAGS
  export PROBE="$tmp/toolchain"
  mkdir -p "$PROBE"/{tools,caller,no-ninja,unrelated,sdk}
  export PROBE_XCRUN=$(command -v xcrun)
  # Use a private fixed path so these probes never replace system tools.
  sed 's|^    shared_path=.*|    shared_path="$PROBE/tools:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"|' \
    "$repo/scripts/build-agent.sh" > "$tmp/gecko/scripts/build-agent.sh"
  cat > "$PROBE/tools/cmake" <<'SH'
#!/bin/bash
case $1 in
  --version) cat "$PROBE/cmake.version" ;;
  -S) printf '%s\n' "$PATH" >> "$PROBE/configures" ;;
  --build) ;;
  --install)
    mkdir -p "$6/bin"
    printf '#!/bin/sh\necho skink-agent 0.2.0\n' > "$6/bin/skink-agent"
    chmod +x "$6/bin/skink-agent" ;;
  *) exit 1 ;;
esac
SH
  cp "$PROBE/tools/cmake" "$PROBE/caller/cmake"
  cat > "$PROBE/tools/xcrun" <<'SH'
#!/bin/bash
case $1 in
  --show-sdk-path) echo "$PROBE/sdk" ;;
  clang) cat "$PROBE/clang.version" ;;
  *) exec "$PROBE_XCRUN" "$@" ;;
esac
SH
  printf '#!/bin/sh\nexit 0\n' > "$PROBE/tools/ninja"
  chmod +x "$PROBE"/{tools/*,caller/cmake}
  cp "$PROBE/tools/"{cmake,xcrun} "$PROBE/no-ninja/"
  echo 'clang version 1' > "$PROBE/clang.version"
  echo 'cmake version 4.0.0' > "$PROBE/cmake.version"
  echo 'SDK version 1' > "$PROBE/sdk/SDKSettings.plist"
  probe_path="$PROBE/caller:$PROBE/tools:$PATH"
  probe_build() {
    env -i HOME="$HOME" PATH="$1" TMPDIR="${TMPDIR:-/tmp}" PROBE="$PROBE" PROBE_XCRUN="$PROBE_XCRUN" \
      SKINK_SLOT_ROOT="$SKINK_SLOT_ROOT" SKINK_AGENT_SOURCE="$SKINK_AGENT_SOURCE" \
      "${@:3}" ../gecko/scripts/build-agent.sh "$PROBE/out" ${2:+"$2"} > "$PROBE/build.log"
    test "$("$PROBE/out/skink-agent" --version)" = 'skink-agent 0.2.0'
  }
  configures=0
  expect_configures() {
    local seen
    configures=$((configures + $1))
    seen=$(wc -l < "$PROBE/configures")
    check "$configures" "$((seen))" "$2"
  }
  probe_build "$probe_path" --shared
  expect_configures 1 'cold build configures'
  check "$PROBE/tools:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin" "$(tail -1 "$PROBE/configures")" 'shared configure gets the fixed PATH after the queue'
  probe_build "$PROBE/unrelated:$probe_path" --shared
  expect_configures 0 'unrelated PATH change reuses the finished agent'
  echo 'cmake version 4.0.1' > "$PROBE/cmake.version"
  probe_build "$probe_path" --shared
  expect_configures 1 'CMake version change configures'
  echo 'clang version 2' > "$PROBE/clang.version"
  probe_build "$probe_path" --shared
  expect_configures 1 'Clang version change configures'
  echo 'SDK version 2' > "$PROBE/sdk/SDKSettings.plist"
  probe_build "$probe_path" --shared
  expect_configures 1 'SDK update at the same path configures'
  probe_build "$probe_path" '' SKINK_SHARED_AGENT=1
  expect_configures 1 'non-shared build configures even with the old sharing variable set'
  check "$probe_path" "$(tail -1 "$PROBE/configures")" 'standalone keeps the caller PATH'
  entries=$(ls "$SKINK_SLOT_ROOT/agents")
  probe_build "$probe_path" --shared ASMFLAGS=-g
  probe_build "$probe_path" --shared ASMFLAGS=-g
  expect_configures 2 'assembler flags bypass the finished cache'
  check "$entries" "$(ls "$SKINK_SLOT_ROOT/agents")" 'assembler overrides do not seed the finished cache'
  check "$probe_path" "$(tail -1 "$PROBE/configures")" 'override keeps the caller PATH'
  sed 's|^    shared_path=.*|    shared_path="$PROBE/no-ninja"|' \
    "$repo/scripts/build-agent.sh" > "$tmp/gecko/scripts/build-agent.sh"
  probe_build "$probe_path" --shared
  expect_configures 1 'missing fixed Ninja configures locally'
  check "$probe_path" "$(tail -1 "$PROBE/configures")" 'missing fixed tools keep the caller PATH'
  check "$entries" "$(ls "$SKINK_SLOT_ROOT/agents")" 'missing fixed Ninja does not seed the finished cache'
  cp "$repo/scripts/build-agent.sh" "$tmp/gecko/scripts/"

  # The same relative name can resolve to different toolchains in two trees.
  mkdir -p "$tmp/peer/scripts"
  cp ../gecko/{agent.txt,macos.txt} "$tmp/peer/"
  cp ../gecko/scripts/*.sh "$tmp/peer/scripts/"
  echo 'set(CMAKE_CXX_FLAGS_INIT -DSETTING=7)' > ../gecko/custom.cmake
  echo 'set(CMAKE_CXX_FLAGS_INIT -DSETTING=8)' > ../peer/custom.cmake
  CMAKE_TOOLCHAIN_FILE=../../../../custom.cmake ../gecko/scripts/build-agent.sh relative --shared > "$tmp/relative.log"
  CMAKE_TOOLCHAIN_FILE=../../../../custom.cmake ../peer/scripts/build-agent.sh bin --shared > "$tmp/peer.log"
  check second-7b "$(../gecko/relative/skink-agent)" 'first relative toolchain configures'
  check second-8b "$(../peer/bin/skink-agent)" 'relative toolchain files in different trees do not share'

  # Force fresh real configures. CMake may prefer c++ beside cc, and may
  # discover a CURL package in a prefix derived from PATH. Neither caller
  # prefix is allowed to affect what the shared build actually selects.
fi
if [ "$(uname)" = Darwin ] && has_fixed_tools; then
  sed 's/project(probe CXX)/project(probe C CXX)/' CMakeLists.txt > discovery.cmake
  mv discovery.cmake CMakeLists.txt
  echo 'find_package(CURL REQUIRED)' >> CMakeLists.txt
  pin
  mkdir -p "$tmp/discovery"/{front,pair,prefix/bin,prefix/lib/cmake/CURL}
  ln -s /usr/bin/cc "$tmp/discovery/pair/cc"
  printf '#!/bin/sh\nexit 88\n' > "$tmp/discovery/front/c++"
  cp "$tmp/discovery/front/c++" "$tmp/discovery/pair/c++"
  chmod +x "$tmp/discovery/"{front,pair}/c++
  echo 'message(FATAL_ERROR "caller-selected CURL config")' > "$tmp/discovery/prefix/lib/cmake/CURL/CURLConfig.cmake"
  for paths in "$tmp/discovery/front" "$tmp/discovery/front:$tmp/discovery/pair" "$tmp/discovery/prefix/bin"; do
    rm -rf ../gecko/.agent-build "$SKINK_SLOT_ROOT/agents"
    PATH="$paths:$PATH" build second-2b --shared
    shared_name=$(ls "$SKINK_SLOT_ROOT/agents")
    check "${discovery_key:-$shared_name}" "$shared_name" 'caller PATH changes neither CMake selection nor the key'
    discovery_key=$shared_name
  done
fi

# A failed readiness check must leave the previous executable intact.
echo 'int main() { std::cout << "skink-agent 0.2.0"; return 1; }' > bad.cpp
echo '#include <iostream>' > main.cpp
cat bad.cpp >> main.cpp
pin
if ../gecko/scripts/build-agent.sh "test bin" > "$tmp/build.log"; then
  exit 1
fi
test "$("../gecko/test bin/skink-agent")" = "second-2b"
