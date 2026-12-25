import Foundation

/// 把下载好的新版换上来。下载和核对由引擎做；这里再确认一次它是完好的本应用，等引擎停了才换。
/// 换的那一下是系统的“互换”，要么全成要么没动，不会出现旧的没了、新的没到位。
@MainActor
final class Updater {
    typealias Failure = Engine.Failure
    private let app: URL
    private let package: URL
    private let opener: String
    /// 解开并检查过、等着换上去的新版。
    private var incoming: URL?
    private var preparing = false
    /// 和应用放在同一个文件夹，互换才能在一瞬间完成。
    private var workshop: URL { app.deletingLastPathComponent().appendingPathComponent(".deepmind-query-update") }

    /// 和引擎设置里的 update_dir 一致，测试时用环境变量指到别处。
    nonisolated static var downloaded: URL {
        let folder = ProcessInfo.processInfo.environment["UPDATE_DIR"].map { URL(fileURLWithPath: $0) }
            ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".deepmind-query/updates")
        return folder.appendingPathComponent("update.zip")
    }

    init(app: URL, package: URL = Updater.downloaded, opener: String = "/usr/bin/open") {
        self.app = app
        self.package = package
        self.opener = opener
    }

    /// 解开新版并检查。这时旧版还原样开着，出了错什么都没变。
    func prepare(then finish: @escaping (Result<Void, Failure>) -> Void) {
        guard !preparing else { return }
        preparing = true
        let app = app, package = package, workshop = workshop
        DispatchQueue.global(qos: .userInitiated).async {
            let result = Result { try Self.unpack(package, into: workshop, replacing: app) }
                .mapError { Failure(errorDescription: $0.localizedDescription) }
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    self.preparing = false
                    self.incoming = try? result.get()
                    finish(result.map { _ in })
                }
            }
        }
    }

    /// 你选了“继续等”：这次不换，新版还在，随时可以再点。
    func forget() {
        guard incoming != nil else { return }
        incoming = nil
        try? FileManager.default.removeItem(at: workshop)
    }

    /// 引擎停下之后换上，并安排好等应用退出就打开新版。没有等着换的就什么都不做。
    func finish(waitingFor process: pid_t = getpid()) throws {
        guard let incoming else { return }
        self.incoming = nil
        guard renamex_np(incoming.path, app.path, UInt32(RENAME_SWAP)) == 0 else {
            let reason = String(cString: strerror(errno))
            try? FileManager.default.removeItem(at: workshop)
            throw Failure(errorDescription: "系统不让换掉应用（\(reason)）。可以到「系统设置 → 隐私与安全性 → App 管理」里允许 DeepMind Query，再更新一次。")
        }
        // 自己没法等自己退出，交给一个小脚本：等退出、清掉旧版、打开新版
        let helper = Process()
        helper.executableURL = URL(fileURLWithPath: "/bin/sh")
        helper.arguments = [
            "-c", "while kill -0 \"$1\" 2>/dev/null; do sleep 0.1; done; rm -rf \"$2\"; exec \"$3\" \"$4\"",
            "update", "\(process)", workshop.path, opener, app.path,
        ]
        helper.standardInput = FileHandle.nullDevice
        helper.standardOutput = FileHandle.nullDevice
        helper.standardError = FileHandle.nullDevice
        do { try helper.run() } catch {
            throw Failure(errorDescription: "已经换成新版，但没能自动打开，请自己再打开一次。")
        }
    }

    private nonisolated static func unpack(_ package: URL, into workshop: URL, replacing app: URL) throws -> URL {
        let files = FileManager.default
        // 直接在「下载」里打开的应用，系统会放到一个只读的临时位置运行，那里换不了
        guard files.isWritableFile(atPath: app.deletingLastPathComponent().path), !app.path.contains("/AppTranslocation/") else {
            throw Failure(errorDescription: "应用现在的位置不能更新。请退出后把它拖进「应用程序」文件夹，再从那里打开。")
        }
        try? files.removeItem(at: workshop)
        try files.createDirectory(at: workshop, withIntermediateDirectories: true)
        do {
            try run("/usr/bin/ditto", "-x", "-k", package.path, workshop.path)
            let incoming = workshop.appendingPathComponent("DeepMind Query.app")
            guard let identifier = Self.identifier(of: incoming), identifier == Self.identifier(of: app) else {
                throw Failure(errorDescription: "下载的文件不是 DeepMind Query，没有换。")
            }
            try run("/usr/bin/codesign", "--verify", "--deep", "--strict", incoming.path)
            return incoming
        } catch {
            try? files.removeItem(at: workshop)
            throw error
        }
    }

    /// 直接读文件。Bundle 会记住第一次读到的内容，换过之后就不准了。
    private nonisolated static func identifier(of app: URL) -> String? {
        let info = app.appendingPathComponent("Contents/Info.plist")
        guard let data = try? Data(contentsOf: info) else { return nil }
        let content = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any]
        return content?["CFBundleIdentifier"] as? String
    }

    private nonisolated static func run(_ program: String, _ arguments: String...) throws {
        let task = Process()
        task.executableURL = URL(fileURLWithPath: program)
        task.arguments = arguments
        task.standardInput = FileHandle.nullDevice
        task.standardOutput = FileHandle.nullDevice
        task.standardError = FileHandle.nullDevice
        try task.run()
        task.waitUntilExit()
        guard task.terminationStatus == 0 else { throw Failure(errorDescription: "下载的新版不完整，没有换。") }
    }
}
