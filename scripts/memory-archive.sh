#!/usr/bin/env bash
# The app signs the archive digest into its own resources. Build the optional
# runtime first so an update can never mix the app and another release's Python.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${SIGNING_IDENTITY:?}" "${APPLE_ID:?}" "${APPLE_ID_PASSWORD:?}" "${APPLE_TEAM_ID:?}"
[[ ${GITHUB_RUN_NUMBER:?} =~ ^[0-9]+$ ]]
test "$(uname -m)" = arm64
project="$PWD/goose/ui/desktop/src/skink-memory-runtime"
archive="$PWD/dist/Skink-Memory.zip"
stage=$(mktemp -d)
stage=$(cd "$stage" && pwd -P)
trap 'rm -rf "$stage"' EXIT
export UV_PROJECT_ENVIRONMENT="$stage/venv" UV_PYTHON_INSTALL_DIR="$stage/python"
export UV_PYTHON_PREFERENCE=only-managed UV_NO_CONFIG=1
"$project/bin/uv" sync --frozen --project "$project"
root="$stage/runtime"
mkdir "$root"
base=$("$stage/venv/bin/python" -I -c 'import sys; print(sys.base_prefix)')
[[ "$base" == "$stage/python/"* ]]
ditto "$base" "$root/python"
ditto "$stage/venv/lib/python3.12/site-packages" "$root/python/lib/python3.12/site-packages"
python="$root/python/bin/python3.12"
export HF_HUB_DISABLE_IMPLICIT_TOKEN=1 HF_HOME="$root/hf-cache"
"$python" -I -B - <<'PY'
import os
from pathlib import Path
from sentence_transformers import SentenceTransformer
model = "sentence-transformers/all-MiniLM-L6-v2"
revision = "1110a243fdf4706b3f48f1d95db1a4f5529b4d41"
SentenceTransformer(model, revision=revision)
refs = Path(os.environ["HF_HOME"]) / "hub" / ("models--" + model.replace("/", "--")) / "refs"
refs.mkdir(exist_ok=True)
(refs / "main").write_text(revision)
PY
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
                        "-s", os.environ["SIGNING_IDENTITY"], path], check=True)
PY
codesign --verify --strict "$python"
HF_HUB_OFFLINE=1 "$python" -I -B -c 'from skink_memory.cli import main; from sentence_transformers import SentenceTransformer; SentenceTransformer("sentence-transformers/all-MiniLM-L6-v2", local_files_only=True)'
ditto -c -k --keepParent "$root" "$archive"
xcrun notarytool submit "$archive" --apple-id "$APPLE_ID" --password "$APPLE_ID_PASSWORD" --team-id "$APPLE_TEAM_ID" --wait --timeout 1h
digest=$(shasum -a 256 "$archive" | awk '{print $1}')
printf '{"build":"%s","sha256":"%s"}\n' "$GITHUB_RUN_NUMBER" "$digest" > "dist/Skink Gecko.app/Contents/Resources/skink-memory.json"
