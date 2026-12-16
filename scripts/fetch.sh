#!/usr/bin/env bash
# Fetch the pinned Firefox release into ./firefox (shallow).
set -euo pipefail
cd "$(dirname "$0")/.."
source firefox.txt
if [ ! -d firefox/.git ]; then
  git init -q firefox
  git -C firefox remote add origin https://github.com/mozilla-firefox/firefox.git
fi
git -C firefox fetch --depth 1 origin tag "$FIREFOX_TAG"
test "$(git -C firefox rev-parse "$FIREFOX_TAG^{commit}")" = "$FIREFOX_COMMIT"
git -C firefox checkout -q --detach "$FIREFOX_COMMIT"
