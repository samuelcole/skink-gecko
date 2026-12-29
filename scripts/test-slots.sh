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
# Every count is explicit: these checks are about queuing, not the defaults.
export SKINK_SLOT_ROOT="$tmp/slots" SKINK_SLOT_COUNT=1 SKINK_TOOL_COUNT=2 SKINK_MODEL_COUNT=1 SKINK_AGENT_COUNT=1
export PYTHONDONTWRITEBYTECODE=1 # no scripts/__pycache__ (it isn't gitignored)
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
fi
touch "$tmp/build.go"
wait

# --- The model queue: a bare semaphore (no Firefox tree), independent of
# build slots and tools. Each --hold client reads its stdin from a FIFO we
# open read+write ourselves first (fd N<>fifo), so our later close(N) is
# always the EOF it sees, with no race against a client that exits at once.
# Every poll and teardown below is guarded (|| true): a genuine, expected
# red result must not trip set -e into a silent early exit.
no_model_waiters() { [ "$("$one" status 2>/dev/null | grep -c 'waiting for a model slot')" = 0 ]; }
model_has_waiter() { [ "$("$one" status 2>/dev/null | grep -c 'waiting for a model slot')" -ge 1 ]; }

# A command's own exit code 75 must not be read as "place busy": the model
# queue's lock-held function doesn't go through run_in's mapping of that
# code, and without its own fix a command that happens to exit 75 would
# look like a lock conflict and get silently retried on another place
# instead of being returned as the failure it is.
rm -f "$tmp/model75.count"
rc=0; "$one" model -- bash -c 'echo x >> "$1"; exit 75' _ "$tmp/model75.count" 2>/dev/null || rc=$?
check "a model command's exit code 75 isn't read as busy" 1 "$rc"
check "...and it ran exactly once" 1 "$(wc -l < "$tmp/model75.count" 2>/dev/null | tr -d ' ')"

# 1. With one place, a second --hold client becomes ready only once the
# first closes stdin, and its waiting message names the first's worktree
# and label.
# Every backgrounded --hold below also closes fds 3-8 on itself: fork()
# would otherwise hand it its own copy of our FIFO fd, a writer our own
# close() can't reach, so it would never see EOF.
mkfifo "$tmp/pipe.a" "$tmp/pipe.b"
exec 3<>"$tmp/pipe.a" 4<>"$tmp/pipe.b"
SKINK_MODEL_LABEL=alpha "$one" model --hold <"$tmp/pipe.a" >"$tmp/model.a.out" 2>"$tmp/model.a.err" 3<&- 4<&- 5<&- 6<&- 7<&- 8<&- &
wait_for 10 grep -q ready "$tmp/model.a.out" || true
check "first --hold client becomes ready" ready "$(cat "$tmp/model.a.out" 2>/dev/null)"

SKINK_MODEL_LABEL=beta "$two" model --hold <"$tmp/pipe.b" >"$tmp/model.b.out" 2>"$tmp/model.b.err" 3<&- 4<&- 5<&- 6<&- 7<&- 8<&- &
wait_for 10 test -s "$tmp/model.b.err" || true
check "second --hold client isn't ready while the first holds" "" "$(cat "$tmp/model.b.out" 2>/dev/null)"
check "its waiting message names the holder's worktree" 1 "$(grep -c "$(cd "$tmp/one" && pwd -P)" "$tmp/model.b.err" 2>/dev/null)"
check "...and its label" 1 "$(grep -c alpha "$tmp/model.b.err" 2>/dev/null)"

exec 3>&- # release alpha (keep fd3's read side closed too by not reopening it)
wait_for 10 grep -q ready "$tmp/model.b.out" || true
check "second --hold client becomes ready once the first releases" ready "$(cat "$tmp/model.b.out" 2>/dev/null)"
exec 4>&-
wait

# 1a. A --hold waiter's parent check must treat a momentarily empty `ps`
# result (the machine is overloaded) as "unknown", not "the parent died":
# a fake ps that answers empty exactly once, for the one `-o ppid=` query
# that check makes, must not make the waiter give up while its place is
# still wanted.
mkdir -p "$tmp/fakebin"
cat > "$tmp/fakebin/ps" <<'FAKEPS'
#!/usr/bin/env bash
if [[ "$*" == *"-o ppid="* && -n "${SKK_TEST_PS_EMPTY_ONCE:-}" && -e "$SKK_TEST_PS_EMPTY_ONCE" ]]; then
  rm -f "$SKK_TEST_PS_EMPTY_ONCE"
  exit 0 # prints nothing, like a ps call that couldn't answer in time
