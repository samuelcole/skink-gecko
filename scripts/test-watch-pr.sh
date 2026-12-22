#!/bin/bash
# Checks scripts/watch-pr.sh against a fake gh. Needs jq, and no network.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
export T WATCH_PR_RETRY=0
failed=0

# The Nth "gh pr view" answers from line N of $T/plan, through the script's own jq filter.
cat > "$T/gh" <<'FAKE'
#!/bin/bash
if [[ $1 == pr ]]; then
  n=$(($(cat "$T/n" 2>/dev/null || echo 0) + 1)); echo $n > "$T/n"
  line=$(sed -n ${n}p "$T/plan")
  [[ $line == FAIL ]] && exit 1
  while [[ $1 != --jq ]]; do shift; done
  jq -r "$2" <<< "$line"
else
  exit "${LISTEN:-0}"
fi
FAKE
chmod +x "$T/gh"

pr() { echo "{\"state\":\"$1\",\"mergeCommit\":{\"oid\":\"m1\"},\"headRefOid\":\"h2\",\"comments\":[${2:-}]}"; }
by() { echo "{\"author\":{\"login\":\"$1\"},\"body\":\"$2\"}"; }
expect() { # name, expected output, then one answer per look
  local name=$1 want=$2 got; shift 2
  rm -f "$T/n"; printf '%s\n' "$@" > "$T/plan"
  got=$(PATH="$T:$PATH" timeout 10 "$here/watch-pr.sh" 5)
  if [[ $got == "$want" ]]; then echo "ok   $name"; else echo "FAIL $name: got '$got', want '$want'"; failed=1; fi
}

expect "merged while watching" "merged m1" "$(pr OPEN)" "$(pr MERGED)"
expect "closed" "closed" "$(pr CLOSED)"
expect "dropped at the current head" "dropped h2" "$(pr OPEN "$(by samuelcole 'dropped h2')")"
expect "a drop at an older head doesn't count" "merged m1" "$(pr OPEN "$(by samuelcole 'dropped h1')")" "$(pr MERGED)"
expect "a stranger's drop doesn't count" "merged m1" "$(pr OPEN "$(by someone 'dropped h2')")" "$(pr MERGED)"
expect "an approval doesn't end the wait" "merged m1" "$(pr OPEN "$(by samuelcole 'approved h2')")" "$(pr MERGED)"
expect "GitHub unreachable, then merged" "merged m1" FAIL "$(pr MERGED)"
LISTEN=8 expect "the listener times out" "merged m1" "$(pr OPEN)" "$(pr MERGED)"
LISTEN=1 expect "the listener fails" "merged m1" "$(pr OPEN)" "$(pr MERGED)"
"$here/watch-pr.sh" abc 2>/dev/null; [[ $? == 2 ]] && echo "ok   bad argument" || { echo "FAIL bad argument"; failed=1; }
exit $failed
