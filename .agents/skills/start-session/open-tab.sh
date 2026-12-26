#!/usr/bin/env bash
# Open a Rex tab that runs `/start` in a new Claude Code session.
# usage: open-tab.sh SKK-<n> <slug> [note for the new session]
set -euo pipefail
usage="usage: open-tab.sh SKK-<n> <slug> [note]"
[[ ${1:-} =~ ^(SKK|skk)-([0-9]+)$ ]] || { echo "$usage" >&2; exit 2; }
number=${BASH_REMATCH[2]}
[[ ${2:-} =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]] || { echo "$usage" >&2; exit 2; }
name="skk-$number-$2"
note=${3:-}
# A new line would press Enter in the new tab.
[[ $note != *[[:cntrl:]]* ]] || { echo "Keep the note on one line." >&2; exit 2; }
[[ -n ${REX_BLOCK:-} ]] && command -v rex >/dev/null || { echo "Not running in Rex." >&2; exit 3; }

open=$(rex session inspect --json | jq -r --arg n "$number" \
  '.windows[].label // "" | select(test("^([a-z][a-z0-9-]*:)?skk-" + $n + "(-|$)"))')
[[ -z $open ]] || { echo "Already open in tab: $open" >&2; exit 4; }

# Sessions load their skills from the root checkout, and /start makes the worktree.
root=$(dirname "$(git -C "$(dirname "$0")" rev-parse --path-format=absolute --git-common-dir)")
tab=$(rex window new "$name" -c "$root" --focus=false --json)
block=$(jq -er '.block_ids[0]' <<<"$tab") || { echo "Tab $name opened, but Rex gave no pane ID: $tab" >&2; exit 1; }

running() { rex block call -b "$block" process </dev/null | jq -r '.foreground.name // ""'; }
wait_for() { # seconds, pattern
  local i
  for ((i = 0; i < $1 * 2; i++)); do
    [[ $(running) =~ $2 ]] && return
    sleep 0.5
  done
  return 1
}

# Type it at a shell, so the tab outlives the session.
wait_for 10 '^-?(zsh|bash|fish|sh)$' || { echo "Tab $name has no shell prompt." >&2; exit 1; }
prompt="/start SKK-$number${note:+. $note}"
rex send -b "$block" "claude -n $name $(printf '%q' "$prompt")"
rex send-key -b "$block" enter
wait_for 20 '^claude$' || { echo "Claude didn't start in tab $name; look at it with: rex block capture -b $block" >&2; exit 1; }
echo "$name $block"