fi
exec /bin/ps "$@"
FAKEPS
chmod +x "$tmp/fakebin/ps"

mkfifo "$tmp/pipe.pse.h" "$tmp/pipe.pse.w"
exec 5<>"$tmp/pipe.pse.h" 6<>"$tmp/pipe.pse.w"
"$one" model --hold <"$tmp/pipe.pse.h" >"$tmp/model.pse.h.out" 2>/dev/null 3<&- 4<&- 5<&- 6<&- 7<&- 8<&- &
wait_for 10 grep -q ready "$tmp/model.pse.h.out" || true
touch "$tmp/ps-empty-once"
PATH="$tmp/fakebin:$PATH" SKK_TEST_PS_EMPTY_ONCE="$tmp/ps-empty-once" "$two" model --hold <"$tmp/pipe.pse.w" >"$tmp/model.pse.w.out" 2>/dev/null 3<&- 4<&- 5<&- 6<&- 7<&- 8<&- &
wait_for 10 test -e "$tmp/ps-empty-once" -o -s "$tmp/model.pse.w.out" || true
sleep 1.2 # give the waiter a couple of polls, so it's sure to hit the faked empty reading
check "a waiter that saw one empty ps reading is still waiting, not given up" "" "$(cat "$tmp/model.pse.w.out" 2>/dev/null)"
check "...and the sentinel was actually consumed" yes "$([ ! -e "$tmp/ps-empty-once" ] && echo yes)"
exec 5>&- # release the holder
wait_for 10 grep -q ready "$tmp/model.pse.w.out" || true
check "...then it gets its place once the holder releases" ready "$(cat "$tmp/model.pse.w.out" 2>/dev/null)"
exec 6>&-
wait

# 2. FIFO across three waiters: served in the order they asked, not the
# order a place happens to free.
mkfifo "$tmp/pipe.h" "$tmp/pipe.w1" "$tmp/pipe.w2" "$tmp/pipe.w3"
exec 5<>"$tmp/pipe.h" 6<>"$tmp/pipe.w1" 7<>"$tmp/pipe.w2" 8<>"$tmp/pipe.w3"
SKINK_MODEL_LABEL=holder "$one" model --hold <"$tmp/pipe.h" >"$tmp/model.h.out" 2>/dev/null 3<&- 4<&- 5<&- 6<&- 7<&- 8<&- &
wait_for 10 grep -q ready "$tmp/model.h.out" || true

SKINK_MODEL_LABEL=w1 "$two" model --hold <"$tmp/pipe.w1" >"$tmp/model.w1.out" 2>"$tmp/model.w1.err" 3<&- 4<&- 5<&- 6<&- 7<&- 8<&- &
wait_for 10 test -s "$tmp/model.w1.err" || true
SKINK_MODEL_LABEL=w2 "$two" model --hold <"$tmp/pipe.w2" >"$tmp/model.w2.out" 2>"$tmp/model.w2.err" 3<&- 4<&- 5<&- 6<&- 7<&- 8<&- &
wait_for 10 test -s "$tmp/model.w2.err" || true
SKINK_MODEL_LABEL=w3 "$two" model --hold <"$tmp/pipe.w3" >"$tmp/model.w3.out" 2>"$tmp/model.w3.err" 3<&- 4<&- 5<&- 6<&- 7<&- 8<&- &
wait_for 10 test -s "$tmp/model.w3.err" || true

exec 5>&- # release the holder
wait_for 10 grep -q ready "$tmp/model.w1.out" || true
check "model places go to the first waiter first" ready "$(cat "$tmp/model.w1.out" 2>/dev/null)"
check "the second waiter isn't ready yet" "" "$(cat "$tmp/model.w2.out" 2>/dev/null)"
exec 6>&-
wait_for 10 grep -q ready "$tmp/model.w2.out" || true
check "...then the second" ready "$(cat "$tmp/model.w2.out" 2>/dev/null)"
exec 7>&-
wait_for 10 grep -q ready "$tmp/model.w3.out" || true
check "...then the third" ready "$(cat "$tmp/model.w3.out" 2>/dev/null)"
exec 8>&-
wait

