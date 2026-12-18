#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
revision=$(cat memory.txt)
[[ "$revision" =~ ^[0-9a-f]{40}$ ]]
stage=$(mktemp -d)
stage=$(cd "$stage" && pwd -P)
trap 'rm -rf "$stage"' EXIT
# Build only the committed tree. Local checkouts can contain test stores and venvs.
source_dir=${SKINK_MEMORY_SOURCE:-"$stage/source"}
if [[ -z "${SKINK_MEMORY_SOURCE:-}" ]]; then
  git init -q "$source_dir"
  git -C "$source_dir" fetch --no-tags --depth 1 https://github.com/samuelcole/skink-memory.git "$revision"
fi
project="$stage/project"
mkdir "$project"
git -C "$source_dir" archive "$revision" | tar -x -C "$project"

# Same uv release and SHA-256 as the previous Goose runtime builder.
os=$(uname -s)
case "$os-$(uname -m)" in
  Darwin-arm64)
    sha=d905e1a64548255c3ed1235fc933e5f7d0d5b7351d2b458c715d47577fe1412c
    archive=uv-aarch64-apple-darwin
    ;;
  Linux-x86_64)
    sha=0bc2e0afabc7791518b20545e54bc5dec8c401b4063ce4b5060133a73210f8ee
    archive=uv-x86_64-unknown-linux-gnu
    ;;
  *)
    echo "The packaged memory runtime requires Apple silicon or Linux x86-64" >&2
    exit 1
    ;;
esac
curl -fsSL --retry 3 "https://github.com/astral-sh/uv/releases/download/0.13.12/$archive.tar.gz" -o "$stage/uv.tar.gz"
echo "$sha  $stage/uv.tar.gz" | shasum -a 256 -c -
tar -xzf "$stage/uv.tar.gz" -C "$stage" "$archive/uv"

export UV_PROJECT_ENVIRONMENT="$stage/venv" UV_PYTHON_INSTALL_DIR="$stage/python"
export UV_PYTHON_PREFERENCE=only-managed UV_NO_CONFIG=1
"$stage/$archive/uv" sync --frozen --no-dev --no-editable --python 3.12.13 --project "$project"
root="${SKINK_WORK_DIR:?}/skink-memory/runtime"
mkdir -p "$(dirname "$root")"
mkdir "$root"
base=$("$stage/venv/bin/python" -I -c 'import sys; print(sys.base_prefix)')
[[ "$base" == "$stage/python/"* ]]
copy_tree() {
  if [[ "$os" == Darwin ]]; then
    ditto "$1" "$2"
  else
    mkdir -p "$2"
    cp -a "$1/." "$2/"
  fi
}
copy_tree "$base" "$root/python"
copy_tree "$stage/venv/lib/python3.12/site-packages" "$root/python/lib/python3.12/site-packages"
python="$root/python/bin/python3.12"
export HF_HUB_DISABLE_IMPLICIT_TOKEN=1 HF_HOME="$root/hf-cache"
export HF_HUB_CACHE="$HF_HOME/hub" SENTENCE_TRANSFORMERS_HOME="$HF_HOME/hub"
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
