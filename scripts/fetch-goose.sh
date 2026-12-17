#!/usr/bin/env bash
# Fetch the pinned goose (Skink's agent) into ./goose (shallow).
set -euo pipefail
cd "$(dirname "$0")/.."
source goose.txt
if [ ! -d goose/.git ]; then
  git init -q goose
  git -C goose remote add origin "$GOOSE_REPO"
fi
git -C goose fetch --depth 1 origin "$GOOSE_COMMIT"
git -C goose checkout -q --detach "$GOOSE_COMMIT"
