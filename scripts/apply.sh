#!/usr/bin/env bash
# Put Skink into the Firefox tree: its own files, its branding, and the patch to Firefox's files.
set -euo pipefail
cd "$(dirname "$0")/.."
source firefox.txt
test "$(git -C firefox rev-parse HEAD)" = "$FIREFOX_COMMIT"
if [ -n "$(git -C firefox status --porcelain)" ]; then
  echo "firefox/ has changes; start from a clean tree (git -C firefox reset --hard && git -C firefox clean -fd)" >&2
  exit 1
fi
cp -R src/. firefox/
cp -R firefox/browser/branding/unofficial firefox/browser/branding/skink
cp -R branding/. firefox/browser/branding/skink/
git -C firefox apply --whitespace=nowarn "$PWD"/patches/*.patch
