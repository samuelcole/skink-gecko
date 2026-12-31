#!/usr/bin/env bash
# The signing job must be able to package without running the app or agent.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
stub=${1:-$repo/dist/installer/7zSD.Win32.sfx}
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mkdir -p "$root"/{scripts,branding,dist/installer,dist/skink/bin}
cp "$repo/scripts/"{package-windows.sh,windows-installer-icon.py} "$root/scripts/"
cp "$repo/branding/"{firefox.ico,installer.tag} "$root/branding/"
cp "$stub" "$root/dist/installer/7zSD.Win32.sfx"
cd "$root"
printf 'Version=1.0\n' > dist/skink/application.ini
touch dist/skink/precomplete
for dll in msvcp140 msvcp140_1 vcruntime140 vcruntime140_1; do
  touch "dist/skink/bin/$dll.dll"
done
export LAUNCHED="$root/launched"
for program in scripts/check.sh dist/skink/skink.exe dist/skink/bin/skink-agent.exe dist/installer/setup.exe; do
  printf '#!/usr/bin/env bash\ntouch "$LAUNCHED"\nexit 99\n' > "$program"
  chmod +x "$program"
done
# Stand-ins for the PE checker and archiver; no real Windows build is needed.
printf 'import sys\nfrom pathlib import Path\nassert (Path(sys.argv[1]) / "msvcp140.dll").is_file()\n' > scripts/check-dlls.py
7z() { printf 'test archive' > ../app.7z; }
export -f 7z
SKINK_BUILD_NUMBER=1 SKINK_WINDOWS_CHECK_DIR= scripts/package-windows.sh
set -- dist/*-setup.exe
test "$#" = 1
test -f "$1"
test ! -e "$LAUNCHED"
# The same check run by packaging must reject the unchanged Firefox stub.
if python3 scripts/windows-installer-icon.py branding/firefox.ico dist/installer/7zSD.Win32.sfx; then
  echo 'Unbranded self-extractor passed the icon check' >&2
  exit 1
fi
echo 'ok   Windows packaging does not launch the app or agent'
