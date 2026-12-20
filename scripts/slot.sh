#!/usr/bin/env bash
# Shared Firefox build slots.
#
# A worktree holds only Skink's files. Its builds run in one of a few shared
# Firefox trees (slots), so disk use stays the same however many worktrees
# exist. Each slot is a shallow Firefox clone with its own objdir.
#
#   scripts/slot.sh run [--] <command...>
#       Wait for a free slot, set its tree to the pinned Firefox release plus
#       this worktree's src/, branding/ and patches/, then run the command in
#       that tree with SKINK_FIREFOX_DIR and SKINK_SLOT set. The slot stays
#       locked until the command exits.
#   scripts/slot.sh sync
#       The same, with no command: leave the tree synced and print its path.
#   scripts/slot.sh status
#       List the slots, which worktree each was last synced from, and whether
#       it's busy.
#
# Syncing touches only files whose content differs from the slot's last sync,
# so a build after switching worktrees is incremental, not full.
#
# SKINK_SLOT_ROOT (default ~/Code/skink-gecko-builds) and SKINK_SLOT_COUNT
# (default 2) choose where the slots live and how many there are.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd -P)
self="$repo/scripts/slot.sh"
root=${SKINK_SLOT_ROOT:-$HOME/Code/skink-gecko-builds}
count=${SKINK_SLOT_COUNT:-2}
busy=75 # lockf's exit code when the lock is taken

