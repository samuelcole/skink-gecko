#!/usr/bin/env bash
# Exercise the packager with a small local agent instead of building llama.cpp.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/gecko/scripts" "$tmp/agent"
cp scripts/build-agent.sh "$tmp/gecko/scripts/"
export SKINK_AGENT_SOURCE="$tmp/agent"
export SKINK_SLOT_ROOT="$tmp/builds" # its own shared agents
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
#include <setting.h>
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
  ../gecko/scripts/build-agent.sh "test bin" > "$tmp/build.log"
  test "$("../gecko/test bin/skink-agent")" = "$1"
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

# With SKINK_SHARED_AGENT, another worktree takes the finished agent, and only
# one built with the same flags.
if [ "$(uname)" = Darwin ]; then
  rm -rf ../gecko/.agent-build
  SKINK_SHARED_AGENT=1 build second-2b
  test ! -e ../gecko/.agent-build
  CXXFLAGS=-DSETTING=3 SKINK_SHARED_AGENT=1 build second-3b
  test -e ../gecko/.agent-build
  SKINK_SHARED_AGENT=1 build second-2b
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
