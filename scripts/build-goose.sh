#!/usr/bin/env bash
# Build the pinned goose for the app, the way Skink's nightly does. The binary lands in goose/target/release/goose.
# A full build is heavy: cap it (CARGO_BUILD_JOBS) when other work shares the machine.
set -euo pipefail
cd "$(dirname "$0")/../goose"
source bin/activate-hermit >/dev/null
cargo build --release -p goose-cli --bin goose