# The slot tree's commit for this worktree: the pinned release, then src/,
# then the unofficial branding copied to skink with branding/ over it, then
# the patches. The same steps, in the same order, as scripts/apply.sh.
overlay_commit() {
  local tree=$1 stage index
  stage=$(mktemp -d)
  index=$(mktemp)
  rm -f "$index"
  (
    export GIT_DIR="$tree/.git" GIT_INDEX_FILE="$index"
    export GIT_AUTHOR_NAME=skink-slot GIT_AUTHOR_EMAIL=skink-slot@localhost
    export GIT_COMMITTER_NAME=skink-slot GIT_COMMITTER_EMAIL=skink-slot@localhost
    export GIT_AUTHOR_DATE="2000-01-01T00:00:00Z" GIT_COMMITTER_DATE="2000-01-01T00:00:00Z"
    git read-tree "$FIREFOX_COMMIT"
    cp -R "$repo/src/." "$stage/"
    mkdir -p "$stage/browser/branding/skink"
    git archive "$FIREFOX_COMMIT:browser/branding/unofficial" | tar -x -C "$stage/browser/branding/skink"
    cp -R "$repo/branding/." "$stage/browser/branding/skink/"
    git --work-tree="$stage" add -f --ignore-removal .
    git apply --cached --whitespace=nowarn "$repo"/patches/*.patch
    git commit-tree -p "$FIREFOX_COMMIT" -m "Skink overlay from $repo" "$(git write-tree)"
  )
  rm -rf "$stage" "$index"
}

# Runs with the slot's lock held.
locked() {
  local slot=$1 tree commit dirty
  shift
  tree="$slot/firefox"
  source "$repo/firefox.txt"
  if [ ! -d "$tree/.git" ]; then
    echo "slot.sh: first use of $slot; fetching Firefox ($FIREFOX_TAG)" >&2
    git init -q "$tree"
    git -C "$tree" remote add origin https://github.com/mozilla-firefox/firefox.git
  fi
  if ! git -C "$tree" cat-file -e "$FIREFOX_COMMIT^{commit}" 2>/dev/null; then
    git -C "$tree" fetch -q --depth 1 origin tag "$FIREFOX_TAG"
    test "$(git -C "$tree" rev-parse "$FIREFOX_TAG^{commit}")" = "$FIREFOX_COMMIT"
  fi
  commit=$(overlay_commit "$tree")
  if git -C "$tree" rev-parse -q --verify HEAD >/dev/null; then
    dirty=$(git -C "$tree" status --porcelain --untracked-files=no)
    if [ -n "$dirty" ]; then
      echo "slot.sh: discarding edits made directly in $tree (edit src/ in the worktree instead):" >&2
      echo "$dirty" >&2
    fi
  fi
  git -C "$tree" checkout -q -f --detach "$commit"
  printf '%s\n' "$repo" >"$slot/owner"
  echo "slot.sh: $repo -> $slot" >&2
  if [ $# -eq 0 ]; then
    echo "$tree"
    return 0
  fi
  # Every command runs as AGENTS.md asks of builds: low priority, capped jobs,
  # and a stripped environment, because mach's logs record the whole
  # environment. Skink's own settings (SKINK_*, SHERPA_ONNX_*) pass through,
  # except the notarization credentials, which mach never needs;
  # pass anything else inside the command with `env NAME=value`.
  local keep=(HOME="$HOME" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" USER="${USER:-}" LANG="${LANG:-en_US.UTF-8}"
    MOZ_PARALLEL_BUILD="${MOZ_PARALLEL_BUILD:-6}" CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-6}"
    MOZCONFIG="${MOZCONFIG:-$repo/mozconfig}" SKINK_SLOT="$slot" SKINK_FIREFOX_DIR="$tree")
  [ -n "${MOZBUILD_STATE_PATH:-}" ] && keep+=(MOZBUILD_STATE_PATH="$MOZBUILD_STATE_PATH")
  local name
  while IFS= read -r name; do
    case "$name" in SKINK_SLOT | SKINK_FIREFOX_DIR | SKINK_NOTARY_*) continue ;; esac
    keep+=("$name=${!name}")
  done < <(compgen -e | grep -E '^(SKINK_|SHERPA_ONNX_)' || true)
  local rc=0
  (cd "$tree" && nice -n 15 env -i "${keep[@]}" "$@") || rc=$?
  # Keep the command's own failure apart from "slot busy".
  [ "$rc" -eq "$busy" ] && rc=1
  return "$rc"
}

# Slots in the order to try them: the one this worktree used last (its build
# is the most incremental), then the least recently used.
slot_order() {
  local i slot owner mtime
  for i in $(seq 1 "$count"); do
    slot="$root/slot-$i"
    mkdir -p "$slot"
    owner=
    mtime=0
    if [ -f "$slot/owner" ]; then
      owner=$(cat "$slot/owner")
      mtime=$(stat -f %m "$slot/owner")
    fi
    if [ "$owner" = "$repo" ]; then
      echo "0 0 $slot"
    else
      echo "1 $mtime $slot"
    fi
  done | sort -k1,1n -k2,2n | cut -d' ' -f3-
}

claim() {
  local slot rc waited=
  while :; do
    while IFS= read -r slot; do
      rc=0
      lockf -k -s -t 0 "$slot/lock" "$self" __locked "$slot" "$@" || rc=$?
      [ "$rc" -ne "$busy" ] && return "$rc"
    done < <(slot_order)
    if [ -z "$waited" ]; then
      echo "slot.sh: all $count slots are busy; waiting for one" >&2
      waited=1
    fi
    sleep 15
  done
}

status() {
  local i slot owner state size
  for i in $(seq 1 "$count"); do
    slot="$root/slot-$i"
    [ -d "$slot" ] || { echo "slot-$i: unused"; continue; }
    owner=$(cat "$slot/owner" 2>/dev/null || echo "-")
    if lockf -k -s -t 0 "$slot/lock" true; then state=free; else state=busy; fi
    size=$(du -sh "$slot" 2>/dev/null | cut -f1)
    echo "slot-$i: $state, $size, last synced from $owner"
  done
}

cmd=${1:-}
[ $# -gt 0 ] && shift
case "$cmd" in
  __locked) locked "$@" ;;
  run)
    [ "${1:-}" = "--" ] && shift
    [ $# -gt 0 ] || { echo "usage: scripts/slot.sh run [--] <command...>" >&2; exit 2; }
    claim "$@"
    ;;
  sync) claim ;;
  status) status ;;
  *)
    echo "usage: scripts/slot.sh run [--] <command...> | sync | status" >&2
    exit 2
    ;;
esac
