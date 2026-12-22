#!/usr/bin/env bash
# Exercise scripts/slot.sh with a tiny stand-in for the Firefox repo: no
# download, no build, and its own slot root. Takes under a minute.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'kill $(jobs -p) 2>/dev/null || true; rm -rf "$tmp"' EXIT

# The stand-in Firefox. Its mach runs `mach python <args>` as bash, and like
# the real one, signs only in a configured tree.
origin="$tmp/origin"
mkdir -p "$origin/taskcluster" "$origin/browser/branding/unofficial"
echo "sign: firefox" > "$origin/taskcluster/config.yml"
echo unofficial > "$origin/browser/branding/unofficial/name"
cat > "$origin/mach" <<'MACH'
#!/usr/bin/env bash
cmd=$1; shift
case "$cmd" in
  python) exec bash "$@" ;;
  configure) cp "$MOZCONFIG" configured ;;
  macos-sign) cmp "$MOZCONFIG" configured ;;
esac
MACH
chmod +x "$origin/mach"
git init -q "$origin"
git -C "$origin" add .
git -C "$origin" -c user.name=Test -c user.email=test@example.invalid -c commit.gpgsign=false commit -qm firefox
git -C "$origin" -c tag.gpgsign=false -c tag.forceSignAnnotated=false tag TEST_RELEASE
export GIT_CONFIG_COUNT=1
export GIT_CONFIG_KEY_0="url.file://$origin.insteadOf"
export GIT_CONFIG_VALUE_0=https://github.com/mozilla-firefox/firefox.git

# Two worktrees that share one slot root.
for name in one two; do
  wt="$tmp/$name"
  mkdir -p "$wt/scripts" "$wt/src/browser" "$wt/branding" "$wt/patches"
  cp scripts/slot.sh "$wt/scripts/"
  printf 'FIREFOX_TAG=TEST_RELEASE\nFIREFOX_COMMIT=%s\n' "$(git -C "$origin" rev-parse HEAD)" > "$wt/firefox.txt"
  echo "$name" > "$wt/src/browser/owner"
  echo skink > "$wt/branding/name"
  touch "$wt/mozconfig"
  cat > "$wt/patches/sign-agent.patch" <<'PATCH'
--- a/taskcluster/config.yml
+++ b/taskcluster/config.yml
@@ -1 +1,2 @@
 sign: firefox
+sign: agent
PATCH
done
export SKINK_SLOT_ROOT="$tmp/slots" SKINK_SLOT_COUNT=1 SKINK_TOOL_COUNT=2
one="$tmp/one/scripts/slot.sh"
two="$tmp/two/scripts/slot.sh"

failed=0
check() { # check <name> <expected> <actual>
  if [ "$2" = "$3" ]; then echo "ok    $1"; else echo "FAIL  $1: expected '$2', got '$3'"; failed=1; fi
}
wait_for() { # wait_for <seconds> <command...>: poll until it succeeds
  local tries=$(($1 * 10)); shift
  until "$@" 2>/dev/null; do tries=$((tries - 1)); [ "$tries" -gt 0 ] || return 1; sleep 0.1; done
}
# Hold a slot until <file>.go exists; <file> exists once the slot is taken.
hold='touch "$1"; until [ -e "$1.go" ]; do sleep 0.1; done'
waiting() { [ "$(grep -c waiting "$tmp"/log.* | awk -F: '{s+=$NF} END{print s}')" -ge "$1" ]; }

# A build slot holds the pinned release plus the worktree's own files.
check "build slot is synced" "one" "$("$one" run -- cat browser/owner 2>/dev/null)"
rc=0; "$one" run -- bash -c 'exit 75' 2>/dev/null || rc=$?
check "a command's exit code 75 isn't read as busy" 1 "$rc"

# First come, first served: a job that asks just as the slot frees up goes
# after the ones already waiting.
order="$tmp/order"
"$one" run -- bash -c "$hold" _ "$tmp/held" 2>"$tmp/log.0" &
wait_for 10 test -e "$tmp/held"
jobs=()
for n in 1 2 3; do
  "$two" run -- bash -c 'echo "$1" >> "$2"' _ "$n" "$order" 2>"$tmp/log.$n" & jobs+=($!)
  wait_for 10 waiting "$n"
