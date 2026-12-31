import AppKit
import OSLog
import UniformTypeIdentifiers
@preconcurrency import WebKit

/// 工作区主窗口。界面一直铺到窗口顶端，标题栏的颜色跟着主题走。
@MainActor
final class MainWindow: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    let window: NSWindow
    let web: WKWebView
    let bridge: WebBridge
    let drag: WindowDrag
    private let files: URL
    private(set) var companion: CompanionPanel?
    private var companionClosing = false
    private let strip: DragStrip
    private let engine: Engine
    private let startup = Logger(subsystem: "local.deepmind-query", category: "Startup")
    private var awaitingHome = false
    private var loadID = 0
    private var readyID = -1
    private lazy var retryHome = NSButton(title: "工作区未载入，点此重新加载", target: self, action: #selector(reload(_:)))
    /// 界面说新版下载好了，请换上。
    var installUpdate: () -> Void = {}
    /// 下面两件事会打断人，自动测试时换成别的做法。
    var openLink: (URL) -> Void = { NSWorkspace.shared.open($0) }
    lazy var chooseWhereToSave: (String, @escaping (URL?) -> Void) -> Void = { [window] name, save in
        let panel = NSSavePanel()
        if name.lowercased().hasSuffix(".html") { panel.allowedContentTypes = [.html] }
        if name.lowercased().hasSuffix(".db") {
            panel.message = "备份包含对话和私有研究资料，未加密。请保存在私人位置。恢复后外部工具需重新配对。"
        }
        panel.nameFieldStringValue = name
        panel.beginSheetModal(for: window) { save($0 == .OK ? panel.url : nil) }
    }
    private static let backgroundKey = "windowBackground", darkKey = "windowIsDark", zoomKey = "pageZoom"
    private static let systemKey = "windowFollowsSystem"

    init(engine: Engine, files: URL, store: WKWebsiteDataStore? = nil) {
        self.engine = engine
        self.files = files
        bridge = WebBridge(files: files, engine: engine)
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = store ?? .default()
        configuration.setURLSchemeHandler(bridge, forURLScheme: WebBridge.scheme)
        configuration.setURLSchemeHandler(bridge.previews, forURLScheme: PreviewPages.scheme)
        // 应用主页面与原生桥接分属两个脚本世界，仅在主文档上交换字符串。
        configuration.userContentController.addUserScript(WKUserScript(
            source: """
                Object.defineProperty(window, '__mindnovaClient', {value: '\(bridge.client)'});
                document.documentElement.dataset.shell = 'window';
                document.documentElement.dataset.realModelOnly = '\(engine.realModelOnly)';
                """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        configuration.userContentController.addUserScript(WKUserScript(
            source: """
                document.addEventListener('mindnova:host', function(event) {
                    if (event.target !== document || typeof event.detail !== 'string') return;
                    window.webkit.messageHandlers.shell.postMessage(JSON.parse(event.detail));
                });
                """, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .defaultClient))
        if Edition.preview {
            configuration.userContentController.addUserScript(WKUserScript(
                source: "document.documentElement.dataset.preview = 'true'", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        web = WKWebView(frame: .zero, configuration: configuration)
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered, defer: false)
        drag = WindowDrag(window)
        strip = DragStrip(drag)
        super.init()

        configuration.userContentController.add(self, contentWorld: .defaultClient, name: "shell")
        web.uiDelegate = self
        web.navigationDelegate = self
        web.allowsLinkPreview = false
        web.setValue(false, forKey: "drawsBackground")  // 深色主题打开时不先闪一下白
        web.pageZoom = UserDefaults.standard.object(forKey: Self.zoomKey) as? Double ?? 1

        window.title = Edition.name
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.tabbingMode = .disallowed
        window.isReleasedWhenClosed = false
        window.minSize = NSSize(width: 480, height: 480)
        layOut()
        window.delegate = self
        let saved = UserDefaults.standard
        paint(background: saved.string(forKey: Self.backgroundKey) ?? "#f7faf8", dark: saved.bool(forKey: Self.darkKey),
              system: saved.object(forKey: Self.systemKey) as? Bool ?? true)
        window.center()
        window.setFrameAutosaveName("main")
    }

    private func layOut() {
        let content = NSView(frame: NSRect(origin: .zero, size: window.contentLayoutRect.size))
        window.contentView = content
        let bounds = content.bounds, height = window.frame.height - window.contentLayoutRect.height
        web.frame = bounds
        web.autoresizingMask = [.width, .height]
        strip.frame = NSRect(x: 0, y: bounds.height - height, width: bounds.width, height: height)
        strip.autoresizingMask = [.width, .minYMargin]
        content.addSubview(web)
        content.addSubview(strip)
        retryHome.isHidden = true
        retryHome.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(retryHome)
        NSLayoutConstraint.activate([
            retryHome.centerXAnchor.constraint(equalTo: content.centerXAnchor),
            retryHome.centerYAnchor.constraint(equalTo: content.centerYAnchor),
        ])
    }

    func load() {
        retractCompanion()
        loadID += 1
        awaitingHome = true
        retryHome.isHidden = true
        web.load(URLRequest(url: WebBridge.home))
        // 导航被拒绝时 WebKit 不一定回调 didFail。用实际挂载的界面判断是否需要恢复入口。
        let id = loadID
        for delay in [0.6, 2.0, 8.0, 20.0] {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                guard let self, self.loadID == id, self.readyID != id else { return }
                self.checkWorkspace(id: id, offerReload: delay >= 8)
            }
        }
    }

    private func checkWorkspace(id: Int, offerReload: Bool) {
        let state = """
            (() => {
                const pane = document.querySelector('#root > .app-shell');
                if (pane && pane.clientWidth > 0 && pane.clientHeight > 0 && pane.querySelector('button')) return 'ready';
                return document.querySelector('#root .crash') ? 'error' : 'empty';
            })()
            """
        web.evaluateJavaScript(state) { [weak self] value, _ in
            guard let self, self.loadID == id, self.readyID != id else { return }
            if value as? String == "ready" {
                self.readyID = id
                self.awaitingHome = false
                self.retryHome.isHidden = true
                self.startup.notice("MindNova workspace rendered")
            } else if offerReload {
                self.awaitingHome = false
                self.retryHome.isHidden = (value as? String == "error")
                self.startup.error("MindNova workspace has not rendered")
            }
        }
    }

    /// 引擎坏了就顺便重新启动它。
    @objc func reload(_ sender: Any?) {
        if engine.state == .failed { engine.start() }
        load()
    }

    /// 菜单里的动作交给界面去做，例如打开设置、新建区域。
    func tell(_ command: String) {
        web.evaluateJavaScript("window.dispatchEvent(new CustomEvent('shell', { detail: '\(command)' }))")
    }

    func zoom(by step: Double?) {
        web.pageZoom = step.map { min(2, max(0.7, web.pageZoom + $0)) } ?? 1
        UserDefaults.standard.set(web.pageZoom, forKey: Self.zoomKey)
    }

    // MARK: 界面发来的消息

    private func retractCompanion() {
        companion?.didRetract = nil
        companion?.close()
        companion = nil
    }

    private func updateCompanion(_ raw: Any?) {
        if raw is NSNull { retractCompanion(); return }
        guard !companionClosing, let state = CompanionState(raw) else { return }
        if let companion { companion.show(state); return }
        let panel = CompanionPanel(files: files, owner: window)
        panel.didRetract = { [weak self] in
            guard let self else { return }
            self.companion = nil
            // 主页面收到收回事件前，丢弃在途的旧灯效，避免刚关闭又自动弹出。
            self.companionClosing = true
            self.web.evaluateJavaScript("window.dispatchEvent(new Event('mindnova:companion-closed'))") { [weak self] _, _ in
                self?.companionClosing = false
            }
        }
        companion = panel
        panel.show(state)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.webView === web, message.frameInfo.isMainFrame,
              message.frameInfo.request.url?.scheme == WebBridge.scheme,
              message.frameInfo.request.url?.host == WebBridge.home.host,
              let body = message.body as? [String: Any] else { return }
        switch body["kind"] as? String {
        case "companion":
            guard !awaitingHome, message.frameInfo.request.url == WebBridge.home else { return }
            updateCompanion(body["state"])
        case "theme":
            guard let background = body["background"] as? String, let dark = body["dark"] as? Bool else { return }
            UserDefaults.standard.set(background, forKey: Self.backgroundKey)
            UserDefaults.standard.set(dark, forKey: Self.darkKey)
            let system = body["system"] as? Bool ?? false
            UserDefaults.standard.set(system, forKey: Self.systemKey)
            paint(background: background, dark: dark, system: system)
        case "drag":
            drag.pressedInPage()
        case "update":
            installUpdate()
        case "saveInteractive":
            guard let text = body["text"] as? String, text.hasPrefix("<!doctype html>"),
                  let name = body["name"] as? String, name.count <= 120, name.hasSuffix(".html"),
                  !name.contains("/"), !name.contains(":"), !name.contains("\\"),
                  name.rangeOfCharacter(from: .controlCharacters) == nil else { return }
            guard text.utf8.count <= 1_048_576 else {
                exportFailure("交互文件超过 1 MiB，未导出", "原内容仍保留在对话里。请减少导出内容后重试。")
                return
            }
            let data = Data(text.utf8)
            chooseWhereToSave(name) { [weak self] target in
                guard let target else { return }
                do { try data.write(to: target, options: .atomic) }
                catch { self?.exportFailure("没能保存交互图", error.localizedDescription) }
            }
        case "title":
            let title = (body["text"] as? String).flatMap { $0.isEmpty ? nil : $0 }
            window.title = title.map { Edition.preview ? $0 + " · 预览版" : $0 } ?? Edition.name
        default: break
        }
    }

    private func paint(background: String, dark: Bool, system: Bool) {
        // 跟随系统时让 WebKit 收到真实的 prefers-color-scheme 变化。
        window.appearance = system ? nil : NSAppearance(named: dark ? .darkAqua : .aqua)
        guard let value = Int(background.trimmingCharacters(in: .init(charactersIn: "# ")), radix: 16) else { return }
        window.backgroundColor = NSColor(
            srgbRed: CGFloat(value >> 16 & 255) / 255, green: CGFloat(value >> 8 & 255) / 255,
            blue: CGFloat(value & 255) / 255, alpha: 1)
    }

    // MARK: 链接和导出

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler decide: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decide(.cancel) }
        // 子页面只准接收一次主页面签发的地址。此判断必须先于导出、打开外部链接等入口。
        if action.targetFrame?.isMainFrame == false {
            return decide(bridge.previews.recognizes(url) ? .allow : .cancel)
        }
        // web.load 发起的首次导航尚无主文档，sourceFrame 可能是一个合成的非主框架。
        // 仅消费本窗口正等候的首页 GET。其它导航仍需来自真实的主文档。
        if awaitingHome, url == WebBridge.home, action.request.httpMethod == "GET",
           action.navigationType == .other {
            awaitingHome = false
            startup.notice("MindNova native home navigation allowed")
            return decide(.allow)
        }
        guard action.sourceFrame.isMainFrame else { return decide(.cancel) }
        if url == WebBridge.home, action.targetFrame?.isMainFrame == true, action.request.httpMethod == "GET" {
            return decide(.allow)
        }
        if url.scheme == WebBridge.scheme, url.host == WebBridge.home.host {
            if url.path.hasSuffix("/export") { export(url) }
            return decide(.cancel)
        }
        // 回答里的网址在默认浏览器里打开，只有真的点了才打开
        if action.navigationType == .linkActivated, ["http", "https", "mailto"].contains(url.scheme) {
            openLink(url)
        }
        decide(.cancel)
    }

    // 研究文件和字体各自限定文件类型。仅接受本机主文档的选取请求。
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard webView === web, frame.isMainFrame, frame.request.url == WebBridge.home,
              web.url == WebBridge.home, window.attachedSheet == nil,
              !parameters.allowsMultipleSelection, !parameters.allowsDirectories
        else { return completionHandler(nil) }
        let generation = loadID
        let check = "!!document.querySelector('input[type=file][data-picking-font]')"
        webView.evaluateJavaScript(check) { [weak self] value, error in
            guard let self, error == nil, self.loadID == generation,
                  self.web.url == WebBridge.home, self.window.attachedSheet == nil else { return completionHandler(nil) }
            let purpose: LocalFilePurpose = value as? Bool == true ? .font : .research
            let panel = purpose.panel()
            panel.beginSheetModal(for: self.window) { [weak self] response in
                guard let self, response == .OK, self.loadID == generation, self.web.url == WebBridge.home,
                      let url = panel.url else { return completionHandler(nil) }
                guard purpose.accepts(url) else {
                    completionHandler(nil)
                    self.complain(purpose == .font ? "无法读取字体" : "无法读取研究文件", purpose.warning)
                    return
                }
                completionHandler([url])
            }
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        load()
    }

    private var exporting: EngineRequest?
    lazy var exportFailure: (String, String) -> Void = { [weak self] title, detail in self?.complain(title, detail) }

    private func export(_ url: URL) {
        guard exporting == nil else { return }
        let diagram = url.path.contains("/diagrams/")
        var name = diagram ? "MindNova 图示.html" : "导出.md", body = Data(), status = 0
        exporting = EngineRequest(socket: engine.socket, request: URLRequest(url: url)) { [weak self] result in
            guard let self else { return }
            switch result {
            case .success(.head(let code, let headers)):
                status = code
                if let encoded = headers["content-disposition"]?.components(separatedBy: "UTF-8''").last {
                    name = encoded.removingPercentEncoding ?? name
                }
            case .success(.body(let data)): body += data
            case .success(.end):
                self.exporting = nil
                guard status == 200 else {
                    return self.exportFailure("没能导出", diagram ? "这张图示可能已经被删除" : "这个区域可能已经被删除")
                }
                self.chooseWhereToSave(name.replacingOccurrences(of: "/", with: "-")) { target in
                    guard let target else { return }
                    do { try body.write(to: target, options: .atomic) }
                    catch { self.exportFailure("没能保存", error.localizedDescription) }
                }
            case .failure(let error):
                self.exporting = nil
                self.exportFailure("没能导出", error.localizedDescription)
            }
        }
    }

    func complain(_ title: String, _ text: String) {
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = title
        alert.informativeText = text
        alert.beginSheetModal(for: window)
    }

    // MARK: 窗口

    /// 关窗口就是退出应用。先问过再关，免得窗口没了、应用还在。
    func windowShouldClose(_ sender: NSWindow) -> Bool {
        NSApp.terminate(nil)
        return false
    }

    func windowWillEnterFullScreen(_ notification: Notification) { setShell("fullscreen") }
    func windowWillExitFullScreen(_ notification: Notification) { setShell("window") }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if readyID != loadID { checkWorkspace(id: loadID, offerReload: false) }
        setShell(window.styleMask.contains(.fullScreen) ? "fullscreen" : "window")
    }

    private func setShell(_ mode: String) {
        strip.isHidden = mode == "fullscreen"  // 全屏时没有标题栏，这一条会挡住按钮
        web.evaluateJavaScript("document.documentElement.dataset.shell = '\(mode)'")
    }
}
