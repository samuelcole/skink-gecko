#!/usr/bin/env bash
# Check the names selected by each platform's build inputs, without building Firefox.
set -euo pipefail
cd "$(dirname "$0")/.."

check() {
  if [ "$2" != "$3" ]; then
    printf 'FAIL %s: got <%s>, expected <%s>\n' "$1" "$2" "$3" >&2
    failed=1
  fi
}

names() (
  unset SKINK_DISPLAY_NAME SKINK_APP_PROFILE
  SKINK_MACOS_SDK=
  ac_add_options() { :; }
  mk_add_options() { :; }
  platform=$1
  uname() { printf '%s\n' "$platform"; }
  . mozconfig
  . branding/configure.sh
  printf '%s | %s | %s | %s\n' "$MOZ_APP_DISPLAYNAME" "${SKINK_DISPLAY_NAME:-$MOZ_APP_DISPLAYNAME}" "$SKINK_APP_PROFILE" "$MOZ_MACBUNDLE_ID"
)

failed=0
check 'Mac bundle file, display name, profile and ID suffix' "$(names Darwin)" 'Skink Gecko | Skink | Skink Gecko | skink-gecko'
check 'Linux build and profile names' "$(names Linux)" 'Skink Gecko | Skink Gecko | .skink-gecko | skink-gecko'
for windows in MINGW64_NT-10.0 MSYS_NT-10.0; do
  check "$windows display and profile names" "$(names "$windows")" 'Skink Gecko | Skink | Skink Gecko | skink-gecko'
done
check 'NSIS application name' "$(awk '$2 == "BrandFullName" {print substr($0, index($0, "\""))}' branding/branding.nsi)" '"Skink"'
check 'NSIS installed name' "$(awk '$2 == "BrandFullNameInternal" {print substr($0, index($0, "\""))}' branding/branding.nsi)" '"Skink"'
check 'extraction window title' "$(grep '^Title=' branding/installer.tag)" 'Title="Skink"'
[ "$failed" -eq 0 ] && echo 'ok: platform branding inputs'
