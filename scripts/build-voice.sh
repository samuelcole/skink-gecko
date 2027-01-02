#!/usr/bin/env bash
# Build the Mac helpers from the pinned local cache, without downloading anything.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "$(uname)" != Darwin ]; then echo 'build-voice.sh: Mac only' >&2; exit 1; fi
cache=$(python3 scripts/voice_assets.py)
[ "${1:?app bin directory or --prepare}" != --prepare ] || exit 0
bin="$1"
mkdir -p "$bin"
if [ -e "$bin/parakeet" ] || [ -L "$bin/parakeet" ]; then
  echo "build-voice.sh: $bin/parakeet already exists; package a fresh app first" >&2
  exit 1
fi
stage=$(mktemp -d "$bin/.parakeet.XXXXXX")
trap 'rm -rf "$stage"' EXIT
cp -cR "$cache/p110" "$stage/p110"
cp -c "$cache/libsherpa-onnx-c-api.dylib" "$cache/libonnxruntime.dylib" "$stage/"
cp -R scripts/voice/licenses "$stage/licenses"
MACOSX_DEPLOYMENT_TARGET=$(<macos.txt)
export MACOSX_DEPLOYMENT_TARGET
arch=$(uname -m)
xcrun clang++ -arch "$arch" -O2 -std=c++17 -I"$cache/include" scripts/voice/recognize.cpp \
  -L"$stage" -lsherpa-onnx-c-api -Wl,-rpath,@executable_path -o "$stage/recognize"
xcrun swiftc -target "$arch-apple-macosx$MACOSX_DEPLOYMENT_TARGET" -parse-as-library -O \
  scripts/voice/meeting-audio.swift -o "$stage/meeting-audio"
# Start the actual helper with the pinned model and EOF, without a microphone.
chmod 755 "$stage" "$stage/p110" "$stage/licenses" "$stage/recognize" "$stage/meeting-audio"
chmod 644 "$stage"/p110/* "$stage"/*.dylib "$stage"/licenses/*
python3 scripts/voice_assets.py --smoke "$stage"
python3 -c 'import os, sys; os.rename(sys.argv[1], sys.argv[2])' "$stage" "$bin/parakeet"
