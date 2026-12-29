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
#       locked until the command exits. Use it for what builds or needs a
#       build: scripts/build.sh, ./mach build, mochitests.
#   scripts/slot.sh tool [--] <command...>
#       Run a command that needs Firefox's source tools but no build, such as
#       `./mach python` for a rendered check or `./mach macos-sign`. It runs in
#       a source tree that every worktree shares and nothing builds in, beside
#       other tools and builds, up to SKINK_TOOL_COUNT at once. The tree has the
#       pinned release and the signing patch, not this worktree's src/.
#   scripts/slot.sh model [--] <command...>
#       Run a command holding a place in the real-model test queue: a bare
#       semaphore, no Firefox tree, up to SKINK_MODEL_COUNT at once. A
#       real-model test run takes a place before it loads a model and frees
#       it once the model is no longer in use (see scripts/model_place.py),
#       so GPU-bound runs take turns instead of all landing at once.
#   scripts/slot.sh model --hold
#       Prints `ready` on stdout once it holds a place, then holds it until
#       stdin reaches EOF. scripts/model_place.py drives this from a test.
#   scripts/slot.sh agent [--] <command...>
#       Run a command holding a place in the skink-agent build queue: a bare
#       semaphore, no Firefox tree, up to SKINK_AGENT_COUNT at once.
#       Compiling skink-agent (llama.cpp, cmake) is CPU-bound work that
#       doesn't belong in the model queue (GPU-bound) or in a build slot
#       (scripts/build-agent.sh takes a place itself when it has to
#       compile). No --hold: nothing needs to park here without a command.
#   scripts/slot.sh sync
#       The same, with no command: leave the tree synced and print its path.
#   scripts/slot.sh status [--size]
#       List the slots, which worktree each was last synced from, whether
#       it's busy, the tools and model places running, and who is waiting.
#       --size adds how big each slot is. Measuring reads every file name in
#       a 22 GB tree, about 4 s of CPU a slot, so ask only when you need it.
#
# Waiting jobs are served in the order they asked. A model waiter's message
# names the current holders and repeats every 60 seconds with the time
# waited.
#
# Syncing touches only files whose content differs from the slot's last sync,
# so a build after switching worktrees is incremental, not full.
#
# SKINK_SLOT_ROOT (default ~/Code/skink-gecko-builds) and SKINK_SLOT_COUNT
# (default 2) choose where the slots live and how many there are.
# SKINK_TOOL_COUNT (default 8) is how many tools may run at once.
# SKINK_MODEL_COUNT (default 3) is how many real-model test runs may load a
# model at once, and SKINK_AGENT_COUNT (default 2) how many skink-agent
# compiles. Both were measured on an 18-core, 48 GB Mac busy with other builds.
# Four real-model tests started together took 81, 55, 46 and 32 s with 1 to 4
# places; none failed and replies took 5 s at most, but free memory fell to 41%
# with 3 and 32% with 4. Three cold compiles finished after 278, 273 and 328 s
# on average with 1 to 3 places. To measure again, start the same runs together
# with the variable set to each count, and compare failures, times and
# `memory_pressure`.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd -P)
self="$repo/scripts/slot.sh"
root=${SKINK_SLOT_ROOT:-$HOME/Code/skink-gecko-builds}
count=${SKINK_SLOT_COUNT:-2}
tool_count=${SKINK_TOOL_COUNT:-8}
model_count=${SKINK_MODEL_COUNT:-3}
agent_count=${SKINK_AGENT_COUNT:-2}
for n in "$count" "$tool_count" "$model_count" "$agent_count"; do
  case "$n" in
    '' | *[!0-9]* | 0*) echo "slot.sh: a SKINK_*_COUNT must be a whole number, 1 or more, not '$n'" >&2; exit 2 ;;
  esac
done
busy=75 # lockf's exit code when the lock is taken
# The patches that change what a tool does: macos-sign reads its signing
# config from the tree.
tool_patches=("$repo/patches/sign-agent.patch")
# macos-sign runs only in a tree configured for Firefox. Configuring compiles
# nothing.
tool_mozconfig="ac_add_options --enable-application=browser
ac_add_options --enable-bootstrap
mk_add_options MOZ_OBJDIR=@TOPSRCDIR@/obj-tools"

