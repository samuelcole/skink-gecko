#!/usr/bin/env bash
# Check a built app: its identity, that its data stays apart from Firefox's, and (with --signed) that macOS accepts it.
#   scripts/check.sh "<path>/Skink Gecko.app" [--signed]
#   scripts/check.sh "<path>/skink"                     (Linux and Windows)
set -uo pipefail
app="$1"; signed="${2:-}"
fail=0
expect() { if [ "$2" = "$3" ]; then echo "ok   $1: $2"; else echo "FAIL $1: got '$2', want '$3'"; fail=1; fi; }
if [ -d "$app/Contents" ]; then res="$app/Contents/Resources"; exe="$app/Contents/MacOS/skink"; else res="$app"; exe="$app/skink"; fi
windows=; if [ -f "$app/skink.exe" ]; then windows=1; exe="$app/skink.exe"; fi
# Git's bash on Windows has no unzip; Windows' own tar reads zips. Only the two forms used here.
command -v unzip >/dev/null || unzip() {
  case "$1" in
    -p) "$SYSTEMROOT/System32/tar.exe" -xOf "$2" "$3" ;;
    -l) "$SYSTEMROOT/System32/tar.exe" -tf "$2" "$3" | tr -d '\r' | sed 's/^/- - - /' ;;
  esac
}
plist() { /usr/libexec/PlistBuddy -c "Print $1" "$app/Contents/Info.plist" 2>/dev/null; }
ini() { sed -n "s/^$1=//p" "$res/application.ini" 2>/dev/null | tr -d '\r' | head -1; }
if [ -d "$app/Contents" ]; then
  expect "bundle ID" "$(plist CFBundleIdentifier)" "io.github.samuelcole.skink-gecko"
  expect "executable" "$(plist CFBundleExecutable)" "skink"
  expect "name" "$(plist CFBundleName)" "Skink"
  names="$res/en.lproj/InfoPlist.strings"
  # patches/finder-name.patch: Finder shows Skink for a file called "Skink Gecko.app" only with all three.
  expect "old file name" "$(plist CFBundleDisplayName)" "Skink Gecko"
  expect "localized name allowed" "$(plist LSHasLocalizedDisplayName)" "true"
  expect "name in Finder" "$(plutil -extract CFBundleDisplayName raw "$names" 2>/dev/null)" "Skink"
  expect "name in the menu bar" "$(plutil -extract CFBundleName raw "$names" 2>/dev/null)" "Skink"
  # A helper under its old name, left from an earlier build, would ship beside the new one.
  expect "GPU helper" "$(ls "$app/Contents/MacOS/gpu-helper.app/Contents/MacOS")" "Skink GPU Helper"
  expect "media helper" "$(ls "$app/Contents/MacOS/media-plugin-helper.app/Contents/MacOS")" "Skink Media Plugin Helper"
  for helper in gpu-helper media-plugin-helper; do
    expect "$helper's bundle ID" "$(/usr/libexec/PlistBuddy -c "Print CFBundleIdentifier" "$app/Contents/MacOS/$helper.app/Contents/Info.plist")" "io.github.samuelcole.skink-gecko-$helper"
  done
  # An older Mac then says so itself, rather than opening a window that can't work.
  expect "oldest macOS" "$(plist LSMinimumSystemVersion)" "$(cat "$(dirname "${BASH_SOURCE[0]}")/../macos.txt")"
  memory="$(dirname "$app")/Skink-Memory.zip"; [ -f "$memory" ] || memory=
  if ! python3 "$(dirname "${BASH_SOURCE[0]}")/check-macos.py" ${signed:+"$signed"} "$app" ${memory:+"$memory"}; then fail=1; fi
  # A default-link-handler candidate declares http and https; Launch Services
  # infers "web browser" from exactly this (no separate category key).
  urltypes=$(plist "CFBundleURLTypes" 2>/dev/null)
  # No pipe into grep -q here or below: it exits at the first match, which can kill the writer, and pipefail would count that as missing.
  if grep -qx '[[:space:]]*http' <<<"$urltypes" && grep -qx '[[:space:]]*https' <<<"$urltypes"; then
    echo "ok   Info.plist declares http and https URL types"
  else
    echo "FAIL Info.plist is missing a http or https CFBundleURLTypes entry"; fail=1
  fi
  # Firefox's own list takes over people's JSON, WebM, SVG, JavaScript and CSS files as soon as the app is installed.
  if python3 - "$app/Contents/Info.plist" <<'PY'
import plistlib, sys
types = plistlib.load(open(sys.argv[1], "rb")).get("CFBundleDocumentTypes", [])
# Claimed by its extension, a type that other apps only claim more broadly ("any text") moves here at any rank but None.
wrong = [t["CFBundleTypeName"] for t in types if t.get("LSHandlerRank") not in ("Alternate", "None")
         or t["LSHandlerRank"] != "None" and {"json", "webm"} & set(t.get("CFBundleTypeExtensions", []))]
