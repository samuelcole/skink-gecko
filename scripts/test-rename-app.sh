#!/usr/bin/env bash
# Tests scripts/rename-app.sh on made-up folders. It never looks at the real app or its data.
set -uo pipefail
cd "$(dirname "$0")/.."
tmp=$(cd "$(mktemp -d)" && pwd -P); trap 'rm -rf "$tmp"' EXIT
G=9319D2F3D4838B4A S=40D9708947DEFD5A fail=0
export SKINK_RENAME_APPS="$tmp/Applications" SKINK_RENAME_DATA="$tmp/Data"
A=$SKINK_RENAME_APPS D=$SKINK_RENAME_DATA
app() { mkdir -p "$1/Contents/MacOS"; plutil -create xml1 "$1/Contents/Info.plist"; plutil -insert CFBundleIdentifier -string "$2" "$1/Contents/Info.plist"; }
fresh() {
  chmod -R u+w "$tmp" 2>/dev/null; rm -rf "$A" "$D"; mkdir -p "$D/Profiles/abc.default-default"; touch "$D/Profiles/abc.default-default/prefs.js"
  app "$A/Skink Gecko.app" io.github.samuelcole.skink-gecko
  printf '[%s]\nDefault=Profiles/abc.default-default\nLocked=1\n\n[1111111111111111]\nDefault=Profiles/other\n' $G > "$D/installs.ini"
  printf '[Install%s]\nDefault=Profiles/abc.default-default\nLocked=1\n\n[Profile0]\nName=default-default\nIsRelative=1\nPath=Profiles/abc.default-default\n\n[General]\nVersion=2\n' $G > "$D/profiles.ini"
}
state() { (cd "$tmp" && find Applications Data | sort && find Applications Data -type f -exec shasum {} + | sort -k2); }
run() { /bin/bash scripts/rename-app.sh "$@" > "$tmp/out" 2>&1; }
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1"; diff <(echo "$3") <(echo "$2") | head -10; cat "$tmp/out"; fail=1; fi; }
refuses() { # <what> <words in the message>, after the caller has set things up
  local before; before=$(state); run; local code=$?
  check "$1: refuses" "$code" 1; check "$1: changes nothing" "$(state)" "$before"
  if grep -qF "$2" "$tmp/out" && grep -qx "Nothing was changed." "$tmp/out"; then echo "ok   $1: says why"; else echo "FAIL $1: says"; cat "$tmp/out"; fail=1; fi
}

fresh; before=$(state); old_installs=$(cat "$D/installs.ini") old_profiles=$(cat "$D/profiles.ini")
run; check "renames" "$?" 0
check "the app's new name" "$(ls "$A")" "Skink.app"
check "installs.ini: one name, nothing else" "$(cat "$D/installs.ini")" "${old_installs/$G/$S}"
check "profiles.ini: one name, nothing else" "$(cat "$D/profiles.ini")" "${old_profiles/$G/$S}"
check "the copies" "$(cat "$D"/before-rename-*/installs.ini "$D"/before-rename-*/profiles.ini)" "$old_installs"$'\n'"$old_profiles"
state1=$(state); run; check "a second time: refuses" "$?" 1; check "a second time: changes nothing" "$(state)" "$state1"
sleep 1; run --undo; check "undo" "$?" 0; rm -rf "$D"/before-rename-*
check "undo puts everything back" "$(state)" "$before"