# Fetch the pinned release into a tree that may not exist yet, from the given
# local repo if there is one.
fetch_firefox() {
  local tree=$1 from=${2:-origin}
  if [ ! -d "$tree/.git" ]; then
    git init -q "$tree"
    git -C "$tree" remote add origin https://github.com/mozilla-firefox/firefox.git
  fi
  if ! git -C "$tree" cat-file -e "$FIREFOX_COMMIT^{commit}" 2>/dev/null; then
    git -C "$tree" fetch -q --depth 1 "$from" tag "$FIREFOX_TAG"
    test "$(git -C "$tree" rev-parse "$FIREFOX_TAG^{commit}")" = "$FIREFOX_COMMIT"
  fi
}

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

# Runs with the slot's lock held. The next waiting job can look for a slot now.
locked() {
  local slot=$1 ticket=$2 tree commit dirty
  shift 2
  rm -f "$ticket"
  tree="$slot/firefox"
  source "$repo/firefox.txt"
  [ -d "$tree/.git" ] || echo "slot.sh: first use of $slot; fetching Firefox ($FIREFOX_TAG)" >&2
  fetch_firefox "$tree"
  # What scripts/build.sh may keep this build for. Read before the sync and
  # compared again after the build, so no edit in between can go unnoticed.
  python3 "$repo/scripts/overlay.py" key >"$slot/base-key" 2>/dev/null || rm -f "$slot/base-key"
  commit=$(set -e; overlay_commit "$tree") # bash drops -e inside $(...)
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
  run_in "$tree" SKINK_SLOT="$slot" SKINK_FIREFOX_DIR="$tree" -- "$@"
}

# run_in <tree> [NAME=value...] -- <command...>
# Every command runs as AGENTS.md asks of builds: low priority, capped jobs,
# and a stripped environment, because mach's logs record the whole
# environment. Skink's own settings (SKINK_*, SHERPA_ONNX_*) pass through,
# except the notarization credentials, which mach never needs;
# pass anything else inside the command with `env NAME=value`.
run_in() {
  local tree=$1 name rc=0
  shift
  local keep=(HOME="$HOME" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" USER="${USER:-}" LANG="${LANG:-en_US.UTF-8}"
    MOZ_PARALLEL_BUILD="${MOZ_PARALLEL_BUILD:-6}" CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-6}"
    MOZCONFIG="${MOZCONFIG:-$repo/mozconfig}")
  while [ "$1" != "--" ]; do keep+=("$1"); shift; done
  shift
  [ -n "${MOZBUILD_STATE_PATH:-}" ] && keep+=(MOZBUILD_STATE_PATH="$MOZBUILD_STATE_PATH")
  while IFS= read -r name; do
    case "$name" in SKINK_SLOT | SKINK_FIREFOX_DIR | SKINK_NOTARY_*) continue ;; esac
    keep+=("$name=${!name}")
  done < <(compgen -e | grep -E '^(SKINK_|SHERPA_ONNX_)' || true)
  (cd "$tree" && nice -n 15 env -i "${keep[@]}" "$@") || rc=$?
  # Keep the command's own failure apart from "slot busy".
  [ "$rc" -eq "$busy" ] && rc=1
  return "$rc"
}

# The shared tools tree for this worktree's pinned release and signing patch.
# Tools use it at the same time, so it's never changed once it's ready: another
# release or patch gets its own tree.
tools_tree() {
  local key
  key=$({ echo "$FIREFOX_COMMIT"; echo "$tool_mozconfig"; cat "${tool_patches[@]}"; } | shasum -a 256 | cut -c1-12)
  echo "$root/tools/firefox-$key"
}

# Runs with the tools' creation lock held.
make_tools() {
  local tree=$1 slot from=origin index commit
  [ -f "$tree.ready" ] && return 0
  echo "slot.sh: first use of $tree; checking out and configuring Firefox (about 6 GB)" >&2
  rm -rf "$tree" # left by a run that was stopped partway
  for slot in "$root"/slot-*/firefox; do
    git -C "$slot" cat-file -e "$FIREFOX_COMMIT^{commit}" 2>/dev/null && from=$slot && break
  done
  fetch_firefox "$tree" "$from"
  index=$(mktemp)
  rm -f "$index"
  commit=$(
    set -e # bash drops it inside $(...)
    export GIT_DIR="$tree/.git" GIT_INDEX_FILE="$index"
    export GIT_AUTHOR_NAME=skink-slot GIT_AUTHOR_EMAIL=skink-slot@localhost
    export GIT_COMMITTER_NAME=skink-slot GIT_COMMITTER_EMAIL=skink-slot@localhost
    git read-tree "$FIREFOX_COMMIT"
    git apply --cached --whitespace=nowarn "${tool_patches[@]}"
    git commit-tree -p "$FIREFOX_COMMIT" -m "Skink tools tree" "$(git write-tree)"
  )
  rm -f "$index"
  git -C "$tree" checkout -q -f --detach "$commit"
  # mach sets up its Python environment on first use; do that once, alone.
  echo "$tool_mozconfig" >"$tree.mozconfig"
  run_in "$tree" MOZCONFIG="$tree.mozconfig" -- ./mach configure >&2
  run_in "$tree" MOZCONFIG="$tree.mozconfig" -- ./mach python -c '' >&2
  touch "$tree.ready"
}

