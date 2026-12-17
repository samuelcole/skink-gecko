#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
(cd goose && source bin/activate-hermit >/dev/null && cd ui/desktop && node scripts/prepare-memory-runtime.mjs)
project="$PWD/goose/ui/desktop/src/skink-memory-runtime"
stage=$(mktemp -d)
stage=$(cd "$stage" && pwd -P)
trap 'rm -rf "$stage"' EXIT
export UV_PROJECT_ENVIRONMENT="$stage/venv" UV_PYTHON_INSTALL_DIR="$stage/python"
export UV_PYTHON_PREFERENCE=only-managed UV_NO_CONFIG=1
"$project/bin/uv" sync --frozen --project "$project"
root="${RUNNER_TEMP:?}/skink-memory/runtime"
mkdir -p "$(dirname "$root")"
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
