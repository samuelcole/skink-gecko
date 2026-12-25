#!/bin/bash
# Renames an installed "Skink Gecko.app" to Skink.app, and keeps everything in it: site sign-ins and settings too.
# Firefox picks the browser profile by the app's path, so a rename in Finder would start an empty one.
#
#   scripts/rename-app.sh          rename
#   scripts/rename-app.sh --undo   go back to the old name
#
# It changes the app's file name in /Applications and one name in each of two small files, profiles.ini and
# installs.ini, after making copies of both. If anything isn't as expected, it stops before changing anything.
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
  [ -d "$old" ] && [ ! -L "$old" ] || stop "There is no $from.app in $apps."
  local id; id=$(plutil -extract CFBundleIdentifier raw "$old/Contents/Info.plist" 2>/dev/null)
  [ "$id" = io.github.samuelcole.skink-gecko ] || stop "$old is another app that is also called $from."
  if [ -e "$new" ] || [ -L "$new" ]; then
    stop "There is already a $to.app in $apps. If it's one you don't need, move it to the Trash, then run this again."
  fi
  [ -w "$apps" ] && [ -w "$old" ] || stop "This account can't change $old."
  if busy "$apps/Skink Gecko.app" || busy "$apps/Skink.app"; then
    stop "Skink is open, or is finishing an update. Quit it, wait a minute, then run this again."
  fi
  [ ! -e "$old/.skink-update.app" ] || stop "An update didn't finish. Open Skink, quit it, wait a minute, then run this again."

  local file
  for file in "$profiles" "$installs"; do
    [ -f "$file" ] && [ ! -L "$file" ] && [ -w "$file" ] || stop "Can't find or change $file. Open Skink once, quit it, then run this again."
  done
  [ "$(lines "$installs" "[$from_key]")" = 1 ] && [ "$(lines "$profiles" "[Install$from_key]")" = 1 ] ||
    stop "Skink's list of profiles doesn't name $old. Open that app once, quit it, then run this again."
  [ "$(lines "$installs" "[$to_key]")" = 0 ] && [ "$(lines "$profiles" "[Install$to_key]")" = 0 ] ||
    stop "Skink has already been used as $to.app on this Mac, and has another profile there. This can't choose between the two."
  local profile; profile=$(profile_in "$installs" "[$from_key]")
  [ -n "$profile" ] && [ "$profile" = "$(profile_in "$profiles" "[Install$from_key]")" ] && [ -f "$data/$profile/prefs.js" ] ||
    stop "Skink's list of profiles names a profile that isn't there."

  local backup; backup="$data/before-rename-$(date +%Y-%m-%d-%H%M%S)"
  mkdir "$backup" 2>/dev/null && cp -p "$profiles" "$installs" "$backup/" &&
    cmp -s "$profiles" "$backup/profiles.ini" && cmp -s "$installs" "$backup/installs.ini" ||
    stop "Can't copy the two files to $backup."

  # From here on, whatever goes wrong or interrupts it, put everything back.
  put_back() {
    trap '' INT TERM HUP
    trap - EXIT
    local ok=1
    if [ ! -e "$old" ] && [ -d "$new" ]; then mv "$new" "$old" || ok=; fi
    cp -p "$backup/profiles.ini" "$profiles" && cp -p "$backup/installs.ini" "$installs" || ok=
    rm -f "$profiles.skink-new" "$installs.skink-new"
    if [ -n "$ok" ]; then echo "That didn't work, so everything was put back as it was." >&2
    else echo "That didn't work, and not everything could be put back. Copies of the two files are in $backup." >&2; fi
    exit 1
  }
  trap put_back EXIT INT TERM HUP
  mv -n "$old" "$new" && [ -d "$new/Contents" ] && [ ! -e "$old" ] || exit 1
  swap_names "$installs" "$from_key" "$to_key" && swap_names "$profiles" "Install$from_key" "Install$to_key" || exit 1
  [ "$(profile_in "$installs" "[$to_key]")" = "$profile" ] && [ "$(profile_in "$profiles" "[Install$to_key]")" = "$profile" ] || exit 1
  trap - EXIT INT TERM HUP

  echo "Done. The app is now $new."
  echo "It opens with the same tasks, memories, sign-ins and settings, and still updates itself."
  echo "The two files it changed were copied first, to:"
  echo "  $backup"
  if [ "$to" = Skink ]; then echo "To go back to the old name, run this again with --undo."; fi
}

main "$@"