done
# A waiting job that was killed doesn't block the ones behind it.
"$two" run -- true 2>"$tmp/log.4" & dead=$!
wait_for 10 waiting 4
kill -9 "$dead"; wait "$dead" 2>/dev/null || true
# Nor does a suspended one at the head of the line.
kill -STOP "${jobs[0]}"
# Nor does editing the script a job is waiting in break that job.
{ echo '#!/usr/bin/env bash'; seq 1 40 | sed 's/^/# edited /'; cat scripts/slot.sh; } > "$two"
touch "$tmp/held.go"
sleep 0.3
for n in 5 6; do
  "$one" run -- bash -c 'echo "$1" >> "$2"' _ "$n" "$order" 2>"$tmp/log.$n" & jobs+=($!)
  sleep 0.3
done
wait_for 10 grep -q 6 "$order" || true
kill -CONT "${jobs[0]}"
rc=0; for job in "${jobs[@]}"; do wait "$job" || rc=$?; done
check "waiting jobs finish cleanly after their script is edited" 0 "$rc"
check "build slots go in the order asked, past a suspended job" "2 3 5 6 1" "$(tr '\n' ' ' < "$order" | sed 's/ $//')"

# Tools run while every build slot is busy.
"$one" run -- bash -c "$hold" _ "$tmp/build" 2>/dev/null &
wait_for 10 test -e "$tmp/build"
"$one" tool -- ./mach python -c 'echo ran > "$0"' "$tmp/tool" 2>"$tmp/tool.log" & tool=$!
if wait_for 10 test -s "$tmp/tool"; then ran=yes; else ran=no; kill "$tool" 2>/dev/null || true; fi
check "a tool runs while the build slot is busy" yes "$ran"
if [ "$ran" = yes ]; then
  wait "$tool"
  check "the tools tree signs the agent" "sign: agent" "$("$one" tool -- tail -1 taskcluster/config.yml 2>/dev/null)"
  rc=0; "$one" tool -- ./mach macos-sign 2>/dev/null || rc=$?
  check "the tools tree is configured, so signing runs" 0 "$rc"
  check "worktrees share one tools tree" "$("$one" tool -- pwd 2>/dev/null)" "$("$two" tool -- pwd 2>/dev/null)"
  check "a tool isn't offered the tree to build in" "" "$("$one" tool -- bash -c 'echo "${SKINK_FIREFOX_DIR:-}"' 2>/dev/null)"
  for build in "build -j6" "-v build" "configure"; do
    rc=0; "$one" tool -- ./mach $build 2>/dev/null || rc=$?
    check "mach $build in the tools tree is refused" 2 "$rc"
  done
  rc=0; "$one" tool -- bash -c 'exit 7' 2>/dev/null || rc=$?
  check "a tool's exit code comes back" 7 "$rc"
  rc=0; SKINK_NOTARY_KEY=secret "$one" tool -- bash -c '[ -z "${SKINK_NOTARY_KEY:-}" ]' 2>/dev/null || rc=$?
  check "notary credentials don't reach a tool" 0 "$rc"

  # Two at once, and no more.
  for n in 1 2 3; do "$two" tool -- bash -c "$hold" _ "$tmp/t$n" 2>/dev/null & sleep 0.5; done
  wait_for 10 test -e "$tmp/t2"
  sleep 2
  check "tools share the tree up to the cap" "t1 t2" "$(cd "$tmp" && ls -d t[0-9] | tr '\n' ' ' | sed 's/ $//')"
  check "status names the waiting tool" 1 "$("$one" status | grep -c "waiting.*$(cd "$tmp/two" && pwd -P)")"
  check "status names the running tools" 2 "$("$one" status | grep -c "^tool-.*running.*$(cd "$tmp/two" && pwd -P)")"
  touch "$tmp/t1.go" "$tmp/t2.go" "$tmp/t3.go"
  check "the third runs when one finishes" yes "$(wait_for 10 test -e "$tmp/t3" && echo yes)"

  # An edit in the shared tree stops the next tool instead of being used.
  tree=$("$one" tool -- pwd 2>/dev/null)
  echo edited >> "$tree/taskcluster/config.yml"
  rc=0; "$one" tool -- true 2>/dev/null || rc=$?
  check "an edited tools tree is refused" 1 "$rc"
fi
touch "$tmp/build.go"
wait

# A patch that no longer applies stops the job; it never runs without it.
sed 's/^ sign: firefox/ sign: moved/' "$tmp/one/patches/sign-agent.patch" > "$tmp/patch"
cp "$tmp/patch" "$tmp/one/patches/sign-agent.patch"
for kind in run tool; do
  rc=0; out=$("$one" "$kind" -- echo ran 2>/dev/null) || rc=$?
  check "$kind stops when a patch doesn't apply" "failed " "$([ "$rc" -ne 0 ] && echo failed) $out"
done
exit "$failed"
