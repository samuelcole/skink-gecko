#!/bin/bash
# Renames an installed "Skink Gecko.app" to Skink.app, and keeps everything in it: site sign-ins and settings too.
# Firefox picks the browser profile by the app's path, so a rename in Finder would start an empty one.
#
#   scripts/rename-app.sh          rename
#   scripts/rename-app.sh --undo   go back to the old name
#
# It changes the app's file name in /Applications and one name in each of two small files, profiles.ini and
# installs.ini, after making copies of both. If anything isn't as expected, it stops before changing anything.
# If a power cut stopped it halfway, or someone renamed the app in Finder and hasn't opened it since, running it finishes the job.
# bash 3.2, and nothing that a Mac doesn't come with. Tests: scripts/test-rename-app.sh.
set -u

# Everything is in functions, so a copy that was cut off while downloading does nothing.
stop() { printf '%s\nNothing was changed.\n' "$*" >&2; exit 1; }

# How many lines of a file are exactly this.
lines() { grep -cxF -- "$2" "$1"; }

# The profile folder that a section of a file names.
profile_in() { awk -v s="$2" '$0 == s { on = 1; next } /^\[/ { on = 0 } on && sub(/^Default=/, "") { print; exit }' "$1"; }

# Is a program from this app running, or the updater's installer, which has the app's path as an argument?
busy() { local all; all=$(ps -axww -o command=); grep -qF -e "$1/" -e "$1 " <<<"$all"; }

# Which of two sections a file has: "from", "to", or nothing if it has neither, both or one of them twice.
has() { case "$(lines "$1" "[$2]") $(lines "$1" "[$3]")" in "1 0") echo from ;; "0 1") echo to ;; esac; }

swap_names() { # <file> <old section> <new section>: written beside the file, then moved over it in one step
  sed "s/^\[$2\]\$/[$3]/" "$1" > "$1.skink-new" && mv -f "$1.skink-new" "$1"
}

