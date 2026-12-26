// Draws the menu bar icon: CalCounter's two interlocking Cs as a macOS template image.
// Usage: swift scripts/make-tray-icon.swift <output folder>
import AppKit

let folder = URL(fileURLWithPath: CommandLine.arguments[1])
try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
for scale in [1, 2] {
    let (w, h) = (22, 18)
    let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: w * scale, pixelsHigh: h * scale, bitsPerSample: 8,
        samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
        bytesPerRow: 0, bitsPerPixel: 0)!
    rep.size = NSSize(width: w, height: h)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    let context = NSGraphicsContext.current!.cgContext
    func arc(_ center: CGPoint, _ radius: CGFloat, _ width: CGFloat, _ from: CGFloat, _ to: CGFloat, erase: Bool) {
        context.setBlendMode(erase ? .clear : .normal)
        context.setStrokeColor(CGColor(gray: 0, alpha: 1))
        context.setLineWidth(width)
        context.setLineCap(erase ? .butt : .round)
        context.addArc(center: center, radius: radius, startAngle: from * .pi / 180, endAngle: to * .pi / 180, clockwise: false)
        context.strokePath()
    }
    let back = CGPoint(x: 8.2, y: 9.6), front = CGPoint(x: 13.4, y: 8.4)
    arc(back, 6, 2.2, 55, 285, erase: false)
    arc(front, 6, 4.6, 45, 315, erase: true)
    arc(front, 6, 2.2, 45, 315, erase: false)
    NSGraphicsContext.restoreGraphicsState()
    let name = scale == 1 ? "iconTemplate.png" : "iconTemplate@2x.png"
    try rep.representation(using: .png, properties: [:])!.write(to: folder.appendingPathComponent(name))
}