# Runs with one of the tool locks held.
tool_locked() {
  local slot=$1 ticket=$2 tree
  shift 2
  rm -f "$ticket"
  echo "$repo" >"$slot/owner"
  source "$repo/firefox.txt"
  tree=$(tools_tree)
  [ -f "$tree.ready" ] || lockf -k -s "$root/tools/create.lock" "$self" __make_tools "$tree"
  if [ -n "$(git --no-optional-locks -C "$tree" status --porcelain --untracked-files=no)" ]; then
    echo "slot.sh: $tree was edited, and other tools share it. Once none are running, delete it and $tree.ready; the next tool makes a new one." >&2
    return 1
  fi
  run_in "$tree" MOZCONFIG="$tree.mozconfig" -- "$@"
}

# Runs with a place's lock held in the model or agent queue: a bare
# semaphore, not a Firefox tree. No run_in, so the command keeps the caller's
# environment and priority: a real-model run needs ordinary priority, and an
# agent compile started by build.sh is already at low priority.
place_locked() {
  local kind=$1 slot=$2 ticket=$3 var label rc=0
  shift 3
  rm -f "$ticket"
  case "$kind" in
    model) var=SKINK_MODEL_PLACE; label=${SKINK_MODEL_LABEL:-} ;;
    agent) var=SKINK_AGENT_PLACE; label=${SKINK_AGENT_LABEL:-} ;;
  esac
  printf '%s\n' "$repo" "$label" "$$" "$(date +%s)" >"$slot/owner"
  export "$var=$slot"
  if [ "$kind" = model ] && [ "${1:-}" = --hold ] && [ $# -eq 1 ]; then
    echo ready
    # Holds until stdin reaches EOF (release, or the client dying). A plain
    # blocking read, not a poll: bash 3.2's `read -t` can't tell EOF from a
    # timeout.
    while IFS= read -r _; do :; done
  else
    # Map the command's own exit 75 away from "busy" (as run_in does for
    # run and tool), or a command that happens to exit 75 would look like a
    # lock conflict to claim() below and get silently retried elsewhere.
    "$@" || rc=$?
    [ "$rc" -eq "$busy" ] && rc=1
    return "$rc"
  fi
}
model_locked() { place_locked model "$@"; }
agent_locked() { place_locked agent "$@"; }

# Slots in the order to try them: the one this worktree used last (its build
# is the most incremental), then the least recently used.
build_order() {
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

# When a process started, which tells it apart from a later one with its PID.
started() { LC_ALL=C TZ=UTC ps -o lstart= -p "$1" | xargs; }

# Runs with the queue's lock held: take the next number for a waiting job.
# A ticket's lines are the job's PID, its start time, when it asked, and its
# worktree. macOS doesn't grant a file lock in the order it was asked for, so
# the order is kept here.
take_ticket() {
  local queue=$1 pid=$2 n ticket
  n=$(($(cat "$queue/last" 2>/dev/null || echo 0) + 1))
  echo "$n" >"$queue/last" # first, so a kill here skips a number instead of reusing it
  ticket=$(printf '%s/%012d' "$queue" "$n")
  printf '%s\n' "$pid" "$(started "$pid")" "$(date +%s)" "$repo" >"$queue/new"
  mv "$queue/new" "$ticket"
  echo "$ticket"
}

# The queue's live tickets, first in line first. A job that was killed leaves
# its ticket behind; drop it. A suspended job keeps its ticket, but the line
# moves past it.
tickets() {
  local ticket pid start
  for ticket in "$1"/[0-9]*; do
    { read -r pid && read -r start; } 2>/dev/null <"$ticket" || continue
    if [ "$start" = "$(started "$pid")" ]; then
      case $(ps -o stat= -p "$pid") in T*) ;; *) echo "$ticket" ;; esac
    else
      rm -f "$ticket"
    fi
  done
}

# "a" or "an", for a kind name in a sentence. Only "agent" needs "an"; every
# other kind here (build, tool, model) starts with a consonant.
article() { case "$1" in agent) echo an ;; *) echo a ;; esac; }

