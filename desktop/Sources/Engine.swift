import Foundation

/// 引擎：负责对话、存储和调用模型的那部分。随应用启动、随应用退出，中途意外停了会自动再启动。
@MainActor
final class Engine {
    enum State: Equatable { case stopped, starting, ready, failed }
    struct Failure: LocalizedError { let errorDescription: String? }

    private(set) var state = State.stopped
    private(set) var socket = ""
    let log: URL
    let realModelOnly: Bool
    private let program: URL
    private var process: Process?
    /// 连着引擎的标准输入。这一头断开，引擎就会退出，所以应用崩溃时也不会留下后台程序。
    private var lifeline: Pipe?
    private var waiting: [(Bool) -> Void] = []
    private var readyAt = Date.distantFuture
    private var whenStopped: (() -> Void)?

    init(program: URL, log: URL, realModelOnly: Bool = !Edition.preview) {
        self.program = program
        self.log = log
        self.realModelOnly = realModelOnly
    }

    /// 引擎能接请求时回调 true；启动不起来回调 false。
    func whenReady(_ work: @escaping (Bool) -> Void) {
        switch state {
        case .ready: work(true)
        case .starting: waiting.append(work)
        case .stopped, .failed: work(false)
        }
    }

    func start() {
        guard process == nil else { return }
        state = .starting
        socket = NSTemporaryDirectory() + "dmq-\(UUID().uuidString.prefix(8)).sock"
        let process = Process(), lifeline = Pipe(), output = Pipe()
        process.executableURL = program
        process.arguments = ["app.desktop", socket]
        var environment = Edition.environment(ProcessInfo.processInfo.environment, serving: true)
        environment["MINDNOVA_REAL_MODEL_ONLY"] = realModelOnly ? "1" : "0"
        process.environment = environment
        process.standardInput = lifeline
        process.standardOutput = output
        process.standardError = openLog()
        output.fileHandleForReading.readabilityHandler = { handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil }
            guard String(decoding: data, as: UTF8.self).contains("ready") else { return }
            DispatchQueue.main.async { MainActor.assumeIsolated { self.becameReady(process) } }
        }
        process.terminationHandler = { process in
            DispatchQueue.main.async { MainActor.assumeIsolated { self.exited(process) } }
        }
        self.process = process
        self.lifeline = lifeline
        do {
            try process.run()
        } catch {
            self.process = nil
            settle(.failed)
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 30) {
            MainActor.assumeIsolated {
                if self.process === process, self.state == .starting { process.terminate() }
            }
        }
    }

    /// 让引擎存好手里的东西再退出；超过 4 秒还没退出就强制结束。
    func stop(then finish: @escaping () -> Void) {
        guard let process else {
            state = .stopped
            return finish()
        }
        settle(.stopped)
        whenStopped = finish
        try? lifeline?.fileHandleForWriting.close()
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) {
            if process.isRunning { kill(process.processIdentifier, SIGKILL) }
        }
    }

    /// 用同一个引擎跑一次性的小任务，例如备份。成功返回它打印的内容。
    func run(_ arguments: [String], then finish: @escaping (Result<String, Failure>) -> Void) {
        let task = Process(), output = Pipe(), errors = Pipe()
        task.executableURL = program
        task.arguments = arguments
        task.environment = Edition.environment(ProcessInfo.processInfo.environment, serving: false)
        task.standardInput = FileHandle.nullDevice
        task.standardOutput = output
        task.standardError = errors
        task.terminationHandler = { task in
            let text = { (pipe: Pipe) in
                String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
                    .trimmingCharacters(in: .whitespacesAndNewlines)
            }
            let printed = text(output), complaint = text(errors)
            let result: Result<String, Failure> = task.terminationStatus == 0
                ? .success(printed)
                : .failure(Failure(errorDescription: complaint.components(separatedBy: "\n").last ?? "没有成功"))
            DispatchQueue.main.async { MainActor.assumeIsolated { finish(result) } }
        }
        do { try task.run() } catch { finish(.failure(Failure(errorDescription: error.localizedDescription))) }
    }

    private func becameReady(_ started: Process) {
        guard started === process, state == .starting else { return }
        readyAt = Date()
        settle(.ready)
    }

    private func exited(_ old: Process) {
        guard old === process else { return }
        try? FileManager.default.removeItem(atPath: socket)
        process = nil
        lifeline = nil
        if let finish = whenStopped {
            whenStopped = nil
            return finish()
        }
        // 用了一阵才停的，重新启动就好；刚启动就停说明哪里坏了，反复重启没有用
        if state == .ready, Date().timeIntervalSince(readyAt) > 5 { start() } else { settle(.failed) }
    }

    private func settle(_ next: State) {
        state = next
        let callers = waiting
        waiting = []
        callers.forEach { $0(next == .ready) }
    }

    /// 每次启动换一份新日志。里面只有错误，不含对话内容。
    private func openLog() -> FileHandle {
        try? FileManager.default.createDirectory(at: log.deletingLastPathComponent(), withIntermediateDirectories: true)
        FileManager.default.createFile(atPath: log.path, contents: nil)
        return (try? FileHandle(forWritingTo: log)) ?? .nullDevice
    }
}
