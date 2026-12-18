#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
source_dir=${SKINK_AGENT_SOURCE:-../skink-agent}
revision=$(cat agent.txt)
[[ $revision =~ ^[0-9a-f]{40}$ ]] || exit 1
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git -C "$source_dir" archive "$revision" | tar -xf - -C "$tmp"
git -C "$tmp" apply "$PWD/scripts/agent-tools.patch"
cmake -S "$tmp" -B "$tmp/build" -G Ninja -DCMAKE_BUILD_TYPE=Release -DGGML_CCACHE=OFF
cmake --build "$tmp/build" --target skink-agent -j 6
test "$("$tmp/build/skink-agent" --version)" = "skink-agent 0.2.0"
mkdir -p "$1"
install -m 755 "$tmp/build/skink-agent" "$1/skink-agent.new"
mv "$1/skink-agent.new" "$1/skink-agent"