sys.exit(f"these take over files: {wrong}" if wrong or not types else 0)
PY
  then echo "ok   Info.plist leaves files with the apps that open them"
  else echo "FAIL Info.plist takes over kinds of files that another app opens"; fail=1; fi
else
  # application.ini's Name is Firefox's internal base name on every system; Linux shows the brand name.
  expect "name" "$(unzip -p "$res/browser/omni.ja" localization/en-US/branding/brand.ftl 2>/dev/null | sed -n 's/^-brand-full-name = //p' | tr -d '\r')" "Skink"
fi
# The Linux .desktop entry (scripts/package-linux.sh builds it into the .deb,
# a separate artifact from the app this script otherwise checks) needs its
# own MimeType to be offered as a browser (xdg-settings, "Open With").
desktop=$(sed -n '/cat > "\$root\/usr\/share\/applications\/skink-gecko.desktop" <<.EOF./,/^EOF$/p' "$(dirname "${BASH_SOURCE[0]}")/package-linux.sh")
if grep -q "^Exec=skink-gecko %u$" <<<"$desktop"; then
  echo "ok   package-linux.sh's skink-gecko.desktop Exec takes one URL (%u)"
else
  echo "FAIL package-linux.sh's skink-gecko.desktop Exec doesn't take a URL (%u)"; fail=1
fi
mimetype=$(echo "$desktop" | sed -n 's/^MimeType=//p')
missing=
for scheme in "x-scheme-handler/http" "x-scheme-handler/https" "text/html"; do
  case ";$mimetype" in *";$scheme;"*) ;; *) missing="$missing $scheme";; esac
done
if [ -z "$missing" ]; then
  echo "ok   package-linux.sh's skink-gecko.desktop MimeType covers http, https and text/html"
else
  echo "FAIL package-linux.sh's skink-gecko.desktop MimeType is missing:$missing"; fail=1
fi
if [ -d "$app/Contents" ] || [ -n "$windows" ]; then profile="Skink Gecko"; else profile=".skink-gecko"; fi
expect "data folder" "$(ini Profile)" "$profile"
expect "single-instance name" "$(ini RemotingName)" "skink-default"
# The data folder and single-instance name are compiled into the binary too; it must not carry Firefox's.
carries() { if [ -n "$windows" ]; then grep -aqF "$profile" "$exe"; else strings "$exe" 2>/dev/null | grep -xF "$profile" >/dev/null; fi; }
if carries; then echo "ok   binary carries the Skink data folder"; else echo "FAIL binary doesn't carry the Skink data folder"; fail=1; fi
# Fluent needs every file a window links: one missing file leaves every string in the window blank, Firefox's too.
skink_xhtml=$(unzip -p "$res/browser/omni.ja" chrome/browser/content/browser/skink/skink.xhtml 2>/dev/null)
shell_xhtml=$(unzip -p "$res/browser/omni.ja" chrome/browser/content/browser/skink/next/shell.xhtml 2>/dev/null)
links=
for page in "$skink_xhtml" "$shell_xhtml"; do
  found=$(echo "$page" | sed -n 's/.*rel="localization" href="\([^"]*\)".*/\1/p')
  [ -n "$found" ] || { echo "FAIL found no localization links in skink.xhtml or next/shell.xhtml"; fail=1; }
  links=$(printf '%s\n%s\n' "$links" "$found" | sort -u)
  # A failed preprocessor run can leave a cut-off file that later builds reuse.
  case "$page" in
    *"</window>"*) ;;
    *) echo "FAIL skink.xhtml or next/shell.xhtml is cut off"; fail=1 ;;
  esac
done
# Mac audio needs a macOS-only helper (scripts/build-voice.sh); off macOS the
# meeting panel must not offer it at all, and the caption must not mention it.
meeting_options=$(echo "$skink_xhtml" | sed -n '/id="meetingSource"/,/<\/html:select>/p' | grep -c '<html:option')
if [ "$(uname)" = Darwin ]; then
  expect "meeting panel audio options" "$meeting_options" "3"
  case "$skink_xhtml" in
    *"Mac audio includes other apps"*) echo "ok   meeting caption mentions Mac audio" ;;
    *) echo "FAIL meeting caption doesn't mention Mac audio"; fail=1 ;;
  esac
else
  expect "meeting panel audio options" "$meeting_options" "1"
  case "$skink_xhtml" in
    *"Mac audio"*) echo "FAIL meeting panel still mentions Mac audio off macOS"; fail=1 ;;
    *) echo "ok   meeting panel doesn't mention Mac audio" ;;
  esac
fi
# An exact name match, and awk reads all of unzip's output: exiting early would kill unzip, and pipefail would count that as missing.
has() { unzip -l "$1" "$2" 2>/dev/null | awk -v n="$2" '$4 == n { found = 1 } END { exit !found }'; }
for f in $links; do
  if has "$res/browser/omni.ja" "localization/en-US/$f" || has "$res/omni.ja" "localization/en-US/$f"; then
    echo "ok   packaged $f"
  else
    echo "FAIL a window links $f, which isn't packaged"; fail=1
  fi