ticket=
# claim build|tool|model|agent <command...>: wait in line for a lock, then
# run the command with it held.
claim() {
  local kind=$1 queue="$root/waiting/$1" entry=__locked slot rc waited= last_msg=0 now pos start_ppid=$PPID hold= ppid
  shift
  case "$kind" in
    tool) entry=__tool_locked ;;
    model) entry=__model_locked ;;
    agent) entry=__agent_locked ;;
  esac
  # Only a --hold waiter leaves the line on its own if its parent dies: a
  # backgrounded `model -- <command>` keeps its place like run and tool do,
  # even once the shell that started it exits.
  [ "$kind" = model ] && [ "${1:-}" = --hold ] && [ $# -eq 1 ] && hold=1
  mkdir -p "$queue" "$root/tools" "$root/models" "$root/agent-builds"
  trap 'rm -f "$ticket"' EXIT
  # The caller's real stdin, saved before the order list below takes over
  # fd 0: without this, a command run through run, tool or model gets the
  # list of places as its own stdin instead.
  if ! { exec 8<&0; } 2>/dev/null; then
    [ -z "$hold" ] || { echo "slot.sh: --hold needs a pipe on stdin, held open for as long as the place is wanted" >&2; exit 2; }
    exec 8</dev/null # no stdin at all: give the command an empty one
  fi
  while :; do
    [ -e "$ticket" ] || ticket=$(lockf -k -s "$queue/lock" "$self" __ticket "$queue" $$)
    if [ -n "$hold" ]; then
      # An empty ps result (the command is slow or briefly unavailable
      # under load) means "unknown", not "parent gone": only a definite,
      # different ppid says the --hold client died.
      ppid=$(ps -o ppid= -p $$ 2>/dev/null | tr -d ' ') || ppid=
      if [ -n "$ppid" ] && [ "$ppid" != "$start_ppid" ]; then
        # Dead --hold client, still queued: leave rather than wait for a
        # place nobody still wants (a held place's client dying is instead
        # caught by place_locked's stdin read, below).
        exit 1
      fi
    fi
    if [ "$(tickets "$queue" | sed 1q)" = "$ticket" ]; then
      while IFS= read -r slot; do
        rc=0
        lockf -k -s -t 0 "$slot/lock" "$self" "$entry" "$slot" "$ticket" "$@" <&8 || rc=$?
        [ "$rc" -ne "$busy" ] && return "$rc"
      done < <("${kind}_order")
    fi
    now=$(date +%s)
    if [ "$kind" = model ] || [ "$kind" = agent ]; then
      if [ -z "$waited" ] || [ $((now - last_msg)) -ge 60 ]; then
        # Under set -e, a plain `pos=$(tickets | grep ...)` would exit the
        # whole waiter if the ticket is briefly missing from that listing
        # (an overloaded Mac's `ps` inside tickets() can be slow); fall back
        # to "?" instead of treating that as fatal.
        pos=$(tickets "$queue" | grep -n -F "$ticket" | cut -d: -f1) || pos=?
        echo "slot.sh: waiting for $(article "$kind") $kind place, number $pos in line, $(( (now - $(sed -n 3p "$ticket" 2>/dev/null || echo "$now")) / 60 )) min waited. Held by: $(place_holders "$kind")" >&2
        last_msg=$now
        waited=1
      fi
    elif [ -z "$waited" ]; then
      echo "slot.sh: waiting for a $kind slot, number $(tickets "$queue" | grep -n -F "$ticket" | cut -d: -f1) in line" >&2
      waited=1
    fi
    sleep 1
  done
}

tool_order() {
  local i
  for i in $(seq 1 "$tool_count"); do
    mkdir -p "$root/tools/$i"
    echo "$root/tools/$i"
  done
}

# Semaphore places in order, for "model" or "agent": fixed-size pools, each
# under its own root.
place_order() {
  local kind=$1 dir count i
  case "$kind" in
    model) dir="$root/models" count=$model_count ;;
    agent) dir="$root/agent-builds" count=$agent_count ;;
  esac
  for i in $(seq 1 "$count"); do
    mkdir -p "$dir/$i"
    echo "$dir/$i"
  done
}
model_order() { place_order model; }
agent_order() { place_order agent; }

is_free() { lockf -k -s -t 0 "$1/lock" true; }

