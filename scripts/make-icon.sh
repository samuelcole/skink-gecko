#!/usr/bin/env bash
# Builds Skink Gecko's app icons from branding/icon.svg, the same skink icon
# the goose fork uses (ui/desktop/src/images/icon.svg). Run it after changing
# the SVG, and commit what it writes (actool stamps Assets.car, so it differs
# byte for byte on each run even when the icon doesn't):
#   branding/Assets.car    macOS icon (Info.plist names AppIcon, which macOS reads
#                          before branding/firefox.icns, the goose fork's icon.icns)
#   branding/default*.png  window icons; Linux packages default128.png
# Needs Xcode (actool) on a Mac.
#   scripts/make-icon.sh
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# An Icon Composer icon: the Skink green as the fill and the skink as one
# layer, so macOS draws it in its own icon shape. The layer is the SVG without
# its rounded green background.
mkdir -p "$work/AppIcon.icon/Assets"
sed '/<rect /d' branding/icon.svg > "$work/AppIcon.icon/Assets/skink.svg"
cat > "$work/AppIcon.icon/icon.json" <<'EOF'
{
  "fill" : { "solid" : "srgb:0.18039,0.49020,0.35686,1.00000" },
  "groups" : [
    {
      "layers" : [ { "image-name" : "skink.svg", "name" : "skink", "glass" : false } ],
      "shadow" : { "kind" : "neutral", "opacity" : 0.5 },
      "translucency" : { "enabled" : false, "value" : 0.5 }
    }
  ],
  "supported-platforms" : { "squares" : [ "macOS" ] }
}
EOF
mkdir "$work/out"
xcrun actool "$work/AppIcon.icon" --compile "$work/out" --platform macosx \
  --minimum-deployment-target 11.0 --app-icon AppIcon \
  --output-partial-info-plist "$work/out/partial.plist" >/dev/null
cp "$work/out/Assets.car" branding/Assets.car

# Window icons, at the sizes Firefox's branding ships, from the full SVG.
cat > "$work/render.swift" <<'EOF'
import AppKit
let svg = NSImage(contentsOfFile: CommandLine.arguments[1])!
for arg in CommandLine.arguments.dropFirst(2) {
  let size = Int(arg)!
  let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size,
    bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
    colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  svg.draw(in: NSRect(x: 0, y: 0, width: size, height: size))
  NSGraphicsContext.restoreGraphicsState()
  try! rep.representation(using: .png, properties: [:])!
    .write(to: URL(fileURLWithPath: "branding/default\(size).png"))
}
EOF
swift "$work/render.swift" branding/icon.svg 16 22 24 32 48 64 128 256