# 3. status shows a holder and the waiters, and a killed waiter leaves the
# line and status.
mkfifo "$tmp/pipe.s.h" "$tmp/pipe.s.w"
exec 5<>"$tmp/pipe.s.h" 6<>"$tmp/pipe.s.w"
SKINK_MODEL_LABEL=stat "$one" model --hold <"$tmp/pipe.s.h" >"$tmp/model.sh.out" 2>/dev/null 3<&- 4<&- 5<&- 6<&- 7<&- 8<&- &
wait_for 10 grep -q ready "$tmp/model.sh.out" || true
"$two" model --hold <"$tmp/pipe.s.w" >/dev/null 2>/dev/null 3<&- 4<&- 5<&- 6<&- 7<&- 8<&- &
waiter=$!
wait_for 10 model_has_waiter || true
check "status names the held model place" 1 "$("$one" status 2>/dev/null | grep -c "model-1: held by.*stat.*PID")"
check "status names the waiting model client" 1 "$("$one" status 2>/dev/null | grep -c "waiting for a model slot.*$(cd "$tmp/two" && pwd -P)")"
kill -9 "$waiter" 2>/dev/null || true
wait "$waiter" 2>/dev/null || true
wait_for 10 no_model_waiters || true
check "a killed waiting client leaves the line and status" yes "$(no_model_waiters && echo yes)"
exec 5>&- 6>&-
wait

# 4. kill -9 of a client while it holds a place frees it promptly, even
# though it never closed stdin.
mkfifo "$tmp/pipe.k"
exec 5<>"$tmp/pipe.k"
"$one" model --hold <"$tmp/pipe.k" >"$tmp/model.k.out" 2>/dev/null 3<&- 4<&- 5<&- 6<&- 7<&- 8<&- &
wait_for 10 grep -q ready "$tmp/model.k.out" || true
holder_pid=$(sed -n 3p "$tmp/slots/models/1/owner" 2>/dev/null) || true
[ -n "$holder_pid" ] && kill -9 "$holder_pid" 2>/dev/null
rc=0
"$two" model -- bash -c 'echo got > "$1"' _ "$tmp/model.after.out" 2>/dev/null || rc=$?
check "kill -9 of a holder frees its place" "0 yes" "$rc $([ -f "$tmp/model.after.out" ] && echo yes)"
exec 5>&-
wait

# 4a. The same two kills, but of a python3 client that called
# model_place.take() itself, not of slot.sh: killing it, not its pipe,
# is what a crashed real test run actually does.
python3 -B -c "
import sys, pathlib, time
sys.path.insert(0, '$PWD/scripts')
import model_place
model_place.SLOT_SH = pathlib.Path('$one')
model_place.take('pyholder')
print('ready', flush=True)
time.sleep(60)
" >"$tmp/py.holder.out" 2>/dev/null &
pyholder=$!
wait_for 10 grep -q ready "$tmp/py.holder.out" || true
kill -9 "$pyholder" 2>/dev/null || true
wait "$pyholder" 2>/dev/null || true
rc=0
"$two" model -- bash -c 'echo got > "$1"' _ "$tmp/py.after.out" 2>/dev/null || rc=$?
check "kill -9 of a python client frees the place it holds" "0 yes" "$rc $([ -f "$tmp/py.after.out" ] && echo yes)"
wait

mkfifo "$tmp/pipe.pyw"
exec 5<>"$tmp/pipe.pyw"
SKINK_MODEL_LABEL=pywaitholder "$one" model --hold <"$tmp/pipe.pyw" >"$tmp/model.pyw.out" 2>/dev/null 3<&- 4<&- 5<&- 6<&- 7<&- 8<&- &
wait_for 10 grep -q ready "$tmp/model.pyw.out" || true
python3 -B -c "
import sys, pathlib, time
sys.path.insert(0, '$PWD/scripts')
import model_place
model_place.SLOT_SH = pathlib.Path('$two')
model_place.take('pywaiter')
print('ready', flush=True)
time.sleep(60)
" >"$tmp/py.waiter.out" 2>/dev/null &
pywaiter=$!
wait_for 10 model_has_waiter || true
check "a python client's own slot.sh shows as waiting" 1 "$("$one" status 2>/dev/null | grep -c "waiting for a model slot.*$(cd "$tmp/two" && pwd -P)")"
kill -9 "$pywaiter" 2>/dev/null || true
wait "$pywaiter" 2>/dev/null || true
wait_for 10 no_model_waiters || true
check "kill -9 of a waiting python client leaves the line and status" yes "$(no_model_waiters && echo yes)"
exec 5>&-
wait