# The current holders of a model or agent queue, for a waiting message and
# for status: each place's worktree, label and minutes held,
# semicolon-separated.
place_holders() {
  local kind=$1 slot owner label pid start out=() item result=
  while IFS= read -r slot; do
    if ! is_free "$slot"; then
      { read -r owner && read -r label && read -r pid && read -r start; } 2>/dev/null <"$slot/owner" || continue
      out+=("$owner${label:+ ($label)}, $(( ($(date +%s) - start) / 60 )) min")
    fi
  done < <(place_order "$kind")
  for item in "${out[@]:-}"; do
    [ -z "$item" ] && continue
    result="${result:+$result; }$item"
  done
  echo "${result:-none}"
}

status() {
  local sizes=${1:-} i slot owner state size kind ticket pid start asked
  for i in $(seq 1 "$count"); do
    slot="$root/slot-$i"
    [ -d "$slot" ] || { echo "slot-$i: unused"; continue; }
    owner=$(cat "$slot/owner" 2>/dev/null || echo "-")
    if is_free "$slot"; then state=free; else state=busy; fi
    { size=; [ -z "$sizes" ] || size=" $(du -sh "$slot" 2>/dev/null | cut -f1),"; echo "slot-$i: $state,$size last synced from $owner"; } &
  done
  wait
  while IFS= read -r slot; do
    if is_free "$slot"; then echo "tool-${slot##*/}: free"; else echo "tool-${slot##*/}: running, for $(cat "$slot/owner" 2>/dev/null || echo -)"; fi
  done < <(tool_order)
  for kind in model agent; do
    while IFS= read -r slot; do
      if is_free "$slot"; then
        echo "$kind-${slot##*/}: free"
      else
        { read -r owner && read -r label && read -r pid && read -r start; } 2>/dev/null <"$slot/owner" || { echo "$kind-${slot##*/}: busy"; continue; }
        echo "$kind-${slot##*/}: held by $owner${label:+ ($label)}, PID $pid, $((($(date +%s) - start) / 60)) min"
      fi
    done < <(place_order "$kind")
  done
  for kind in build tool model agent; do
    while IFS= read -r ticket; do
      { read -r pid && read -r start && read -r asked && read -r owner; } 2>/dev/null <"$ticket" || continue
      echo "waiting for $(article "$kind") $kind slot: $owner (PID $pid, $((($(date +%s) - asked) / 60)) min)"
    done < <(tickets "$root/waiting/$kind")
  done
}

# In braces, so bash reads it all before running it: a job can wait here for a
# long time, and an edit to this file meanwhile must not change what it reads next.
{
cmd=${1:-}
[ $# -gt 0 ] && shift
case "$cmd" in
  __locked) locked "$@" ;;
  __tool_locked) tool_locked "$@" ;;
  __model_locked) model_locked "$@" ;;
  __agent_locked) agent_locked "$@" ;;
  __ticket) take_ticket "$@" ;;
  __make_tools)
    source "$repo/firefox.txt"
    make_tools "$@"
    ;;
  run)
    [ "${1:-}" = "--" ] && shift
    [ $# -gt 0 ] || { echo "usage: scripts/slot.sh run [--] <command...>" >&2; exit 2; }
    claim build "$@"
    ;;
  tool)
    [ "${1:-}" = "--" ] && shift
    [ $# -gt 0 ] || { echo "usage: scripts/slot.sh tool [--] <command...>" >&2; exit 2; }
    builds='mach( -[^ ]+)* (build|build-backend|configure|package|mochitest|test|xpcshell-test) '
    if [[ " $* " =~ $builds ]]; then
      echo "slot.sh: that needs a build slot; use scripts/slot.sh run" >&2
      exit 2
    fi
    claim tool "$@"
    ;;
  model)
    if [ "${1:-}" = --hold ]; then
      [ $# -eq 1 ] || { echo "usage: scripts/slot.sh model --hold" >&2; exit 2; }
      claim model --hold
    else
      [ "${1:-}" = "--" ] && shift
      [ $# -gt 0 ] || { echo "usage: scripts/slot.sh model [--] <command...>" >&2; exit 2; }
      claim model "$@"
    fi
    ;;
  agent)
    [ "${1:-}" = "--" ] && shift
    [ $# -gt 0 ] || { echo "usage: scripts/slot.sh agent [--] <command...>" >&2; exit 2; }
    claim agent "$@"
    ;;
  sync) claim build ;;
  status)
    case "$*" in
      ""|--size) status "$@" ;;
      *) echo "usage: scripts/slot.sh status [--size]" >&2; exit 2 ;;
    esac
    ;;
  *)
    echo "usage: scripts/slot.sh run|tool|model|agent [--] <command...> | model --hold | sync | status [--size]" >&2
    exit 2
    ;;
esac
exit
}
