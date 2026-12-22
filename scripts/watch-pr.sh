#!/bin/bash
# Wait until a pull request is merged, closed, or dropped from a batch, then print which and exit.
# A session runs this in the background after finalize, so it wakes when its PR lands.
#
#   scripts/watch-pr.sh <PR number>
#
# Prints one line: "merged <commit>", "closed", or "dropped <head SHA>".
set -uo pipefail

[[ "${1:-}" =~ ^[0-9]+$ ]] || { echo "usage: scripts/watch-pr.sh <PR number>" >&2; exit 2; }
repo=samuelcole/skink-gecko
owner=${repo%%/*}
events=com.github.pull_request.state.changed.v1,com.github.pull_request.comment.created.v1

while true; do
  # merge-all comments "dropped <head SHA>". It counts only from the owner's account and at the
  # current head, so a push that fixes the PR clears it.
  result=$(gh pr view "$1" --repo "$repo" --json state,mergeCommit,headRefOid,comments --jq '
    .headRefOid as $head
    | if .state == "MERGED" then "merged \(.mergeCommit.oid)"
      elif .state == "CLOSED" then "closed"
      elif any(.comments[]; .author.login == "'"$owner"'" and (.body | startswith("dropped \($head)"))) then "dropped \($head)"
      else "open" end' 2>/dev/null)
  case "$result" in
    open) ;;
    "") sleep "${WATCH_PR_RETRY:-60}"; continue ;;  # GitHub can't be reached
    *) echo "$result"; exit 0 ;;
  esac
  # Events sent before the listener attaches are lost, so look again every ten minutes anyway.
  gh event listen --resource "https://github.com/$repo/pull/$1" --event "$events" --timeout 10m >/dev/null 2>&1
  code=$?
  [[ $code == 0 || $code == 8 ]] || sleep "${WATCH_PR_RETRY:-60}"
done
