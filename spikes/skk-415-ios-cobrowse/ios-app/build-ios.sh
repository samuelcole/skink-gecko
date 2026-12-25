#!/bin/bash
# Builds the simulator app. Starts nothing.
set -euo pipefail
cd "$(dirname "$0")"

APP_NAME="SpikeIOSApp"
BUNDLE_ID="org.skink-gecko.spike.skk415.cobrowse"
APP_DIR="$APP_NAME.app"
SDK_PATH=$(xcrun --sdk iphonesimulator --show-sdk-path)
ARCH=$(uname -m) # arm64 on Apple Silicon; the simulator runs natively in the host's own arch.
TARGET="${ARCH}-apple-ios16.0-simulator"

echo "Building $APP_NAME for $TARGET using SDK at $SDK_PATH"
rm -rf "$APP_DIR"
mkdir -p "$APP_DIR"

xcrun -sdk iphonesimulator swiftc \
    -target "$TARGET" \
    -sdk "$SDK_PATH" \
    -module-name "$APP_NAME" \
    -parse-as-library \
    Core.swift \
    AppDelegate.swift Checks.swift \
    -o "$APP_DIR/$APP_NAME" \
    -framework UIKit \
    -framework WebKit \
    -framework Foundation

cp Info.plist "$APP_DIR/Info.plist"

# Ad-hoc sign — no Apple ID / signing identity needed or used, just enough for the Simulator
# (which doesn't enforce real code signing the way a device does).
codesign --force --sign - "$APP_DIR"

echo "Built: $(pwd)/$APP_DIR"
echo "Bundle ID: $BUNDLE_ID"
codesign --verify "$APP_DIR" && echo "codesign --verify: OK"
