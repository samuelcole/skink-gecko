#!/usr/bin/env bash
# Builds Skink Gecko's icons from branding/icon.svg, the same skink mark Skink's
# site uses (public/mark.svg in samuelcole/skink-web). Run it after changing the
# SVG, and commit what it writes (actool stamps Assets.car, so it differs byte
# for byte on each run even when the icon doesn't):
#   branding/Assets.car      the app icon (Info.plist names AppIcon, which macOS
#                            reads before firefox.icns)
#   branding/firefox.icns    the app icon wherever Assets.car isn't read
#   branding/document.icns   files and links that open in Skink Gecko: a page
#                            with the skink on it
#   branding/default*.png    window icons; Linux packages default128.png
#   branding/content/about-logo*  the logo Firefox's own windows and pages show
#                            (the About window, about:privatebrowsing)
#   branding/*.ico, wiz*.bmp, VisualElements_*.png, PrivateBrowsing_*.png
#                            Windows: the app, its documents, the taskbar menu,
#                            the installer's pages and the Start menu tile
# Needs Xcode (actool, swift) on a Mac.
#   scripts/make-icon.sh
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# An Icon Composer icon: the Skink green as the fill and the skink as one
# layer, so macOS draws it in its own icon shape. The layer is the SVG without
# its rounded green background, whose <rect> must stay on a line of its own.
mkdir -p "$work/AppIcon.icon/Assets"
sed '/<rect /d' branding/icon.svg > "$work/AppIcon.icon/Assets/skink.svg"
cat > "$work/AppIcon.icon/icon.json" <<'EOF'
{
  "fill" : { "solid" : "srgb:0.07059,0.32941,0.26275,1.00000" },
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

# Renders the SVG as PNGs: each argument after the SVG is <size>:<path>. With
# ":page" at the end, it draws the document icon instead: a white page with a
# folded corner and the skink in the middle.
cat > "$work/render.swift" <<'EOF'
import AppKit
let svg = NSImage(contentsOfFile: CommandLine.arguments[1])!
for arg in CommandLine.arguments.dropFirst(2) {
  // The size is up to the first colon; a path may contain colons itself.
  let colon = arg.firstIndex(of: ":")!
  let size = Int(arg[..<colon])!, s = CGFloat(size)
  var path = String(arg[arg.index(after: colon)...])
  let isPage = path.hasSuffix(":page")
  if isPage { path.removeLast(":page".count) }
  let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size,
    bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
    colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  if isPage {
    let w = s * 0.75, h = s * 0.94, x = (s - w) / 2, y = (s - h) / 2, fold = s * 0.2
    let line = max(1, s / 128)
    let page = NSBezierPath()
    page.move(to: NSPoint(x: x, y: y))
    page.line(to: NSPoint(x: x + w, y: y))
    page.line(to: NSPoint(x: x + w, y: y + h - fold))
    page.line(to: NSPoint(x: x + w - fold, y: y + h))
    page.line(to: NSPoint(x: x, y: y + h))
    page.close()
    page.lineWidth = line
    NSColor.white.setFill(); page.fill()
    NSColor(white: 0.72, alpha: 1).setStroke(); page.stroke()
    let corner = NSBezierPath()
    corner.move(to: NSPoint(x: x + w - fold, y: y + h))
    corner.line(to: NSPoint(x: x + w - fold, y: y + h - fold))
    corner.line(to: NSPoint(x: x + w, y: y + h - fold))
    corner.close()
    corner.lineWidth = line
    NSColor(white: 0.88, alpha: 1).setFill(); corner.fill(); corner.stroke()
    let logo = s * 0.48
    svg.draw(in: NSRect(x: (s - logo) / 2, y: y + h * 0.18, width: logo, height: logo))
  } else {
    svg.draw(in: NSRect(x: 0, y: 0, width: s, height: s))
  }
  NSGraphicsContext.restoreGraphicsState()
  try! rep.representation(using: .png, properties: [:])!
    .write(to: URL(fileURLWithPath: path))
}
EOF

# Window icons, at the sizes Firefox's branding ships, and the About logo.
args=()
for size in 16 22 24 32 48 64 128 256; do args+=("$size:branding/default$size.png"); done
mkdir -p branding/content
for name in about-logo about-logo-private; do
  args+=("192:branding/content/$name.png" "384:branding/content/$name@2x.png")
done
# The app and document icons, at every size an icns holds.
mkdir "$work/firefox.iconset" "$work/document.iconset"
for entry in 16x16:16 16x16@2x:32 32x32:32 32x32@2x:64 128x128:128 128x128@2x:256 \
  256x256:256 256x256@2x:512 512x512:512 512x512@2x:1024; do
  args+=("${entry#*:}:$work/firefox.iconset/icon_${entry%%:*}.png")
  args+=("${entry#*:}:$work/document.iconset/icon_${entry%%:*}.png:page")
done
swift "$work/render.swift" branding/icon.svg "${args[@]}"
cp branding/icon.svg branding/content/about-logo.svg
for name in firefox document; do
  iconutil -c icns -o "branding/$name.icns" "$work/$name.iconset"
done
swift scripts/windows-icons.swift branding/icon.svg "$work/document.iconset/icon_512x512@2x.png" branding
