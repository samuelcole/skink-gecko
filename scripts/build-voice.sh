#!/usr/bin/env bash
# Optional macOS voice build from local model and runtime files.
set -euo pipefail
cd "$(dirname "$0")/.."
out="${1:?app bin directory}/parakeet"
: "${SKINK_PARAKEET_MODEL:?}" "${SHERPA_ONNX_INCLUDE:?}" "${SHERPA_ONNX_LIB:?}"
mkdir -p "$out/p110"
for f in encoder.int8.onnx decoder.int8.onnx joiner.int8.onnx tokens.txt; do
  cp "$SKINK_PARAKEET_MODEL/$f" "$out/p110/$f.new"
  mv "$out/p110/$f.new" "$out/p110/$f"
done
for f in libsherpa-onnx-c-api.dylib libonnxruntime.dylib; do
  cp "$SHERPA_ONNX_LIB/$f" "$out/$f.new"
  mv "$out/$f.new" "$out/$f"
done
MACOSX_DEPLOYMENT_TARGET=$(cat macos.txt)
export MACOSX_DEPLOYMENT_TARGET
clang++ -O2 -std=c++17 -I"$SHERPA_ONNX_INCLUDE" scripts/voice/recognize.cpp \
  -L"$SHERPA_ONNX_LIB" -lsherpa-onnx-c-api -Wl,-rpath,@executable_path -o "$out/recognize.new"
"$out/recognize.new" "$out/p110" </dev/null
mv "$out/recognize.new" "$out/recognize"
swiftc -target "$(uname -m)-apple-macosx$MACOSX_DEPLOYMENT_TARGET" -parse-as-library -O scripts/voice/meeting-audio.swift -o "$out/meeting-audio.new"
mv "$out/meeting-audio.new" "$out/meeting-audio"
