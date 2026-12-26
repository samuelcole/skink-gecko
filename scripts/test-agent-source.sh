#!/usr/bin/env bash
# Test checkout discovery and preflight without building Firefox or the agent.
set -euo pipefail
CDPATH= cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
tmp=$(cd "$tmp" && pwd -P)
root="$tmp/main checkout/gecko"
agent="$tmp/main checkout/skink-agent"
wt="$tmp/worktrees/ticket"
near="$tmp/worktrees/skink-agent"
configured="$tmp/configured checkout"
mkdir -p "$root/scripts" "$near" "$tmp/bin"
commit() { git -C "$1" -c user.name=Test -c user.email=test@example.invalid -c commit.gpgsign=false commit -qm "$2" --allow-empty; }
git init -q "$agent"
commit "$agent" pinned
cp scripts/build{,-agent}.sh "$root/scripts/"
git -C "$agent" rev-parse HEAD > "$root/agent.txt"
# Stand in for the first stage before mach. The attempted build must stop here.
printf '#!/usr/bin/env bash\nprintf "renderer: %%s\\n" "${SKINK_AGENT_SOURCE:-unset}"\nexit 42\n' > "$root/scripts/build-renderer.sh"
printf '#!/usr/bin/env bash\necho "unexpected slot request"\nexit 44\n' > "$root/scripts/slot.sh"
printf '#!/usr/bin/env bash\nexit 43\n' > "$tmp/bin/cmake"
printf '#!/usr/bin/env bash\necho "${TEST_UNAME:-Linux}"\n' > "$tmp/bin/uname"
chmod +x "$root/scripts/"*.sh "$tmp/bin/"*
git init -q "$near"
commit "$near" unrelated
git clone -q "$agent" "$configured"
git init -q "$root"
git -C "$root" add .
commit "$root" gecko
git -C "$root" worktree add -q --detach "$wt"
export PATH="$tmp/bin:$PATH" SKINK_AGENT_PLACE=1 SKINK_FIREFOX_DIR="$tmp/firefox"
unset SKINK_AGENT_SOURCE SKINK_SHARED_AGENT TEST_UNAME

failed=0
expect() {
  local label=$1 want_status=$2 want_output=$3 status=0 output
  shift 3
  output=$("$@" 2>&1) || status=$?
  if [[ $status == "$want_status" && $output == "$want_output" ]]; then
    echo "ok: $label"
  else
    printf 'FAIL: %s\n  expected (%s): %s\n  got (%s): %s\n' "$label" "$want_status" "$want_output" "$status" "$output"
    failed=1
  fi
}
for checkout in "$root" "$wt"; do
  lookup="$checkout/scripts/build-agent.sh"
  expect "$(basename "$checkout"): unset" 0 "$agent" "$lookup" --resolve-source
  expect "$(basename "$checkout"): valid setting wins" 0 "$configured" env SKINK_AGENT_SOURCE="$configured" "$lookup" --resolve-source
  expect "$(basename "$checkout"): wrong setting falls back" 0 "$agent" env SKINK_AGENT_SOURCE="$near" "$lookup" --resolve-source
done
mkdir "$configured/untracked"
expect 'a subdirectory is not a checkout' 0 "$agent" env SKINK_AGENT_SOURCE="$configured/untracked" "$lookup" --resolve-source
if ln -s "$root" "$tmp/link" && ln -s "$near" "$tmp/skink-agent" && [[ -L $tmp/link && -L $tmp/skink-agent ]]; then
  expect 'the printed path is the checkout Git checked' 0 "$agent" env SKINK_AGENT_SOURCE="$tmp/link/../skink-agent" "$lookup" --resolve-source
else
  echo 'skip: the filesystem did not create symlinks'
fi
lookup_with_cdpath() { cd "$wt" && CDPATH=. scripts/build-agent.sh --resolve-source; }
expect 'lookup prints just the source path even with CDPATH set' 0 "$agent" lookup_with_cdpath
expect 'faster build passes the discovered source to the renderer stage' 42 "renderer: $agent" "$wt/scripts/build.sh" --faster
git -C "$near" fetch -q "$agent" HEAD
expect 'worktree sibling wins once it has the pin' 0 "$near" "$lookup" --resolve-source

missing=0000000000000000000000000000000000000000
printf '%s\n' "$missing" > "$wt/agent.txt"
error="build-agent.sh: no skink-agent checkout with commit $missing; set SKINK_AGENT_SOURCE"
expect 'lookup with no source for the pin' 1 "$error" "$lookup" --resolve-source
expect 'faster build stops before the renderer if no source has the pin' 1 "$error" "$wt/scripts/build.sh" --faster
expect 'build stops before requesting a slot if no source has the pin' 1 "$error" env -u SKINK_FIREFOX_DIR "$wt/scripts/build.sh"

# Windows builds the agent separately; a missing pin must not block Firefox.
expect 'Windows reaches the renderer without an agent checkout' 42 'renderer: unset' env TEST_UNAME=MINGW64_NT "$wt/scripts/build.sh"
exit "$failed"
