import AppKit
import WebKit
import UniformTypeIdentifiers

/// 自检专用。只接收这个 WKWebView 的画面，不使用屏幕录制权限，不会拍到其他窗口。
@MainActor
final class Recorder {
    private let folder: URL
    private let start = ProcessInfo.processInfo.systemUptime
    private var task: Task<Void, Never>?
    private var count = 0
    private var failures = 0
    private var steps: [[String: Any]] = []

    init?() {
        guard let base = ProcessInfo.processInfo.environment["MINDNOVA_RECORD_DIR"], !base.isEmpty else { return nil }
        folder = URL(fileURLWithPath: base).appendingPathComponent("native")
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
        } catch {
            expect(false, "无法创建独立的应用录像目录")
            return nil
        }
    }

    private var elapsed: Double { ProcessInfo.processInfo.systemUptime - start }

    func mark(_ name: String, _ phase: String) {
        steps.append(["name": name, "time": elapsed, "phase": phase])
        persist()
    }

    private func persist() {
        let report: [String: Any] = ["duration": elapsed, "steps": steps, "frames": count, "missed": failures]
        if let data = try? JSONSerialization.data(withJSONObject: report) {
            try? data.write(to: folder.appendingPathComponent("chapters.json"), options: .atomic)
        }
    }

    func begin(_ web: WKWebView) {
        task = Task { [weak self, weak web] in
            while !Task.isCancelled, let self, let web {
                let before = self.elapsed
                await self.capture(web)
                let pause = max(0.01, 0.10 - (self.elapsed - before))
                try? await Task.sleep(for: .seconds(pause))
            }
        }
    }

    private func capture(_ web: WKWebView) async {
        guard web.bounds.width > 1 else { return }
        let config = WKSnapshotConfiguration()
        config.afterScreenUpdates = false
        // 限制像素宽度，避免 Retina 屏幕上重复编码大图占用主线程。
        config.snapshotWidth = NSNumber(value: min(1440, web.bounds.width) / (web.window?.backingScaleFactor ?? 1))
        let at = elapsed
        guard let image = try? await web.takeSnapshot(configuration: config),
              let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
            failures += 1
            return
        }
        let target = folder.appendingPathComponent(String(format: "%012d.jpg", Int(at * 1000)))
        let ok = await Task.detached(priority: .utility) {
            guard let encoder = CGImageDestinationCreateWithURL(target as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { return false }
            let settings = [kCGImageDestinationLossyCompressionQuality: 0.90] as CFDictionary
            CGImageDestinationAddImage(encoder, cg, settings)
            return CGImageDestinationFinalize(encoder)
        }.value
        if ok { count += 1 } else { failures += 1 }
    }

    func finish(_ web: WKWebView) async {
        task?.cancel()
        await task?.value
        await capture(web)
        persist()
        print("应用画面已保存 \(count) 帧，未取得 \(failures) 帧")
        expect(count > 0, "没有取得应用画面")
    }
}
