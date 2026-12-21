#!/usr/bin/env bash
# Turn the Linux build in dist/skink into dist/skink-gecko_<version>_amd64.deb.
# The package version is Firefox's plus SKINK_BUILD_NUMBER (default: the commit count),
# so a later build always installs as an upgrade.
set -euo pipefail
cd "$(dirname "$0")/.."
app=dist/skink
version=$(sed -n 's/^Version=//p' "$app/application.ini" | head -1)
[[ $version =~ ^[0-9][0-9.]*$ ]] || { echo "Unexpected app version '$version'" >&2; exit 1; }
build=${SKINK_BUILD_NUMBER:-$(git rev-list --count HEAD)}
[[ $build =~ ^[0-9]+$ ]]
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT

mkdir -p "$root/opt" "$root/usr/bin" "$root/usr/share/applications" \
  "$root/usr/share/icons/hicolor/128x128/apps" "$root/DEBIAN"
cp -a "$app" "$root/opt/skink-gecko"
ln -s /opt/skink-gecko/skink "$root/usr/bin/skink-gecko"
cp "$app/browser/chrome/icons/default/default128.png" "$root/usr/share/icons/hicolor/128x128/apps/skink-gecko.png"
cat > "$root/usr/share/applications/skink-gecko.desktop" <<'EOF'
[Desktop Entry]
Type=Application
Name=Skink Gecko
Comment=Chat with an agent beside the web
Exec=skink-gecko %u
Icon=skink-gecko
Terminal=false
Categories=Network;WebBrowser;
MimeType=x-scheme-handler/http;x-scheme-handler/https;text/html;
EOF
# The agent links system libraries (libcurl among them); let dpkg name the packages and versions.
shlibs=$(mktemp -d)
mkdir "$shlibs/debian" && touch "$shlibs/debian/control"
agent_deps=$(cd "$shlibs" && dpkg-shlibdeps -O "$root/opt/skink-gecko/bin/skink-agent" | sed -n 's/^shlibs:Depends=//p')
rm -rf "$shlibs"
[[ -n $agent_deps ]]
cat > "$root/DEBIAN/control" <<EOF
Package: skink-gecko
Version: $version+$build
Architecture: amd64
Maintainer: Skink <noreply@github.com>
Section: web
Priority: optional
Installed-Size: $(du -sk "$root" | cut -f1)
Depends: libc6, libstdc++6, libgtk-3-0t64 | libgtk-3-0, libasound2t64 | libasound2, libdbus-1-3, libx11-xcb1, libxtst6, $agent_deps
Description: Skink's own browser window
 Chat with an agent, with web pages beside the chat. Built from Firefox's source.
EOF
out="dist/skink-gecko_${version}+${build}_amd64.deb"
dpkg-deb --root-owner-group -Zxz --build "$root" "$out" >/dev/null
echo "$out"