main() {
  local apps=${SKINK_RENAME_APPS:-/Applications} # the tests' own folders
  local data=${SKINK_RENAME_DATA:-$HOME/Library/Application Support/Skink Gecko}
  # Firefox's names for "/Applications/Skink Gecko.app" and "/Applications/Skink.app": a hash of the path.
  local gecko_key=9319D2F3D4838B4A skink_key=40D9708947DEFD5A
  local from="Skink Gecko" to="Skink" from_key=$gecko_key to_key=$skink_key
  case "$#:${1:-}" in
    0:) ;;
    1:--undo) from="Skink" to="Skink Gecko" from_key=$skink_key to_key=$gecko_key ;;
    *) echo "usage: rename-app.sh [--undo]" >&2; exit 2 ;;
  esac
  local old="$apps/$from.app" new="$apps/$to.app" profiles="$data/profiles.ini" installs="$data/installs.ini"

  [ "$(uname)" = Darwin ] || stop "This is only for a Mac."
  [ "$(id -u)" != 0 ] || stop "Run this without sudo."
  local app="$old"
  if [ -e "$new" ] || [ -L "$new" ]; then
    if [ -e "$old" ] || [ -L "$old" ]; then
      stop "There is already a $to.app in $apps. If it's one you don't need, move it to the Trash, then run this again."
    fi
    app="$new"
  fi
  [ -d "$app" ] && [ ! -L "$app" ] || stop "There is no $from.app in $apps."
  local id; id=$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist" 2>/dev/null)
  [ "$id" = io.github.samuelcole.skink-gecko ] || stop "$app is another app with the same name."
  [ -w "$apps" ] && [ -w "$app" ] || stop "This account can't change $app."
  local open="Skink is open, or is finishing an update. Quit it, wait a minute, then run this again."
  if busy "$old" || busy "$new"; then stop "$open"; fi
  [ ! -e "$app/.skink-update.app" ] || stop "An update didn't finish. Open Skink, quit it, wait a minute, then run this again."

  local file
  for file in "$profiles" "$installs"; do
    [ -f "$file" ] && [ ! -L "$file" ] && [ -w "$file" ] || stop "Can't find or change $file. Open Skink once, quit it, then run this again."
  done
  local in_installs in_profiles
  in_installs=$(has "$installs" "$from_key" "$to_key") in_profiles=$(has "$profiles" "Install$from_key" "Install$to_key")
  if [ -z "$in_installs" ] || [ -z "$in_profiles" ]; then
    if [ "$(lines "$installs" "[$to_key]")" != 0 ] || [ "$(lines "$profiles" "[Install$to_key]")" != 0 ]; then
      stop "Skink has already been used as $to.app on this Mac, and has another profile there. This can't choose between the two."
    fi
    stop "Skink's list of profiles doesn't name the app in $apps."
  fi
  if [ "$app $in_installs $in_profiles" = "$new to to" ]; then stop "The app is already called $to.app, and has its profile."; fi
  local installs_key=$from_key profiles_key=$from_key profile
  [ "$in_installs" = from ] || installs_key=$to_key
  [ "$in_profiles" = from ] || profiles_key=$to_key
  profile=$(profile_in "$installs" "[$installs_key]")
  [ -n "$profile" ] && [ "$profile" = "$(profile_in "$profiles" "[Install$profiles_key]")" ] && [ -f "$data/$profile/prefs.js" ] ||
    stop "Skink's list of profiles names a profile that isn't in $data."

  local backup; backup="$data/before-rename-$(date +%Y-%m-%d-%H%M%S)-$$"
  mkdir "$backup" 2>/dev/null && cp -p "$profiles" "$installs" "$backup/" &&
    cmp -s "$profiles" "$backup/profiles.ini" && cmp -s "$installs" "$backup/installs.ini" ||
    stop "Can't copy the two files to $backup."

  # The checks above took a moment.
  if busy "$old" || busy "$new"; then rm -rf "$backup"; stop "$open"; fi

  # From here on, whatever goes wrong or interrupts it, put back what was changed.
  local moved='' installs_changed='' profiles_changed=''
  put_back() {
    trap '' INT TERM HUP
    trap - EXIT
    local ok=1
    if [ -n "$profiles_changed" ]; then cp "$backup/profiles.ini" "$profiles" || ok=; fi
    if [ -n "$installs_changed" ]; then cp "$backup/installs.ini" "$installs" || ok=; fi
    if [ -n "$moved" ] && [ ! -e "$old" ] && [ -d "$new" ]; then mv "$new" "$old" || ok=; fi
    rm -f "$profiles.skink-new" "$installs.skink-new"
    if [ -n "$ok" ]; then echo "That didn't work, so everything was put back as it was." >&2
    else echo "That didn't work, and not everything could be put back. Copies of the two files are in $backup." >&2; fi
    exit 1
  }
  trap put_back EXIT INT TERM HUP
  if [ "$app" = "$old" ]; then
    moved=1; mv -n "$old" "$new" && [ -d "$new/Contents" ] && [ ! -e "$old" ] || exit 1
    if busy "$old" || busy "$new"; then echo "Skink was just opened." >&2; exit 1; fi
  fi
  if [ "$in_installs" = from ]; then installs_changed=1; swap_names "$installs" "$from_key" "$to_key" || exit 1; fi
  if [ "$in_profiles" = from ]; then profiles_changed=1; swap_names "$profiles" "Install$from_key" "Install$to_key" || exit 1; fi
  [ "$(profile_in "$installs" "[$to_key]")" = "$profile" ] && [ "$(profile_in "$profiles" "[Install$to_key]")" = "$profile" ] || exit 1
  trap - EXIT INT TERM HUP

  echo "Done. The app is now $new."
  echo "It opens with the same tasks, memories, sign-ins and settings, and still updates itself."
  echo "The two files it changed were copied first, to:"
  echo "  $backup"
  if [ "$to" = Skink ]; then echo "To go back to the old name, run this again with --undo."; fi
}

main "$@"
