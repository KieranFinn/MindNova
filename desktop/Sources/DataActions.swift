import AppKit
import UniformTypeIdentifiers

/// 「文件」菜单里的备份和恢复。真正的活由引擎里的 app.backup 做，这里只管选文件和说结果。
@MainActor
final class DataActions: NSObject {
    private let engine: Engine
    private let main: MainWindow

    init(engine: Engine, main: MainWindow) {
        self.engine = engine
        self.main = main
    }

    @objc func backUp(_ sender: Any?) {
        main.chooseWhereToSave("DeepMind Query 备份 \(Self.today()).db") { [weak self] url in
            self?.backUp(to: url) { self?.report($0) }
        }
    }

    @objc func restore(_ sender: Any?) {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [UTType(filenameExtension: "db") ?? .data]
        panel.message = "选一个以前的备份。现在的对话会先另存一份，再换成备份里的内容。"
        panel.prompt = "恢复"
        panel.beginSheetModal(for: main.window) { [weak self] answer in
            if answer == .OK, let url = panel.url { self?.restore(from: url) { self?.report($0) } }
        }
    }

    typealias Outcome = Result<String, Engine.Failure>

    /// 先备份到临时文件再搬过去：写到你选的位置由应用本身来做，系统不会另外弹出授权。
    func backUp(to target: URL, then finish: @escaping (Outcome) -> Void) {
        let draft = Self.temporary()
        engine.run(["app.backup", "--to", draft.path]) { result in
            defer { try? FileManager.default.removeItem(at: draft) }
            finish(result.flatMap { _ in
                do {
                    try Data(contentsOf: draft).write(to: target)
                    return .success("已备份到「\(target.lastPathComponent)」。")
                } catch { return .failure(.init(errorDescription: error.localizedDescription)) }
            })
        }
    }

    func restore(from source: URL, then finish: @escaping (Outcome) -> Void) {
        let copy = Self.temporary()
        do {
            try FileManager.default.copyItem(at: source, to: copy)
        } catch { return finish(.failure(.init(errorDescription: error.localizedDescription))) }
        // 换数据的时候引擎不能开着
        engine.stop { [engine, main] in
            engine.run(["app.backup", "--restore", copy.path]) { result in
                try? FileManager.default.removeItem(at: copy)
                engine.start()
                main.load()
                finish(result.map { $0.isEmpty ? "已恢复。" : "已恢复。原来的对话另存在：\n\($0)" })
            }
        }
    }

    private func report(_ outcome: Outcome) {
        switch outcome {
        case .success(let text):
            let alert = NSAlert()
            alert.messageText = "完成"
            alert.informativeText = text
            alert.beginSheetModal(for: main.window)
        case .failure(let failure):
            main.complain("没有成功，现在的对话没有变", failure.localizedDescription)
        }
    }

    private static func temporary() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("dmq-\(UUID().uuidString).db")
    }

    private static func today() -> String {
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.dateFormat = "yyyy-MM-dd"
        return format.string(from: Date())
    }
}