fresh; rm -rf "$A/Skink Gecko.app"; refuses "no app" "There is no Skink Gecko.app"
fresh; run; refuses "already renamed" "already called Skink.app"
fresh; app "$A/Skink.app" com.example.electron; refuses "another Skink.app" "already a Skink.app"
fresh; ln -s /nowhere "$A/Skink.app"; refuses "a dangling Skink.app link" "already a Skink.app"
fresh; plutil -replace CFBundleIdentifier -string com.example "$A/Skink Gecko.app/Contents/Info.plist"; refuses "another app by the old name" "another app"
fresh; mkdir "$A/Skink Gecko.app/.skink-update.app"; refuses "an unfinished update" "didn't finish"
fresh; rm "$D/installs.ini"; refuses "no installs.ini" "installs.ini"
fresh; sed -i '' "s/$G/2222222222222222/" "$D/installs.ini"; refuses "an unknown path in installs.ini" "doesn't name"
fresh; sed -i '' "s/$G/$S/" "$D/installs.ini"; sed -i '' "s|Default=Profiles/abc|Default=Profiles/z|" "$D/profiles.ini"; refuses "half done, but with two profiles" "isn't in"
fresh; printf '\n[%s]\nDefault=Profiles/new\n' $S >> "$D/installs.ini"; refuses "Skink.app was used already" "already been used"
fresh; rm "$D/Profiles/abc.default-default/prefs.js"; refuses "no such profile" "isn't in"
fresh; sed -i '' 's|Default=Profiles/abc.default-default|Default=Profiles/x|' "$D/installs.ini"; refuses "the two files disagree" "isn't in"
fresh; chmod a-w "$D/profiles.ini"; refuses "a file that can't be changed" "profiles.ini"
fresh; chmod a-w "$A"; refuses "a folder that can't be changed" "can't change"; chmod u+w "$A"
fresh; (exec -a "$A/Skink Gecko.app/Contents/MacOS/skink" sleep 30) & pid=$!; sleep 0.5
refuses "Skink is open" "Skink is open"; kill $pid; wait $pid 2>/dev/null
fresh; (exec -a "/bin/sh -c x skink-update 1 $A/Skink Gecko.app /staged" sleep 30) & pid=$!; sleep 0.5
refuses "an update is being installed" "finishing an update"; kill $pid; wait $pid 2>/dev/null
# Stopped by a power cut: after the app's new name, after the first file, or after both. Running it again, or undoing it, finishes.
for stage in 1 2 3; do for way in "" --undo; do
  fresh; before=$(state); run; done_state=$(rm -rf "$D"/before-rename-*; state)
  fresh; mv "$A/Skink Gecko.app" "$A/Skink.app"
  [ $stage -lt 2 ] || sed -i '' "s/$G/$S/" "$D/installs.ini"; [ $stage -lt 3 ] || sed -i '' "s/$G/$S/" "$D/profiles.ini"
  [ "$stage$way" != 3 ] || continue # nothing left to do
  run $way; check "cut off at step $stage, then '$way': works" "$?" 0; rm -rf "$D"/before-rename-*
  if [ -z "$way" ]; then check "cut off at step $stage: finishes" "$(state)" "$done_state"; else check "cut off at step $stage: undoes" "$(state)" "$before"; fi
done; done
# A stand-in for one of its tools: runs the real one, then, on its nth call only, does something more.
stand_in() { # <tool> <nth> <what>
  mkdir -p "$tmp/bin"; rm -f "$tmp/calls"
  printf '#!/bin/bash\n/usr/bin/env PATH=/usr/bin:/bin %s "$@"; code=$?\necho >> "%s/calls"; [ "$(wc -l < "%s/calls")" -ne %s ] || { %s; }\nexit $code\n' "$1" "$tmp" "$tmp" "$2" "$3" > "$tmp/bin/$1"
  chmod +x "$tmp/bin/$1"
}
# Stopped with Control-C, or its window closed, after each step: mv renames the app, then replaces each file.
for step in "mv 1" "sed 1" "mv 2" "sed 2" "mv 3"; do for signal in INT TERM HUP; do
  fresh; before=$(state); stand_in $step "kill -$signal \$PPID; sleep 0.2"
  PATH="$tmp/bin:$PATH" run; check "$signal at $step: says so" "$?" 1; rm -rf "$tmp/bin" "$D"/before-rename-*
  grep -qF "everything was put back" "$tmp/out" || { echo "FAIL $signal at $step: message"; fail=1; }
  check "$signal at $step: puts everything back" "$(state)" "$before"
done; done
# Skink opens after the first check (its 3rd look at what's running), or while the app is renamed (its 5th).
fresh; stand_in ps 3 "echo '$A/Skink Gecko.app/Contents/MacOS/skink'"; PATH="$tmp/bin:$PATH" refuses "Skink opens before the rename" "Skink is open"
fresh; before=$(state); stand_in ps 5 "echo '$A/Skink Gecko.app/Contents/MacOS/skink'"; PATH="$tmp/bin:$PATH" run; check "Skink opens during the rename: says so" "$?" 1
rm -rf "$tmp/bin" "$D"/before-rename-*; check "Skink opens during the rename: puts everything back" "$(state)" "$before"
# Fails halfway: the second file can't be replaced, so the first and the app go back.
fresh; before=$(state); mkdir "$D/profiles.ini.skink-new"; run; check "a failure halfway: says so" "$?" 1
rmdir "$D/profiles.ini.skink-new" 2>/dev/null; rm -rf "$D"/before-rename-*; check "a failure halfway: puts everything back" "$(state)" "$before"
exit $fail
