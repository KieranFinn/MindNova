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
        super.init()
        main.bridge.saveBackup = { [weak self] reply in
            guard let self else { return reply(503) }
            self.chooseBackup { result in
                switch result {
                case .success: reply(200)
                case .failure: reply(422)
                case nil: reply(204)
                }
            }
        }
    }

    @objc func backUp(_ sender: Any?) {
        chooseBackup { [weak self] outcome in
            if let outcome { self?.report(outcome) }
        }
    }

    private func chooseBackup(_ finish: @escaping (Outcome?) -> Void) {
        main.chooseWhereToSave("MindNova 备份 \(Self.today()).db") { [weak self] url in
            guard let url else { return finish(nil) }
            self?.backUp(to: url) { finish($0) }
        }
    }

    @objc func restore(_ sender: Any?) {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [UTType(filenameExtension: "db") ?? .data]
        panel.message = "将先另存现有对话和私有研究资料，再用备份替换。备份之后新增的内容可从恢复前副本找回。所有研究连接都需要重新配对。"
        panel.prompt = "恢复"
        panel.beginSheetModal(for: main.window) { [weak self] answer in
            if answer == .OK, let url = panel.url { self?.restore(from: url) { self?.report($0) } }
        }
    }

    typealias Outcome = Result<String, Engine.Failure>

    /// 先备份到临时文件再搬过去：写到你选的位置由应用本身来做，系统不会另外弹出授权。
    func backUp(to target: URL, then finish: @escaping (Outcome) -> Void) {
        guard !Self.currentDatabase(target) else {
            return finish(.failure(.init(errorDescription: "请选一个单独的备份位置，不能覆盖正在使用的数据库。")))
        }
        let draft = Self.temporary()
        engine.run(["app.backup", "--to", draft.path]) { result in
            defer { try? FileManager.default.removeItem(at: draft) }
            finish(result.flatMap { _ in
                do {
                    try Self.saveSnapshot(draft, to: target)
                    return .success("已备份到「\(target.lastPathComponent)」。文件包含私有研究资料，未保存研究连接权限。")
                } catch { return .failure(.init(errorDescription: error.localizedDescription)) }
            })
        }
    }

    func restore(from source: URL, then finish: @escaping (Outcome) -> Void) {
        guard !Self.currentDatabase(source) else {
            return finish(.failure(.init(errorDescription: "这是正在使用的数据库。请选择之前保存的备份。")))
        }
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
                finish(result.map { path in
                    let saved = path.isEmpty ? "" : "\n恢复前的副本保存在\n\(path)"
                    return "已恢复。要让外部工具继续访问，请在「研究脉络」重新配对。" + saved
                })
            }
        }
    }

    private static func currentDatabase(_ file: URL) -> Bool {
        let current = Edition.data.appendingPathComponent(Edition.preview ? "preview.db" : "deep_mind.db")
        let path = file.resolvingSymlinksInPath().path
        let db = current.resolvingSymlinksInPath().path
        return ["", "-wal", "-shm", "-journal"].contains { path == db + $0 }
    }

    /// 在目标所在卷先备妥私有副本，再一次换入。写入失败时不截断用户选中的旧备份。
    private static func saveSnapshot(_ draft: URL, to target: URL) throws {
        let manager = FileManager.default
        let staging = try manager.url(for: .itemReplacementDirectory, in: .userDomainMask,
                                      appropriateFor: target, create: true)
        defer { try? manager.removeItem(at: staging) }
        let clean = staging.appendingPathComponent("snapshot.db")
        try manager.copyItem(at: draft, to: clean)
        try manager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: clean.path)
        if manager.fileExists(atPath: target.path) {
            _ = try manager.replaceItemAt(target, withItemAt: clean, options: [.usingNewMetadataOnly])
        } else {
            try manager.moveItem(at: clean, to: target)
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
