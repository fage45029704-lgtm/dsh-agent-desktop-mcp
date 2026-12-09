// highlight.swift — 「agent 现在看的是这一块」的发光框。
//
// 抄 Desktop-MCP 的 desktop_highlight 思路（它起一个 Electron 子进程画框），
// 但这里不背一整个 Chromium：一个不到 100 行的 AppKit 小窗，点透、抢不到焦点、到点自动消失。
//
// 用法（由 highlight.mjs 调用，一般不用手敲）：
//   highlight <x> <y> <w> <h> [秒=2.5] [颜色=FF9500] [文字]
// 坐标按「屏幕左上角为原点、y 向下」（和 AX / 截图一致），内部换算成 AppKit 的左下原点。
import Cocoa

let argv = CommandLine.arguments
guard argv.count >= 5,
      let x = Double(argv[1]), let y = Double(argv[2]),
      let w = Double(argv[3]), let h = Double(argv[4]) else {
    FileHandle.standardError.write("usage: highlight x y w h [seconds] [hex] [label]\n".data(using: .utf8)!)
    exit(2)
}
let seconds = argv.count > 5 ? (Double(argv[5]) ?? 2.5) : 2.5
let hex = argv.count > 6 ? argv[6] : "FF9500"
let label = argv.count > 7 ? argv[7] : ""

func nsColor(_ hex: String) -> NSColor {
    var s = hex.trimmingCharacters(in: .whitespacesAndNewlines)
    if s.hasPrefix("#") { s.removeFirst() }
    guard s.count == 6, let v = UInt32(s, radix: 16) else { return .systemOrange }
    return NSColor(srgbRed: CGFloat((v >> 16) & 0xFF) / 255.0,
                   green: CGFloat((v >> 8) & 0xFF) / 255.0,
                   blue: CGFloat(v & 0xFF) / 255.0,
                   alpha: 1.0)
}

let tint = nsColor(hex)
let primaryH = NSScreen.screens.first?.frame.height ?? 0
let cocoaY = primaryH - (y + h)   // 左上原点 → 左下原点

let app = NSApplication.shared
app.setActivationPolicy(.accessory)   // 不进 Dock、不抢前台

let frame = NSRect(x: x, y: cocoaY, width: max(w, 8), height: max(h, 8))
let win = NSWindow(contentRect: frame,
                   styleMask: [.borderless],
                   backing: .buffered,
                   defer: false)
win.isOpaque = false
win.backgroundColor = .clear
win.hasShadow = false
win.ignoresMouseEvents = true          // 点透：绝不挡住人的操作
win.level = .screenSaver               // 浮在最上面，包括全屏窗口
win.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]

final class BorderView: NSView {
    var tint: NSColor = .systemOrange
    var label: String = ""

    override func draw(_ dirtyRect: NSRect) {
        guard let ctx = NSGraphicsContext.current?.cgContext else { return }
        let r = bounds.insetBy(dx: 1.5, dy: 1.5)
        let path = CGPath(roundedRect: r, cornerWidth: 7, cornerHeight: 7, transform: nil)

        // 外发光：三层递减透明度的粗描边
        for (i, width) in [11.0, 7.0, 3.5].enumerated() {
            ctx.addPath(path)
            ctx.setLineWidth(CGFloat(width))
            ctx.setStrokeColor(tint.withAlphaComponent([0.10, 0.20, 0.95][i]).cgColor)
            ctx.strokePath()
        }

        if !label.isEmpty {
            let attrs: [NSAttributedString.Key: Any] = [
                .font: NSFont.systemFont(ofSize: 11, weight: .semibold),
                .foregroundColor: NSColor.white,
            ]
            let text = NSAttributedString(string: " " + label + " ", attributes: attrs)
            let size = text.size()
            let box = NSRect(x: 6, y: bounds.height - size.height - 6, width: size.width, height: size.height)
            tint.withAlphaComponent(0.92).setFill()
            NSBezierPath(roundedRect: box.insetBy(dx: -4, dy: -1.5), xRadius: 4, yRadius: 4).fill()
            text.draw(at: box.origin)
        }
    }
}

let view = BorderView(frame: NSRect(origin: .zero, size: frame.size))
view.tint = tint
view.label = label
view.wantsLayer = true
win.contentView = view
win.orderFrontRegardless()

DispatchQueue.main.asyncAfter(deadline: .now() + max(0.2, seconds)) {
    win.orderOut(nil)
    app.terminate(nil)
}

app.run()