# 4b. `model -- <command>` (not --hold) keeps its place in line even once
# the shell that started it in the background has exited: only a --hold
# waiter's parent is watched, since model_place.py is the only --hold
# client and always stays alive until it's granted.
mkfifo "$tmp/pipe.bg"
exec 5<>"$tmp/pipe.bg"
"$one" model --hold <"$tmp/pipe.bg" >"$tmp/model.bg.out" 2>/dev/null 3<&- 4<&- 5<&- 6<&- 7<&- 8<&- &
wait_for 10 grep -q ready "$tmp/model.bg.out" || true
( "$two" model -- bash -c 'echo got > "$1"' _ "$tmp/model.bg.after.out" 2>/dev/null 3<&- 4<&- 5<&- 6<&- 7<&- 8<&- & disown ) &
subshell=$!
wait "$subshell" 2>/dev/null || true
wait_for 10 model_has_waiter || true
exec 5>&- # release the holder; the backgrounded command's parent shell is long gone
wait_for 10 test -f "$tmp/model.bg.after.out" || true
check "model -- <command> keeps its place after its own shell exits" yes "$([ -f "$tmp/model.bg.after.out" ] && echo yes)"
wait

# 5. A tool runs while the model place is held: separate queues.
mkfifo "$tmp/pipe.t"
exec 5<>"$tmp/pipe.t"
"$one" model --hold <"$tmp/pipe.t" >"$tmp/model.th.out" 2>/dev/null 3<&- 4<&- 5<&- 6<&- 7<&- 8<&- &
wait_for 10 grep -q ready "$tmp/model.th.out" || true
"$one" tool -- ./mach python -c 'echo ran > "$0"' "$tmp/model-tool-ran" 2>/dev/null || true
check "a tool runs while the model place is held" yes "$([ -f "$tmp/model-tool-ran" ] && echo yes)"
exec 5>&-
wait

