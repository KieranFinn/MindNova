import WebKit

/// 界面发出的每个请求都到这里：界面自己的文件直接从应用包里读，/api 开头的交给引擎。
@MainActor
final class WebBridge: NSObject, WKURLSchemeHandler {
    /// 主机名写 localhost，系统才把页面当成安全环境，复制和随机编号这些功能才能用。
    static let scheme = "dmq"
    static let home = URL(string: "dmq://localhost/")!

    let previews = PreviewPages()
    let client = UUID().uuidString

    private final class Transfer {
        let task: WKURLSchemeTask
        /// 生成期间保持应用活跃，并在退出时确认。输入框建议可以随时中止。
        let isGeneration: Bool
        var request: EngineRequest?
        var answered = false

        init(_ task: WKURLSchemeTask) {
            self.task = task
            isGeneration = Self.isGenerationRequest(task.request)
        }

        private static func isGenerationRequest(_ request: URLRequest) -> Bool {
            guard request.httpMethod == "POST", let path = request.url?.path else { return false }
            if request.value(forHTTPHeaderField: "Accept") == "text/event-stream" {
                return !path.hasSuffix("/intent") && !path.hasSuffix("/intent/idea")
            }
            // 图解和练习用普通请求。只匹配生成路径，忽略本地编辑和浏览记录。
            let prefix = "/api/v1/nodes/"
            guard path.hasPrefix(prefix) else { return false }
            let parts = path.dropFirst(prefix.count).split(separator: "/")
            if parts.count == 2 { return parts[1] == "practices" }
            return parts.count == 3 && parts[1] == "illustrations" && parts[2] == "studio"
        }
    }

    private static let types = [
        "html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8", "css": "text/css; charset=utf-8",
        "woff2": "font/woff2", "woff": "font/woff", "ttf": "font/ttf", "svg": "image/svg+xml", "png": "image/png",
    ]
    /// 界面只许用应用包里的东西。就算模型的回答里混进了外部图片或脚本，也加载不出去。
    private static let policy = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
        + "font-src 'self' data:; object-src 'none'; base-uri 'none'; frame-src mindnova-preview:; worker-src blob:"

    private let files: URL
    private let engine: Engine
    private var transfers: [ObjectIdentifier: Transfer] = [:]
    var saveBackup: ((@escaping (Int) -> Void) -> Void)?
    private var backupTask: WKURLSchemeTask?
    private var activity: NSObjectProtocol?

    init(files: URL, engine: Engine) {
        self.files = files.standardizedFileURL
        self.engine = engine
    }

    var isGenerating: Bool { transfers.values.contains { $0.isGeneration } }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let request = task.request
        guard let url = request.url, url.scheme == Self.scheme, url.host == Self.home.host,
              url.port == nil, url.user == nil, url.password == nil else {
            return task.didFailWithError(URLError(.unsupportedURL))
        }
        let path = url.path
        if path.hasPrefix("/api/") || path == PreviewPages.registration || path == LocalFonts.path || path == "/_inline/backup" {
            // 令牌只注入本窗口主文档，不进入引擎或模型请求。
            guard request.value(forHTTPHeaderField: "X-MindNova-Client") == client else {
                return reply(to: task, status: 403, type: "text/plain", body: Data())
            }
            if path == "/_inline/backup" {
                guard request.httpMethod == "POST", backupTask == nil, let saveBackup else {
                    return reply(to: task, status: 409, type: "text/plain", body: Data())
                }
                backupTask = task
                return saveBackup { [weak self] status in
                    guard let self, self.backupTask === task else { return }
                    self.backupTask = nil
                    self.reply(to: task, status: status, type: "text/plain", body: status == 200 ? Data("saved".utf8) : Data())
                }
            }
            if path == LocalFonts.path {
                guard request.httpMethod == "GET" else {
                    return reply(to: task, status: 405, type: "text/plain", body: Data())
                }
                return reply(to: task, status: 200, type: "application/json", body: LocalFonts.catalog())
            }
            if path == PreviewPages.registration {
                let address = previews.register(request)
                return reply(to: task, status: address == nil ? 422 : 200, type: "text/plain", body: address ?? Data())
            }
            forward(task)
        } else {
            serve(path == "/" ? "/index.html" : path, to: task)
        }
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        if backupTask === task { backupTask = nil }
        remove(ObjectIdentifier(task))?.request?.cancel()
    }

    private func serve(_ path: String, to task: WKURLSchemeTask) {
        let file = files.appendingPathComponent(path).standardizedFileURL
        guard file.path.hasPrefix(files.path + "/"), let type = Self.types[file.pathExtension],
              let data = try? Data(contentsOf: file)
        else { return reply(to: task, status: 404, type: "text/plain", body: Data()) }
        reply(to: task, status: 200, type: type, body: data)
    }

    private func forward(_ task: WKURLSchemeTask) {
        let id = ObjectIdentifier(task), transfer = Transfer(task)
        transfers[id] = transfer
        updateActivity()
        // 引擎还在启动的话，请求在这里等它，界面不用管
        engine.whenReady { [weak self] ready in
            guard let self, self.transfers[id] === transfer else { return }
            guard ready else { return self.refuse(id) }
            transfer.request = EngineRequest(socket: self.engine.socket, request: task.request) { [weak self] result in
                self?.received(result, for: id)
            }
        }
    }

    private func received(_ result: Result<HTTPResponseParser.Event, Error>, for id: ObjectIdentifier) {
        guard let transfer = transfers[id], let url = transfer.task.request.url else { return }
        switch result {
        case .success(.head(let status, var headers)):
            transfer.answered = true
            headers["transfer-encoding"] = nil
            transfer.task.didReceive(
                HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!)
        case .success(.body(let data)):
            transfer.task.didReceive(data)
        case .success(.end):
            remove(id)
            transfer.task.didFinish()
        case .failure(let error):
            guard transfer.answered else { return refuse(id) }
            remove(id)
            transfer.task.didFailWithError(error)
        }
    }

    private func refuse(_ id: ObjectIdentifier) {
        guard let transfer = remove(id) else { return }
        // 与引擎主动返回的错误区分开。未收到回复的写入可能已完成，界面可以按原编号核对。
        let text = #"{"detail":{"code":"engine_unreachable","message":"程序内部没有响应。按 ⌘R 重新载入，还不行就重新打开应用"}}"#
        reply(to: transfer.task, status: 503, type: "application/json", body: Data(text.utf8))
    }

    private func reply(to task: WKURLSchemeTask, status: Int, type: String, body: Data) {
        let headers = ["Content-Type": type, "Content-Security-Policy": Self.policy, "Cache-Control": "no-store"]
        let url = task.request.url ?? Self.home
        task.didReceive(HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!)
        task.didReceive(body)
        task.didFinish()
    }

    @discardableResult
    private func remove(_ id: ObjectIdentifier) -> Transfer? {
        defer { updateActivity() }
        return transfers.removeValue(forKey: id)
    }

    /// 生成期间告诉系统别让应用打盹，切到别的窗口也照常往下写。
    private func updateActivity() {
        if isGenerating, activity == nil {
            activity = ProcessInfo.processInfo.beginActivity(
                options: .userInitiatedAllowingIdleSystemSleep, reason: "MindNova 正在生成内容")
        } else if !isGenerating, let current = activity {
            ProcessInfo.processInfo.endActivity(current)
            activity = nil
        }
    }
}
