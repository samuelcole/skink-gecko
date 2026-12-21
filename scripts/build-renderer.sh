#!/usr/bin/env bash
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
cd "$repo"
source goose.txt
test "$(git -C goose rev-parse HEAD)" = "$GOOSE_COMMIT"
ff=${SKINK_FIREFOX_DIR:-$PWD/firefox}
out="$ff/browser/base/content/skink/ui"
next_out="$ff/browser/base/content/skink/next"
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

# The new UI's own bundle (behind skink.ui.next; SKK-428), entirely separate
# from the goose-derived build above: ui/vite.config.ts resolves nothing
# from ./goose, so this never touches it.
cd "$repo/ui"
if [ ! -d node_modules ] || [ package-lock.json -nt node_modules ]; then
  npm ci
fi
# Not emptied: $next_out already has shell.xhtml, copied there from src/ by
# scripts/apply.sh/slot.sh, like every other Skink chrome file (see
# ui/vite.config.ts's own comment on emptyOutDir).
npm run build -- --outDir "$next_out"
