#!/usr/bin/env bash
# The app signs the archive digest into its own resources. Build the optional
# runtime first so an update can never mix the app and another release's Python.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ ${SKINK_BUILD_NUMBER:?} =~ ^[0-9]+$ ]]
root="${SKINK_WORK_DIR:?}/skink-memory/runtime"
python="$root/python/bin/python3.12"
offline_check='from skink_memory.cli import main; from sentence_transformers import SentenceTransformer; SentenceTransformer("sentence-transformers/all-MiniLM-L6-v2", local_files_only=True)'

if [[ "$(uname -s)" == Darwin ]]; then
  : "${SKINK_SIGNING_IDENTITY:?}" "${SKINK_NOTARY_KEY:?}" "${SKINK_NOTARY_KEY_ID:?}" "${SKINK_NOTARY_ISSUER:?}"
  test "$(uname -m)" = arm64
  archive="$PWD/dist/Skink-Memory.zip"
  manifest="dist/Skink Gecko.app/Contents/Resources/skink-memory.json"
  # Sign native extension modules as well as the executable and its libraries.
  python3 - "$root" <<'PY'
import os
from pathlib import Path
import subprocess
import sys

root = Path(sys.argv[1])
magic = {bytes.fromhex(value) for value in (
    "feedface", "feedfacf", "cafebabe", "cafebabf"
)}
magic.update({value[::-1] for value in magic})
for path in root.rglob("*"):
    if path.is_symlink():
        if os.path.isabs(os.readlink(path)) or root not in path.resolve(strict=True).parents:
            raise ValueError(f"Nonportable runtime link: {path}")
        continue
    if not path.is_file():
        continue
    with path.open("rb") as stream:
        if stream.read(4) not in magic:
            continue
    if b"Mach-O" in subprocess.check_output(["file", "-b", path]):
        subprocess.run(["codesign", "--force", "--options", "runtime", "--timestamp",
                        "-s", os.environ["SKINK_SIGNING_IDENTITY"], path], check=True)
PY
  codesign --verify --strict "$python"
  env -i PATH=/usr/bin:/bin HOME="$HOME" HF_HOME="$root/hf-cache" HF_HUB_OFFLINE=1 "$python" -I -B -c "$offline_check"
  ditto -c -k --keepParent "$root" "$archive"
  xcrun notarytool submit "$archive" --key "$SKINK_NOTARY_KEY" --key-id "$SKINK_NOTARY_KEY_ID" --issuer "$SKINK_NOTARY_ISSUER" --wait --timeout 1h --output-format json > "$SKINK_WORK_DIR/memory-notary.json"
  test "$(plutil -extract status raw "$SKINK_WORK_DIR/memory-notary.json")" = Accepted
  digest=$(shasum -a 256 "$archive" | awk '{print $1}')
elif [[ "$(uname -s)" == MINGW* || "$(uname -s)" == MSYS* ]]; then
  root="$(cygpath -u "$SKINK_WORK_DIR")/skink-memory/runtime"
  archive="$PWD/dist/Skink-Memory-windows-x86_64.tar.gz"
  manifest="dist/skink/skink-memory.json"
  mkdir -p dist/skink
  test -z "$(find "$root" -type l)"
  python scripts/check-dlls.py --tree "$root/python"
  env -i SYSTEMROOT="$SYSTEMROOT" PATH=/c/Windows/System32 USERPROFILE="$root" HF_HOME="$root/hf-cache" HF_HUB_OFFLINE=1 "$root/python/python.exe" -I -B -X utf8 -c "$offline_check"
  tar -czf "$archive" -C "$(dirname "$root")" "$(basename "$root")"
  digest=$(sha256sum "$archive" | awk '{print $1}')
else
  test "$(uname -m)" = x86_64
  archive="$PWD/dist/Skink-Memory-linux-x86_64.tar.gz"
  manifest="dist/skink/skink-memory.json"
  # Same nonportable-link check as the macOS signing pass above; nothing to sign here.
  python3 - "$root" <<'PY'
from pathlib import Path
import os
import sys

root = Path(sys.argv[1])
for path in root.rglob("*"):
    if path.is_symlink():
        if os.path.isabs(os.readlink(path)) or root not in path.resolve(strict=True).parents:
            raise ValueError(f"Nonportable runtime link: {path}")
PY
  env -i PATH=/usr/bin:/bin HOME="$HOME" HF_HOME="$root/hf-cache" HF_HUB_OFFLINE=1 "$python" -I -B -c "$offline_check"
  tar -czf "$archive" -C "$(dirname "$root")" "$(basename "$root")"
  digest=$(sha256sum "$archive" | awk '{print $1}')
fi
usage=
[ "${SKINK_MARK_USAGE_RELEASE:-}" != 1 ] || usage=',"usage":true'
printf '{"build":"%s","sha256":"%s"%s}\n' "$SKINK_BUILD_NUMBER" "$digest" "$usage" > "$manifest"
