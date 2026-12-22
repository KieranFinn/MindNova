import AppKit

// 画应用图标：从一个问题长出两条路，亮的那条是正在走的；背景是淡淡的蛛网。
// 只有想改图标时才需要运行：swift desktop/icon.swift

let folder = URL(fileURLWithPath: #filePath).deletingLastPathComponent()

func color(_ hex: Int, _ alpha: CGFloat = 1) -> CGColor {
    CGColor(srgbRed: CGFloat(hex >> 16 & 255) / 255, green: CGFloat(hex >> 8 & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: alpha)
}

/// 所有尺寸都按 1024 的画布来画，再整体缩放。坐标原点在左上角。
func draw(in context: CGContext, size: CGFloat) {
    context.translateBy(x: 0, y: size)
    context.scaleBy(x: size / 1024, y: -size / 1024)

    // 苹果的图标规格：1024 的画布里放一个 824 的圆角方块
    let plate = CGPath(roundedRect: CGRect(x: 100, y: 100, width: 824, height: 824), cornerWidth: 186, cornerHeight: 186, transform: nil)
    context.saveGState()
    context.setShadow(offset: CGSize(width: 0, height: -size / 1024 * 10), blur: size / 1024 * 24, color: color(0x000000, 0.28))
    context.addPath(plate)
    context.setFillColor(color(0x0d6b5f))
    context.fillPath()
    context.restoreGState()

    context.saveGState()
    context.addPath(plate)
    context.clip()
    let background = CGGradient(colorsSpace: nil, colors: [color(0x1b9a86), color(0x0d6b5f), color(0x07443c)] as CFArray, locations: [0, 0.5, 1])!
    context.drawLinearGradient(background, start: CGPoint(x: 300, y: 100), end: CGPoint(x: 724, y: 924),
        options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])

    let root = CGPoint(x: 512, y: 338), left = CGPoint(x: 334, y: 690), right = CGPoint(x: 690, y: 690)
    if size >= 64 {  // 太小时画细线只会糊成一片
        context.setStrokeColor(color(0xffffff, 0.09))
        context.setLineWidth(5)
        let spokes = 12
        let point = { (index: Int, radius: CGFloat) -> CGPoint in
            let angle = CGFloat(index) / CGFloat(spokes) * 2 * .pi + .pi / 12
            return CGPoint(x: root.x + cos(angle) * radius, y: root.y + sin(angle) * radius)
        }
        for index in 0..<spokes {
            context.move(to: root)
            context.addLine(to: point(index, 900))
        }
        for ring in 1...6 {
            let radius = CGFloat(ring) * 130
            context.move(to: point(0, radius))
            for index in 0..<spokes {
                let middle = CGPoint(x: (point(index, radius).x + point(index + 1, radius).x) / 2, y: (point(index, radius).y + point(index + 1, radius).y) / 2)
                let sag = CGPoint(x: root.x + (middle.x - root.x) * 0.9, y: root.y + (middle.y - root.y) * 0.9)
                context.addQuadCurve(to: point(index + 1, radius), control: sag)
            }
        }
        context.strokePath()
    }

    func path(to end: CGPoint) {
        context.move(to: root)
        context.addCurve(to: end, control1: CGPoint(x: root.x, y: root.y + 210), control2: CGPoint(x: end.x, y: end.y - 210))
    }
    context.setLineCap(.round)
    context.setLineWidth(46)
    path(to: right)
    context.setStrokeColor(color(0x8fd3c5))
    context.strokePath()
    path(to: left)
    context.setStrokeColor(color(0xffffff))
    context.strokePath()

    func dot(_ center: CGPoint, _ radius: CGFloat, _ fill: Int) {
        context.setFillColor(color(fill))
        context.fillEllipse(in: CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2))
    }
    dot(right, 78, 0x8fd3c5)
    dot(right, 38, 0x0b5a50)
    dot(left, 88, 0xffffff)
    dot(root, 98, 0xffffff)
    context.restoreGState()
}

let iconset = FileManager.default.temporaryDirectory.appendingPathComponent("AppIcon.iconset")
try? FileManager.default.removeItem(at: iconset)
try FileManager.default.createDirectory(at: iconset, withIntermediateDirectories: true)
for points in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let pixels = points * scale
        let context = CGContext(
            data: nil, width: pixels, height: pixels, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        draw(in: context, size: CGFloat(pixels))
        let name = "icon_\(points)x\(points)\(scale == 2 ? "@2x" : "").png"
        try NSBitmapImageRep(cgImage: context.makeImage()!).representation(using: .png, properties: [:])!
            .write(to: iconset.appendingPathComponent(name))
    }
}
let tool = Process()
tool.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
tool.arguments = ["--convert", "icns", "--output", folder.appendingPathComponent("AppIcon.icns").path, iconset.path]
try tool.run()
tool.waitUntilExit()
print(tool.terminationStatus == 0 ? "图标已生成：desktop/AppIcon.icns" : "没有生成图标")
