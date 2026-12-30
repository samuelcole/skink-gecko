#!/usr/bin/env bash
# The signing job must be able to package without running the app or agent.
set -euo pipefail
script="$(dirname "$0")/package-windows.sh"
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mkdir -p "$root"/{scripts,branding,dist/installer,dist/skink/bin}
cp "$script" "$root/scripts/"
cd "$root"
printf 'Version=1.0\n' > dist/skink/application.ini
touch dist/skink/precomplete dist/installer/7zSD.Win32.sfx branding/installer.tag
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
7z() { touch ../app.7z; }
export -f 7z
SKINK_BUILD_NUMBER=1 SKINK_WINDOWS_CHECK_DIR= scripts/package-windows.sh
set -- dist/*-setup.exe
test "$#" = 1
test -f "$1"
test ! -e "$LAUNCHED"
echo 'ok   Windows packaging does not launch the app or agent'
