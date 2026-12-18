#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
source goose.txt
test "$(git -C goose rev-parse HEAD)" = "$GOOSE_COMMIT"
ff=${SKINK_FIREFOX_DIR:-$PWD/firefox}
out="$ff/browser/base/content/skink/ui"
cd goose
source bin/activate-hermit >/dev/null
node ../scripts/voice/compile.mjs "$ff/browser/base/content/skink/directCommand.mjs"
cd ui
pnpm install --frozen-lockfile
pnpm --filter @aaif/goose-acp-client run build
cd desktop
pnpm run i18n:compile
node ../../../scripts/services/build.mjs "$ff/browser/actors/SkinkServices.sys.mjs"
node ../../../scripts/renderer/build.mjs "$out"