# 6. A nested `slot.sh model -- slot.sh tool -- ...` whose command itself
# calls model_place.take() returns at once: the place is already held
# (SKINK_MODEL_PLACE), so the nested take is a no-op, not a second wait.
out=$("$one" model -- "$one" tool -- python3 -B -c "
import sys
sys.path.insert(0, '$PWD/scripts')
import model_place
h = model_place.take('nested')
print('nested-ok')
h.release()
" 2>/dev/null) || true
check "a nested model place inside model -> tool no-ops without deadlock" nested-ok "$out"

# 7. A command's stdin reaches it through run, tool and model (the bug
# where lockf's command inherited the slot list as its stdin).
check "stdin reaches a command through run" hello "$(echo hello | "$one" run -- cat 2>/dev/null)"
# The stand-in mach's "python" just execs bash, so this is bash, not Python.
check "stdin reaches a command through tool" hello "$(echo hello | "$one" tool -- ./mach python -c 'cat' 2>/dev/null)"
check "stdin reaches a command through model" hello "$(echo hello | "$one" model -- cat 2>/dev/null)"

# --- scripts/model_place.py, under plain python3 (no marionette import) ---
out=$(SKINK_MODEL_PLACE=/already/held python3 -B -c "
import sys; sys.path.insert(0, '$PWD/scripts')
import model_place
h = model_place.take('x')
h.release()
h.release()
print('ok')
" 2>&1) || true
check "model_place.take no-ops when SKINK_MODEL_PLACE is already set" ok "$out"

out=$(python3 -B -c "
import sys; sys.path.insert(0, '$PWD/scripts')
import model_place
model_place.MAC = False
h = model_place.take('x')
h.release()
print('ok')
" 2>&1) || true
check "model_place.take no-ops off macOS" ok "$out"

out=$(python3 -B -c "
import sys, pathlib; sys.path.insert(0, '$PWD/scripts')
import model_place
model_place.LOCKF = pathlib.Path('/nonexistent/lockf')
h = model_place.take('x')
h.release()
print('ok')
" 2>&1) || true
check "model_place.take no-ops when lockf is missing" ok "$out"

cat > "$tmp/fake_slot.sh" <<'FAKE'
#!/usr/bin/env bash
exit 1
FAKE
chmod +x "$tmp/fake_slot.sh"
out=$(python3 -B -c "
import sys, pathlib; sys.path.insert(0, '$PWD/scripts')
import model_place
model_place.SLOT_SH = pathlib.Path('$tmp/fake_slot.sh')
try:
    model_place.take('x')
    print('no-exception')
except RuntimeError:
    print('raised')
" 2>&1) || true
check "model_place.take raises if slot.sh never prints ready" raised "$out"

# An exception while waiting for "ready" (KeyboardInterrupt here) must not
# leak the subprocess it already started: take() only returns a handle
# once it actually holds a place, so the cleanup has to happen on the way
# out, not rely on a caller who never got one.
#
# A plain `&` job in this (non-interactive) script starts with SIGINT and
# SIGQUIT both ignored, so our kill -INT below would never reach Python at
# all, and the checks would only ever pass once the fake slot.sh's own 30s
# sleep ended on its own: not a real signal delivered promptly. The client
# restores the default SIGINT disposition itself so the signal actually
# arrives, and the test is on the interrupt, not a 30s timeout.
# Ignores stdin on purpose, unlike the real model --hold client: closing
# take()'s end of the pipe (its cleanup's first step) can't make this one
# exit, so a leaked copy of it only ever ends on its own 30s sleep,
# whatever closed file descriptors its dead parent left behind - making a
# leak reliably visible below, in the mutant check. It still proves
# promptness: take()'s own cleanup escalates from a bare wait (a pause for
# an already-exited client) to SIGTERM within a few seconds, a lot sooner
# than this script's own 30s.
cat > "$tmp/fake_blocking_slot.sh" <<'FAKE'
#!/usr/bin/env bash
sleep 30
FAKE
chmod +x "$tmp/fake_blocking_slot.sh"
make_interrupt_client() { # make_interrupt_client <script path> <model_place dir>
  cat > "$1" <<PYEOF
import signal, sys, pathlib
signal.signal(signal.SIGINT, signal.default_int_handler)
sys.path.insert(0, "$2")
import model_place
model_place.SLOT_SH = pathlib.Path("$tmp/fake_blocking_slot.sh")
try:
    model_place.take("interrupted")
    print("no-exception")
except KeyboardInterrupt:
    print("keyboard-interrupt")
except BaseException as e:
    print("other-exception " + type(e).__name__)
PYEOF
}
run_interrupt_client() { # run_interrupt_client <script> <out> <err>: prints elapsed seconds
  python3 -u -B "$1" >"$2" 2>"$3" &
  local ipid=$! start
  wait_for 10 pgrep -f "$tmp/fake_blocking_slot.sh" >/dev/null || true
  sleep 0.2 # give take()'s readline() a moment to actually start blocking
  start=$(date +%s)
  kill -INT "$ipid" 2>/dev/null || true
  wait "$ipid" 2>/dev/null || true
  echo $(( $(date +%s) - start ))
}

make_interrupt_client "$tmp/interrupt_test.py" "$PWD/scripts"
elapsed=$(run_interrupt_client "$tmp/interrupt_test.py" "$tmp/interrupt.out" "$tmp/interrupt.err")
check "an interrupted wait raises KeyboardInterrupt, not some other exit" keyboard-interrupt "$(cat "$tmp/interrupt.out" 2>/dev/null)"
check "...and ends promptly, not after the 30s the fake slot.sh blocks for" yes "$([ "$elapsed" -lt 10 ] && echo yes)"
check "an interrupted wait doesn't leak the subprocess it started" 0 "$(pgrep -f "$tmp/fake_blocking_slot.sh" | wc -l | tr -d ' ')"

# Prove the three checks above actually catch a missing cleanup: a
# model_place.py with take()'s `except BaseException: _end(proc); raise`
# removed, run through the identical client and kill, leaks the
# subprocess instead of ending it.
mutant_dir="$tmp/mutant"
mkdir -p "$mutant_dir"
cp scripts/model_place.py "$mutant_dir/model_place.py"
python3 - "$mutant_dir/model_place.py" <<'PY'
import re, sys
path = sys.argv[1]
src = open(path).read()
mutant = re.sub(
    r"    try:\n        line = proc\.stdout\.readline\(\)\n    except BaseException:\n(?:.*\n)*?        raise\n",
    "    line = proc.stdout.readline()\n",
    src,
    count=1,
)
assert mutant != src, "take()'s readline try/except no longer matches; update the mutation"
open(path, "w").write(mutant)
PY
make_interrupt_client "$tmp/interrupt_test_mutant.py" "$mutant_dir"
run_interrupt_client "$tmp/interrupt_test_mutant.py" "$tmp/interrupt.mutant.out" "$tmp/interrupt.mutant.err" >/dev/null
leaked=$(pgrep -f "$tmp/fake_blocking_slot.sh" | head -1)
check "the mutant (no cleanup on interrupt) leaks the subprocess the real code frees" yes "$([ -n "$leaked" ] && echo yes)"
[ -n "$leaked" ] && kill -9 "$leaked" 2>/dev/null

# take() logs how long it waited to stderr by default; that line is
# expected (and timing-dependent), so only stdout is checked here.
out=$(SKINK_SLOT_ROOT="$tmp/slots" python3 -B -c "
import sys, pathlib; sys.path.insert(0, '$PWD/scripts')
import model_place
model_place.SLOT_SH = pathlib.Path('$one')
h = model_place.take('py')
print('ready')
h.release()
h.release()
print('ok')
" 2>/dev/null) || true
check "model_place.take/release work end to end with the real slot.sh" "$(printf 'ready\nok')" "$out"

# A caller with no stdin at all still gets its turn, and a count that can't
# mean anything is refused rather than leaving every client waiting forever.
rc=0; "$one" model -- true <&- 2>/dev/null || rc=$?
check "a caller with stdin closed still gets a place" 0 "$rc"
rc=0; out=$("$one" model --hold <&- 2>/dev/null) || rc=$?
check "--hold with stdin closed is refused, not told it's ready" "2 " "$rc $out"
for bad in 0 two; do
  rc=0; SKINK_MODEL_COUNT=$bad "$one" status >/dev/null 2>&1 || rc=$?
  check "a place count of '$bad' is refused" 2 "$rc"
done

# --- The agent build queue: a bare semaphore like model's (independent of
# build slots, tools and the model queue), but with no --hold: nothing
# parks there without a command, since build-agent.sh's own compile is
# always the client.
no_agent_waiters() { [ "$("$one" status 2>/dev/null | grep -c 'waiting for an agent slot')" = 0 ]; }
agent_has_waiter() { [ "$("$one" status 2>/dev/null | grep -c 'waiting for an agent slot')" -ge 1 ]; }

rm -f "$tmp/agent.held" "$tmp/agent.waiting"
"$one" agent -- bash -c "$hold" _ "$tmp/agent.held" 2>/dev/null &
held_pid=$!
wait_for 10 test -e "$tmp/agent.held"
"$two" agent -- bash -c "$hold" _ "$tmp/agent.waiting" 2>"$tmp/agent.wait.log" &
wait_pid=$!
wait_for 10 agent_has_waiter
check "agent places queue at a count of 1" "" "$([ -e "$tmp/agent.waiting" ] && echo started-early)"
# The ticket (what agent_has_waiter polls) is filed before the waiting
# message is printed, so wait for the message itself too: on a busy
# machine the gap between them can outlast a fixed sleep.
wait_for 10 grep -q "$(cd "$tmp/one" && pwd -P)" "$tmp/agent.wait.log"
check "the waiting message names the holder" 1 "$(grep -c "$(cd "$tmp/one" && pwd -P)" "$tmp/agent.wait.log" 2>/dev/null)"
check "status shows the held and the waiting agent place" "1 1" "$("$one" status | grep -c '^agent-1: held') $("$one" status | grep -c 'waiting for an agent slot')"

# kill -9 of the waiter leaves the line and status, without disturbing the
# holder; kill -9 of the holder frees the place for the next client.
kill -9 "$wait_pid" 2>/dev/null || true
wait "$wait_pid" 2>/dev/null || true
wait_for 10 no_agent_waiters || true
check "kill -9 of a waiting agent client leaves the line and status" yes "$(no_agent_waiters && echo yes)"
check "...without disturbing the holder" yes "$([ -e "$tmp/agent.held" ] && echo yes)"

# Kill the process that owns the place, not the client at the top of the
# chain: killing only that one leaves lockf below it running, with the lock.
owner_pid=$(sed -n 3p "$tmp/slots/agent-builds/1/owner" 2>/dev/null) || true
[ -n "$owner_pid" ] && kill -9 "$owner_pid" 2>/dev/null
wait "$held_pid" 2>/dev/null || true
rc=0
"$two" agent -- bash -c 'echo got > "$1"' _ "$tmp/agent.after.out" 2>/dev/null || rc=$?
check "kill -9 of the holder frees its place" "0 yes" "$rc $([ -f "$tmp/agent.after.out" ] && echo yes)"
# Killing only the flock's own owner (above) leaves the hold command
# itself (its child, unlike --hold's inline loop that model's equivalent
# test holds) orphaned and still looping: clean it up rather than leak it.
pkill -9 -f "$tmp/agent.held\$" 2>/dev/null || true

# A model place and an agent build don't block each other: separate queues.
mkfifo "$tmp/pipe.mab"
exec 5<>"$tmp/pipe.mab"
"$one" model --hold <"$tmp/pipe.mab" >"$tmp/model.mab.out" 2>/dev/null 3<&- 4<&- 5<&- 6<&- 7<&- 8<&- &
wait_for 10 grep -q ready "$tmp/model.mab.out" || true
"$one" agent -- bash -c 'echo ran > "$1"' _ "$tmp/agent-model-ran" 2>/dev/null || true
check "an agent build runs while the model place is held" yes "$([ -f "$tmp/agent-model-ran" ] && echo yes)"
exec 5>&-
wait

# Like model's, the agent queue's lock-held function doesn't go through
# run_in's mapping of exit 75 away from "busy"; without its own fix, a
# command that happens to exit 75 would look like a lock conflict and be
# silently retried on another place.
rm -f "$tmp/agent75.count"
rc=0; "$one" agent -- bash -c 'echo x >> "$1"; exit 75' _ "$tmp/agent75.count" 2>/dev/null || rc=$?
check "an agent command's exit code 75 isn't read as busy" 1 "$rc"
check "...and it ran exactly once" 1 "$(wc -l < "$tmp/agent75.count" 2>/dev/null | tr -d ' ')"

# An edit in the shared tools tree stops the next tool instead of being
# used. This, and the patch sabotage below, each break "tool" (or "run")
# for the rest of the script on purpose, so both run last.
tree=$("$one" tool -- pwd 2>/dev/null)
echo edited >> "$tree/taskcluster/config.yml"
rc=0; "$one" tool -- true 2>/dev/null || rc=$?
check "an edited tools tree is refused" 1 "$rc"

# A patch that no longer applies stops the job; it never runs without it.
sed 's/^ sign: firefox/ sign: moved/' "$tmp/one/patches/sign-agent.patch" > "$tmp/patch"
cp "$tmp/patch" "$tmp/one/patches/sign-agent.patch"
for kind in run tool; do
  rc=0; out=$("$one" "$kind" -- echo ran 2>/dev/null) || rc=$?
  check "$kind stops when a patch doesn't apply" "failed " "$([ "$rc" -ne 0 ] && echo failed) $out"
done

# Every session asks for the status, so it measures the slots only when told to.
mkdir "$tmp/du"; printf '#!/bin/sh\necho asked >> "%s"\nprintf "7G\\t%%s\\n" "$2"\n' "$tmp/du/asked" > "$tmp/du/du"; chmod +x "$tmp/du/du"; touch "$tmp/du/asked"
out=$(PATH="$tmp/du:$PATH" "$one" status)
check "status measures nothing" "0 1" "$(grep -c asked "$tmp/du/asked") $(grep -cE '^slot-1: (free|busy), last synced from ' <<<"$out")"
out=$(PATH="$tmp/du:$PATH" "$one" status --size)
check "status --size gives each slot's size" 1 "$(grep -cE '^slot-1: (free|busy), 7G, last synced from ' <<<"$out")"
rc=0; "$one" status --sizes >/dev/null 2>&1 || rc=$?
check "status refuses a word it doesn't know" 2 "$rc"

exit "$failed"
