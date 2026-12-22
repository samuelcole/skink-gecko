// Draws Windows' icons and installer pictures; run by scripts/make-icon.sh.
//   swift windows-icons.swift <icon.svg> <document icon, 1024 px PNG> <branding folder>
import AppKit

let svg = NSImage(contentsOfFile: CommandLine.arguments[1])!
let page = NSImage(contentsOfFile: CommandLine.arguments[2])!
let out = CommandLine.arguments[3] + "/"

func draw(_ w: Int, _ h: Int, _ body: () -> Void) -> NSBitmapImageRep {
  let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h,
    bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
    colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 32)!
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  NSGraphicsContext.current!.imageInterpolation = .high
  body()
  NSGraphicsContext.restoreGraphicsState()
  return rep
}

func bytes<T: FixedWidthInteger>(_ v: T) -> Data { withUnsafeBytes(of: v.littleEndian) { Data($0) } }

// Blue, green, red, alpha, from the bottom row up, as Windows bitmaps store them.
func pixels(_ rep: NSBitmapImageRep) -> [[UInt8]] {
  let byte = { (f: CGFloat) in UInt8(max(0, min(255, (f * 255).rounded()))) }
  var all: [[UInt8]] = []
  for y in stride(from: rep.pixelsHigh - 1, through: 0, by: -1) {
    for x in 0..<rep.pixelsWide {
      let c = rep.colorAt(x: x, y: y)!
      all.append([byte(c.blueComponent), byte(c.greenComponent), byte(c.redComponent), byte(c.alphaComponent)])
    }
  }
  return all
}

// Bitmaps up to 128 pixels and a PNG at 256, which the resource compiler and the installer both read.
func ico(_ image: NSImage, _ name: String) {
  let sizes = [16, 24, 32, 48, 64, 128, 256]
  let images = sizes.map { (size: Int) -> Data in
    let rep = draw(size, size) { image.draw(in: NSRect(x: 0, y: 0, width: size, height: size)) }
    if size == 256 { return rep.representation(using: .png, properties: [:])! }
    var d = bytes(UInt32(40)) + bytes(Int32(size)) + bytes(Int32(size * 2))
    d += bytes(UInt16(1)) + bytes(UInt16(32)) + Data(count: 24)
    for p in pixels(rep) { d.append(contentsOf: p) }
    return d + Data(count: (size + 31) / 32 * 4 * size)
  }
  var file = bytes(UInt16(0)) + bytes(UInt16(1)) + bytes(UInt16(sizes.count))
  var offset = 6 + 16 * sizes.count
  for (size, data) in zip(sizes, images) {
    file.append(contentsOf: [UInt8(size % 256), UInt8(size % 256), 0, 0])
    file += bytes(UInt16(1)) + bytes(UInt16(32))
    file += bytes(UInt32(data.count)) + bytes(UInt32(offset))
    offset += data.count
  }
  for data in images { file += data }
  try! file.write(to: URL(fileURLWithPath: out + name + ".ico"))
}

func bmp(_ w: Int, _ h: Int, _ name: String, _ body: () -> Void) {
  let all = pixels(draw(w, h, body))
  let row = (w * 3 + 3) / 4 * 4
  var d = Data("BM".utf8) + bytes(UInt32(54 + row * h)) + bytes(UInt32(0)) + bytes(UInt32(54))
  d += bytes(UInt32(40)) + bytes(Int32(w)) + bytes(Int32(h))
  d += bytes(UInt16(1)) + bytes(UInt16(24)) + Data(count: 24)
  for y in 0..<h {
    for p in all[(y * w)..<((y + 1) * w)] { d.append(contentsOf: p[0..<3]) }
    d += Data(count: row - w * 3)
  }
  try! d.write(to: URL(fileURLWithPath: out + name + ".bmp"))
}

for name in ["firefox", "firefox64", "newtab", "newwindow", "pbmode"] { ico(svg, name) }
for name in ["document", "document_pdf"] { ico(page, name) }

for name in ["VisualElements", "PrivateBrowsing"] {
  for (label, size) in [("150", 300), ("70", 140)] {
    let logo = CGFloat(size) * 0.5, at = (CGFloat(size) - logo) / 2
    let rep = draw(size, size) { svg.draw(in: NSRect(x: at, y: at, width: logo, height: logo)) }
    try! rep.representation(using: .png, properties: [:])!
      .write(to: URL(fileURLWithPath: out + name + "_" + label + ".png"))
  }
}

bmp(164, 314, "wizWatermark") {
  NSColor(deviceRed: 0.07059, green: 0.32941, blue: 0.26275, alpha: 1).setFill()
  NSRect(x: 0, y: 0, width: 164, height: 314).fill()
  svg.draw(in: NSRect(x: 18, y: 93, width: 128, height: 128))
}
for (name, x) in [("wizHeader", 101), ("wizHeaderRTL", 8)] {
  bmp(150, 57, name) {
    NSColor.white.setFill()
    NSRect(x: 0, y: 0, width: 150, height: 57).fill()
    svg.draw(in: NSRect(x: x, y: 8, width: 41, height: 41))
  }
}
