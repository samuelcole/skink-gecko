#!/usr/bin/env bash
# Build, sign, notarize and check a Skink Gecko release on this Mac, from the
# commit checked out here. With --publish, also publish it as a GitHub
# pre-release; without it, stop with the signed zips in dist/. --build gives an
# unpublished build a higher number, to test updating from one to the next.
#
#   scripts/release.sh [--publish | --build <N>]
#
# Needs, on an Apple silicon Mac:
#   - a "Developer ID Application" certificate for Skink's Apple team in the
#     keychain (SKINK_SIGNING_IDENTITY picks another);
#   - an App Store Connect API key for notarization: SKINK_NOTARY_KEY (the
#     .p8 file's path), SKINK_NOTARY_KEY_ID and SKINK_NOTARY_ISSUER; the README's
#     "Make a release" section says how to create one;
#   - a skink-agent checkout with the commit in agent.txt (SKINK_AGENT_SOURCE,
#     default ../skink-agent) and goose (scripts/fetch-goose.sh);
#   - for --publish, `gh` signed in with permission to create releases.
# The build runs in a shared build slot (scripts/build.sh): about 25 minutes the
# first time on a slot, incremental after that.
set -euo pipefail
cd "$(dirname "$0")/.."
publish= build=
usage() { echo "usage: scripts/release.sh [--publish | --build <N>]" >&2; exit 2; }
case "$#:${1:-}" in
  0:) ;;
  1:--publish) publish=1 ;;
  2:--build) build=$2; [[ $build =~ ^[1-9][0-9]{0,8}$ ]] || usage ;;
  *) usage ;;
esac
repo=samuelcole/skink-gecko
fail() { echo "release.sh: $*" >&2; exit 1; }

export SKINK_SIGNING_IDENTITY=${SKINK_SIGNING_IDENTITY:-Developer ID Application}

# Check everything before the long build, so a missing piece fails in seconds.
[ "$(uname -m)" = arm64 ] || fail "needs an Apple silicon Mac (the memory runtime is arm64)"
[ -z "$(git status --porcelain)" ] || fail "the checkout has uncommitted or untracked changes"
git fetch -q origin main
head=$(git rev-parse HEAD)
git merge-base --is-ancestor "$head" origin/main ||
  fail "$head isn't on origin/main; release only merged, pushed commits"
[ -d goose ] || fail "goose is missing; run scripts/fetch-goose.sh"
agent=${SKINK_AGENT_SOURCE:-../skink-agent}
git -C "$agent" cat-file -e "$(cat agent.txt)^{commit}" 2>/dev/null ||
  fail "no skink-agent checkout with commit $(cat agent.txt) at $agent; set SKINK_AGENT_SOURCE"
SKINK_AGENT_SOURCE=$(cd "$agent" && pwd -P)
export SKINK_AGENT_SOURCE
security find-identity -v -p codesigning | grep -qF "\"$SKINK_SIGNING_IDENTITY" ||
  fail "no \"$SKINK_SIGNING_IDENTITY\" certificate in the keychain"
if [ -n "$publish" ]; then
  gh auth status >/dev/null 2>&1 || fail "gh isn't signed in; run: gh auth login"
fi
[ -n "${SKINK_NOTARY_KEY:-}" ] || fail "SKINK_NOTARY_KEY unset: path to the App Store Connect API key (.p8)"
scripts/check-notary-key.sh "$SKINK_NOTARY_KEY"
[ -n "${SKINK_NOTARY_KEY_ID:-}" ] || fail "SKINK_NOTARY_KEY_ID unset"
[ -n "${SKINK_NOTARY_ISSUER:-}" ] || fail "SKINK_NOTARY_ISSUER unset"
xcrun notarytool history --key "$SKINK_NOTARY_KEY" --key-id "$SKINK_NOTARY_KEY_ID" --issuer "$SKINK_NOTARY_ISSUER" >/dev/null 2>&1 ||
  fail "notarytool rejected the API key; check SKINK_NOTARY_KEY/_KEY_ID/_ISSUER"

# Release numbers follow the published build-<N> tags.
last=$(git ls-remote --tags origin 'refs/tags/build-*' | sed -n 's|.*refs/tags/build-\([0-9][0-9]*\)$|\1|p' | sort -n | tail -1)
next=$(( ${last:-0} + 1 ))
[ -z "$build" ] || [ "$build" -ge "$next" ] || fail "build $build isn't newer than the last published build, ${last:-0}"
export SKINK_BUILD_NUMBER=${build:-$next}
# The physical path: /var is a link to /private/var, and memory-archive.sh
# rejects runtime links that resolve outside the runtime's own path.
SKINK_WORK_DIR=$(cd "$(mktemp -d)" && pwd -P)
export SKINK_WORK_DIR
trap 'rm -rf "$SKINK_WORK_DIR"' EXIT
echo "release.sh: build $SKINK_BUILD_NUMBER from $head"

# mach logs its whole environment; the build has no use for the notary credentials.
env -u SKINK_NOTARY_KEY -u SKINK_NOTARY_KEY_ID -u SKINK_NOTARY_ISSUER scripts/build.sh
scripts/check.sh "dist/Skink Gecko.app"
# The app records the memory archive's digest, so the archive comes before signing.
scripts/prepare-memory.sh
SKINK_MARK_USAGE_RELEASE=1 scripts/memory-archive.sh
# Before notarizing: Python's packages set their own oldest macOS, and a new version can raise it.
python3 scripts/check-macos.py "dist/Skink Gecko.app" dist/Skink-Memory.zip
scripts/sign.sh

# Check what a downloader and an installed copy get: a fresh extraction of each zip, with the memory archive beside it.
fresh="$SKINK_WORK_DIR/fresh"
mkdir "$fresh"
ditto -x -k dist/Skink.zip "$fresh"
ditto -x -k dist/Skink-Gecko.zip "$fresh"
cp dist/Skink-Memory.zip "$fresh/"
scripts/check.sh "$fresh/Skink.app" --signed
scripts/check.sh "$fresh/Skink Gecko.app" --signed
diff -r "$fresh/Skink.app" "$fresh/Skink Gecko.app" || fail "the two zips hold different apps"

if [ -z "$publish" ]; then
  echo "release.sh: build $SKINK_BUILD_NUMBER is signed and checked in dist/. Not published (no --publish)."
  exit 0
fi
source firefox.txt
tag="build-$SKINK_BUILD_NUMBER"
gh release create "$tag" dist/Skink.zip dist/Skink-Gecko.zip dist/Skink-Memory.zip --repo "$repo" --prerelease --target "$head" \
  --title "Skink $SKINK_BUILD_NUMBER" \
  --notes "Built from Firefox ${FIREFOX_TAG} with Skink's changes at ${head}. Memory downloads separately when you turn it on."
echo "release.sh: published $tag"
