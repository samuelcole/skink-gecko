#!/usr/bin/env bash
set -euo pipefail
# Git's bash on Windows has sha256sum but not shasum.
command -v shasum >/dev/null || shasum() { shift 2; sha256sum "$@"; }
repo=$(cd "$(dirname "$0")/.." && pwd)
cd "$repo"
source goose.txt
test "$(git -C goose rev-parse HEAD)" = "$GOOSE_COMMIT"
ff=${SKINK_FIREFOX_DIR:-$PWD/firefox}
out="$ff/browser/base/content/skink/ui"
next_out="$ff/browser/base/content/skink/next"
cd goose
# Hermit doesn't run on Windows; there, node and pnpm at goose's versions come from PATH.
case "$(uname)" in MINGW*|MSYS*) ;; *) source bin/activate-hermit >/dev/null ;; esac
node ../scripts/voice/compile.mjs "$ff/browser/base/content/skink/directCommand.mjs"
cd ui
pnpm install --frozen-lockfile
pnpm --filter @aaif/goose-acp-client run build
cd desktop
pnpm run i18n:compile
node ../../../scripts/renderer/build.mjs "$out"

# The services and new window use ui/'s locked dependencies. Only the
# old window's linked-site apps need a template from the pinned checkout.
cd "$repo/ui"
# Reinstall when package.json or the lockfile changed since the last
# successful install (a content stamp, not file times: a failed npm ci
# leaves a partial node_modules newer than the lockfile).
stamp=$(cat package.json package-lock.json | shasum -a 256 | cut -d' ' -f1)
if [ "$(cat node_modules/.skink-install 2>/dev/null)" != "$stamp" ]; then
  npm ci
  echo "$stamp" > node_modules/.skink-install
fi
node ../scripts/services/build.mjs "$ff/browser/actors/SkinkServices.sys.mjs" \
  "$repo/goose/crates/goose/src/acp/templates/mcp_app_proxy.html"
# Its own folder, emptied by each build; shell.xhtml sits beside it.
npm run build -- --outDir "$next_out/bundle"
