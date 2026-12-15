// Builds a macOS .iconset from the square CalCounter master icon:
// the artwork is inset on the standard macOS grid with rounded corners and a soft shadow.
// Usage: swift make-icon.swift <source-1024.png> <output.iconset>
import AppKit

let args = CommandLine.arguments
guard args.count == 3, let source = NSImage(contentsOfFile: args[1]) else {
  FileHandle.standardError.write("usage: make-icon.swift <source.png> <out.iconset>\n".data(using: .utf8)!)
  exit(1)
}
let outDir = URL(fileURLWithPath: args[2])
try? FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)

func render(_ size: Int) -> Data {
  let s = CGFloat(size)
  let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8,
    samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
    bytesPerRow: 0, bitsPerPixel: 0)!
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  NSGraphicsContext.current?.imageInterpolation = .high
  // macOS icon grid: 824/1024 body, 185/1024 corner radius, nudged up for the shadow.
  let body = s * 824 / 1024
  let rect = NSRect(x: (s - body) / 2, y: (s - body) / 2 + s * 10 / 1024, width: body, height: body)
  let path = NSBezierPath(roundedRect: rect, xRadius: s * 185 / 1024, yRadius: s * 185 / 1024)
  let shadow = NSShadow()
  shadow.shadowColor = NSColor.black.withAlphaComponent(0.28)
  shadow.shadowBlurRadius = s * 14 / 1024
  shadow.shadowOffset = NSSize(width: 0, height: -s * 8 / 1024)
  NSGraphicsContext.saveGraphicsState()
  shadow.set()
  NSColor.black.setFill()
  path.fill()
  NSGraphicsContext.restoreGraphicsState()
  NSGraphicsContext.saveGraphicsState()
  path.addClip()
  source.draw(in: rect, from: .zero, operation: .copy, fraction: 1)
  NSGraphicsContext.restoreGraphicsState()
  NSGraphicsContext.restoreGraphicsState()
  return rep.representation(using: .png, properties: [:])!
}

for base in [16, 32, 128, 256, 512] {
  for scale in [1, 2] {
    let name = scale == 1 ? "icon_\(base)x\(base).png" : "icon_\(base)x\(base)@2x.png"
    try render(base * scale).write(to: outDir.appendingPathComponent(name))
  }
}
try render(1024).write(to: outDir.deletingLastPathComponent().appendingPathComponent("icon-preview.png"))
print("Wrote \(outDir.path)")
