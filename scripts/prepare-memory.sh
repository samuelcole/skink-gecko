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
  MINGW*-x86_64 | MSYS*-x86_64)
    os=Windows
    sha=12c4aa5774d2924cbc8b9b7a6b351951f9dfc5d7f11995742ed558434114bd1d
    archive=uv-x86_64-pc-windows-msvc
    ;;
  *)
    echo "The packaged memory runtime requires Apple silicon, Linux x86-64 or Windows x86-64" >&2
    exit 1
    ;;
esac
download() {
  curl -fsSL --retry 3 "https://github.com/astral-sh/uv/releases/download/0.13.12/$1" -o "$stage/$1"
  echo "$sha  $stage/$1" | "${@:2}"
}
if [[ $os == Windows ]]; then
  download "$archive.zip" sha256sum -c -
  # Git's bash has no unzip; Windows' own tar reads zips.
  mkdir "$stage/$archive"
  "$SYSTEMROOT/System32/tar.exe" -xf "$stage/$archive.zip" -C "$stage/$archive" uv.exe
  venv_python="$stage/venv/Scripts/python.exe" site_packages=Lib/site-packages python_name=python.exe
else
  download "$archive.tar.gz" shasum -a 256 -c -
  tar -xzf "$stage/$archive.tar.gz" -C "$stage" "$archive/uv"
  venv_python="$stage/venv/bin/python" site_packages=lib/python3.12/site-packages python_name=bin/python3.12
fi

export UV_PROJECT_ENVIRONMENT="$stage/venv" UV_PYTHON_INSTALL_DIR="$stage/python"
export UV_PYTHON_PREFERENCE=only-managed UV_NO_CONFIG=1
"$stage/$archive/uv" sync --frozen --no-dev --no-editable --python 3.12.13 --project "$project"
work=${SKINK_WORK_DIR:?}
[[ $os != Windows ]] || work=$(cygpath -u "$work")
root="$work/skink-memory/runtime"
mkdir -p "$(dirname "$root")"
mkdir "$root"
base=$("$venv_python" -I -c 'import sys; print(sys.base_prefix)' | tr -d '\r')
if [[ $os == Windows ]]; then
  # The temporary folder has more than one spelling here, so check for the folder itself.
  base=$(cygpath -u "$base")
  test "$(dirname "$base")" -ef "$stage/python"
else
  [[ "$base" == "$stage/python/"* ]]
fi
copy_tree() {
  if [[ "$os" == Darwin ]]; then
    ditto "$1" "$2"
  else
    mkdir -p "$2"
    cp -a "$1/." "$2/"
  fi
}
copy_tree "$base" "$root/python"
copy_tree "$stage/venv/$site_packages" "$root/python/$site_packages"
python="$root/python/$python_name"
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
if [[ $os == Windows ]]; then
  # A clean Windows doesn't have Visual C++'s runtime, which PyTorch needs. The agent's build has it.
  cp -n "${SKINK_AGENT_DIR:?}"/{msvcp140,vcruntime140}*.dll "$root/python/"
  # Headers for compiling against PyTorch: never loaded, and their paths are too long for Windows.
  rm -rf "$root/python/$site_packages/torch/include"
  # pywin32's editor: never used, and it needs MFC, which a clean Windows doesn't have.
  rm -rf "$root/python/$site_packages/pythonwin"
  "$python" -I -B - "$root" <<'PY'
# The model cache links its files to blobs, and an ordinary Windows user can't create links.
import shutil
import sys
from pathlib import Path
root = Path(sys.argv[1])
for path in list((root / "hf-cache").rglob("*")):
    if path.is_symlink():
        target = path.resolve(strict=True)
        path.unlink()
        shutil.copyfile(target, path)
for blobs in list((root / "hf-cache/hub").glob("*/blobs")):
    shutil.rmtree(blobs)
# Windows allows 259 characters. Leave room for a 20-character user name and the
# 36-character folder it's installed through, under AppData/Local/Skink/runtimes.
longest = max((str(p.relative_to(root.parent)) for p in root.rglob("*")), key=len)
print("Longest path in the memory runtime:", len(longest), longest)
if len(longest) > 163:
    sys.exit("Too long for Windows")
PY
fi
