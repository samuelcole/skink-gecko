#!/usr/bin/env bash
# Checks the App Store Connect API key file scripts/release.sh needs before
# notarizing. Exits 1 with a message if the key can't be used; silent and 0 if fine.
#   scripts/check-notary-key.sh <path-to-.p8>
set -euo pipefail
path=${1:?usage: scripts/check-notary-key.sh <path-to-.p8>}
fail() { echo "check-notary-key.sh: $*" >&2; exit 1; }
[ -f "$path" ] || fail "no API key file at \"$path\""
[ -r "$path" ] || fail "can't read \"$path\""
perm=$(stat -L -f %Lp "$path")
[[ "$perm" =~ ^[0-7]00$ ]] || fail "\"$path\" permissions are $perm, not owner-only (chmod 600)"
