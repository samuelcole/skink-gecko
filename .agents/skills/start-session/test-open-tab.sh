#!/usr/bin/env bash
# Exercise the duplicate check without opening a tab or sending terminal input.
set -euo pipefail
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
cat > "$dir/rex" <<'EOF'
#!/usr/bin/env bash
case "$1 $2" in
  "session inspect") jq -n --arg label "$LABEL" '{windows:[{label:$label}]}' ;;
  "window new") exit 42 ;; # Reached launch; stop here.
  *) exit 99 ;;
esac
EOF
chmod +x "$dir/rex"
export PATH="$dir:$PATH" REX_BLOCK=fixture
check() {
  local code=0 output
  output=$(LABEL="$1" bash "$(dirname "$0")/open-tab.sh" SKK-625 test 2>&1) || code=$?
  if [[ $code != "$2" ]]; then
    echo "$1: expected exit $2, got $code: $output" >&2
    exit 1
  fi
  echo "$1: $code"
}
check skk-625 4
check skk-625-search 4
check skink:skk-625 4
check release-6:skk-625-search 4
check skk-6250 42
check skink:skk-6250-search 42
check skink:closed-skk-625 42
