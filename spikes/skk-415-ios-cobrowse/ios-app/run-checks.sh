#!/bin/bash
# Runs the checks in the iPhone simulator, without its window: ./run-checks.sh <device id> <log file>
# server/serve.py must be running. Needs idb for the real taps. Stops if free disk falls below 32 GiB.
U=$1; LOG=$2; APP=org.skink-gecko.spike.skk415.cobrowse; cd "$(dirname "$0")"
free() { df -k ~ | tail -1 | awk '{print int($4/1048576)}'; }
finish() { xcrun simctl terminate $U $APP 2>/dev/null; pkill -f "idb_companion --udid $U"; xcrun simctl shutdown $U; echo "simulator off, $(free) GiB free"; }
[ "$(free)" -ge 32 ] || { echo "only $(free) GiB free, not starting"; exit 3; }
xcrun simctl boot $U || exit 1
trap finish EXIT
xcrun simctl bootstatus $U -b >/dev/null
xcrun simctl install $U SpikeIOSApp.app || exit 1
: > "$LOG"
SIMCTL_CHILD_CHECKS=1 xcrun simctl launch --console $U $APP >> "$LOG" 2>&1 &
tapped=
for _ in $(seq 75); do
  sleep 1
  [ "$(free)" -ge 32 ] || { echo "disk fell to $(free) GiB, stopping"; exit 3; }
  if [ -z "$tapped" ] && T=$(grep -m1 'CHECK TAP' "$LOG"); then
    set -- $T; tapped=1; idb ui tap --udid $U $3 $4; sleep 2; idb ui tap --udid $U $5 $6
  fi
  grep -q 'CHECK DONE' "$LOG" && break
done
cp "$(grep -m1 'CHECK snapshot' "$LOG" | sed 's/CHECK snapshot //')" "${LOG%.log}-point.png"
grep -q 'CHECK DONE' "$LOG" || { echo "did not finish"; exit 1; }