done
# Skink's agent ships in the app; nothing outside it is needed.
agent="$res/bin/skink-agent${windows:+.exe}"
if [ -e "$res/bin/skink" ]; then echo "FAIL unexpected Goose executable"; fail=1; fi
if v=$("$agent" --version 2>/dev/null | tr -d '\r'); then
  expect "agent version" "$v" "skink-agent 0.2.0"
else
  echo "FAIL missing or broken skink-agent"; fail=1
fi
# On Linux, every library the agent links must come with the system or the app.
if [ "$(uname)" = Linux ]; then
  missing=$(ldd "$agent" 2>&1 | grep "not found")
  if [ -z "$missing" ]; then echo "ok   agent libraries"; else echo "FAIL agent libraries: $missing"; fail=1; fi
fi
if [ -n "$windows" ]; then
  check_dlls() {
    if missing=$(python3 "$(dirname "${BASH_SOURCE[0]}")/check-dlls.py" "$2" 2>&1); then
      echo "ok   $1 libraries"
    else
      echo "FAIL $1 libraries: $missing"; fail=1
    fi
  }
  # The executable's directory is searched, not its sibling program's directory.
  check_dlls app "$res"
  check_dlls agent "$res/bin"
fi
if unzip -p "$res/browser/omni.ja" chrome/browser/content/browser/skink/ui/index.html | grep 'id="root"' >/dev/null; then echo "ok   React renderer"; else echo "FAIL missing React renderer"; fail=1; fi
for asset in actors/SkinkMenus.sys.mjs actors/SkinkObserve.sys.mjs actors/SkinkProviders.sys.mjs actors/SkinkServices.sys.mjs actors/SkinkUpdate.sys.mjs chrome/browser/content/browser/skink/ui/audio-capture-worklet.js; do
  if has "$res/browser/omni.ja" "$asset"; then
    echo "ok   packaged $asset"
  else
    echo "FAIL missing $asset"
    fail=1
  fi
done
# The new UI's own bundle (behind skink.ui.next): the shell and
# its module, and that the module list it ships (scripts/build-renderer.sh
# writes it from ui/vite.config.ts's own plugin) names no module from goose.
nextDir="chrome/browser/content/browser/skink/next"
next_assets=(shell.xhtml shell.mjs shell.css update.mjs bundle/shell.js)
if [ -d "$app/Contents" ]; then next_assets+=(parakeet.sys.mjs dictation-worklet.mjs); fi
for f in "${next_assets[@]}"; do
  if has "$res/browser/omni.ja" "$nextDir/$f"; then
    echo "ok   packaged $nextDir/$f"
  else
    echo "FAIL missing $nextDir/$f"; fail=1
  fi
done
if ! unzip -p "$res/browser/omni.ja" "$nextDir/bundle/modules.json" 2>/dev/null | python3 -c '
import json, sys
try:
    modules = json.load(sys.stdin)
except ValueError:
    sys.exit("FAIL bundle/modules.json is missing or not JSON")
if not isinstance(modules, list) or not modules:
    sys.exit("FAIL bundle/modules.json lists no modules")
hits = [m for m in modules if not isinstance(m, str) or "/goose/" in m or "/ui/desktop/" in m]
if hits:
    sys.exit("FAIL bundle/modules.json names a module under goose/ or the fork\x27s ui/desktop:\n" +
             "\n".join("     " + str(m) for m in hits))
print(f"ok   bundle/modules.json lists {len(modules)} module(s), none from goose")
'; then
  fail=1
fi
# The new UI's source (ui/next and the modules it imports) uses no web storage:
# it holds no state, the agent owns it. Reads the source, not the app, so it runs without $app.
if ! python3 "$(dirname "${BASH_SOURCE[0]}")/check-ui-next-storage.py"; then fail=1; fi
if [ "$signed" = "--signed" ]; then
  if ! python3 - "$res/skink-memory.json" "$(dirname "$app")/Skink-Memory.zip" <<'PY'
import hashlib, json, sys
with open(sys.argv[1]) as manifest, open(sys.argv[2], "rb") as archive:
    metadata = json.load(manifest)
    digest = hashlib.sha256()
    for chunk in iter(lambda: archive.read(1024 * 1024), b""):
        digest.update(chunk)
    if not metadata["build"].isdigit() or digest.hexdigest() != metadata["sha256"]:
        raise SystemExit("Memory archive does not match this build")
PY
  then echo "FAIL memory archive"; fail=1; fi
  if codesign --verify --strict "$agent"; then echo "ok   signed agent"; else echo "FAIL unsigned agent"; fail=1; fi
  if codesign --verify --deep --strict "$app" 2>&1; then echo "ok   codesign"; else echo "FAIL codesign"; fail=1; fi
  src=$(spctl --assess --type execute -vv "$app" 2>&1 | sed -n 's/^source=//p')
  expect "Gatekeeper" "$src" "Notarized Developer ID"
  if xcrun stapler validate "$app" >/dev/null 2>&1; then echo "ok   stapled"; else echo "FAIL not stapled"; fail=1; fi
fi
exit $fail
