#!/usr/bin/env bash
# Fetch and unpack the macOS SDK Firefox needs, into $1, and print its path.
#
# Firefox's bootstrap downloads the SDK from Apple in one go. Apple's server
# often cuts that transfer short, and the bootstrap's retries can't recover
# from it, so CI fetches the package here in chunks, checks it against
# Firefox's own checksum, and unpacks it with Firefox's own script.
set -euo pipefail
cd "$(dirname "$0")/.."
out=$1
need=$(grep -A1 'def mac_sdk_min_version' firefox/build/moz.configure/toolchain.configure | grep -o '"[0-9.]*"' | tr -d '"')
[ -n "$need" ] || { echo "Could not read Firefox's minimum macOS SDK" >&2; exit 1; }
entry=$(grep -A12 "symbol: TM(sdk$need)" firefox/taskcluster/kinds/toolchain/macos-sdk.yml)
url=$(grep -o 'https://[^ ]*\.pkg' <<<"$entry" | head -1)
sha=$(grep -oE '\b[0-9a-f]{128}\b' <<<"$entry" | head -1)
prefix=$(grep -o 'Library/[^ ]*MacOSX[0-9.]*\.sdk' <<<"$entry" | head -1)
[ -n "$url" ] && [ -n "$sha" ] && [ -n "$prefix" ] || { echo "No SDK $need entry in macos-sdk.yml" >&2; exit 1; }
echo "macOS SDK $need from $url" >&2

pkg=$(mktemp -d)/sdk.pkg
# Some CDN edges close open-ended requests at 16 MiB, including resumes.
# Retry each bounded range separately so a partial response never enters the SDK.
start=0
while :; do
  end=$((start + 8 * 1024 * 1024 - 1))
  curl -fsSL --retry 5 --retry-all-errors --range "$start-$end" -D "$pkg.headers" -o "$pkg.part" "$url"
  range=$(awk 'tolower($1) == "content-range:" {print $3}' "$pkg.headers" | tr -d '\r' | tail -1)
  total=${range##*/}
  [[ "$total" =~ ^[0-9]+$ ]] || { echo "Missing SDK byte range" >&2; exit 1; }
  if (( end >= total )); then end=$((total - 1)); fi
  [[ "$range" == "$start-$end/$total" ]] && [ "$(wc -c < "$pkg.part")" -eq "$((end - start + 1))" ] || {
    echo "Unexpected SDK byte range: $range" >&2; exit 1;
  }
  cat "$pkg.part" >> "$pkg"
  start=$((end + 1))
  if (( start == total )); then break; fi
done
rm -f "$pkg.part" "$pkg.headers"
[ "$(shasum -a 512 "$pkg" | cut -d' ' -f1)" = "$sha" ] || { echo "SDK package checksum mismatch" >&2; exit 1; }

rm -rf "$out"; mkdir -p "$out"
(cd firefox && ./mach python taskcluster/scripts/misc/unpack-sdk.py "file://$pkg" "$sha" "$prefix" "$out") >&2
rm -f "$pkg"
got=$(/usr/libexec/PlistBuddy -c "Print :Version" "$out/SDKSettings.plist")
[ "$got" = "$need" ] || { echo "Unpacked SDK is $got, not $need" >&2; exit 1; }
echo "$out"
