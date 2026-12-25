import AppKit
@preconcurrency import WebKit

/// 唯一的窗口。界面一直铺到窗口顶端，和系统自带的应用一样；标题栏的颜色跟着主题走。
@MainActor
final class MainWindow: NSObject, NSWindowDelegate, WKNavigationDelegate, WKScriptMessageHandler {
    let window: NSWindow
    let web: WKWebView
    let bridge: WebBridge
    let drag: WindowDrag
    private let strip: DragStrip
    private let engine: Engine
    /// 界面说新版下载好了，请换上。
    var installUpdate: () -> Void = {}
    /// 下面两件事会打断人，自动测试时换成别的做法。
    var openLink: (URL) -> Void = { NSWorkspace.shared.open($0) }
    lazy var chooseWhereToSave: (String, @escaping (URL) -> Void) -> Void = { [window] name, save in
        let panel = NSSavePanel()
        panel.nameFieldStringValue = name
        panel.beginSheetModal(for: window) { if $0 == .OK, let url = panel.url { save(url) } }
    }
    private static let backgroundKey = "windowBackground", darkKey = "windowIsDark", zoomKey = "pageZoom"

    init(engine: Engine, files: URL, store: WKWebsiteDataStore? = nil) {
        self.engine = engine
        bridge = WebBridge(files: files, engine: engine)
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = store ?? .default()
        configuration.setURLSchemeHandler(bridge, forURLScheme: WebBridge.scheme)
        // 第一帧之前就让界面知道自己在应用里，好给左上角的三个按钮留位置
        configuration.userContentController.addUserScript(WKUserScript(
            source: "document.documentElement.dataset.shell = 'window'", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        web = WKWebView(frame: .zero, configuration: configuration)
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered, defer: false)
        drag = WindowDrag(window)
        strip = DragStrip(drag)
        super.init()

        configuration.userContentController.add(self, name: "shell")
        web.navigationDelegate = self
        web.allowsLinkPreview = false
        web.setValue(false, forKey: "drawsBackground")  // 深色主题打开时不先闪一下白
        web.pageZoom = UserDefaults.standard.object(forKey: Self.zoomKey) as? Double ?? 1

        window.title = "DeepMind Query"
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.tabbingMode = .disallowed
        window.isReleasedWhenClosed = false
        window.minSize = NSSize(width: 480, height: 480)
        layOut()
        window.delegate = self
        let saved = UserDefaults.standard
        paint(background: saved.string(forKey: Self.backgroundKey) ?? "#f7faf8", dark: saved.bool(forKey: Self.darkKey))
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
    }

    func load() {
        web.load(URLRequest(url: WebBridge.home))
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

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let body = message.body as? [String: Any] else { return }
        switch body["kind"] as? String {
        case "theme":
            guard let background = body["background"] as? String, let dark = body["dark"] as? Bool else { return }
            UserDefaults.standard.set(background, forKey: Self.backgroundKey)
            UserDefaults.standard.set(dark, forKey: Self.darkKey)
            paint(background: background, dark: dark)
        case "drag":
            drag.pressedInPage()
        case "update":
            installUpdate()
        case "title":
            window.title = (body["text"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "DeepMind Query"
        default: break
        }
    }

    private func paint(background: String, dark: Bool) {
        window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        guard let value = Int(background.trimmingCharacters(in: .init(charactersIn: "# ")), radix: 16) else { return }
        window.backgroundColor = NSColor(
            srgbRed: CGFloat(value >> 16 & 255) / 255, green: CGFloat(value >> 8 & 255) / 255,
            blue: CGFloat(value & 255) / 255, alpha: 1)
    }

    // MARK: 链接和导出

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler decide: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decide(.cancel) }
        if url.scheme == WebBridge.scheme {
            if url.path.hasSuffix("/export") { export(url) }
            return decide(url.path == "/" ? .allow : .cancel)
        }
        // 回答里的网址在默认浏览器里打开，只有真的点了才打开
        if action.navigationType == .linkActivated, ["http", "https", "mailto"].contains(url.scheme) {
            openLink(url)
        }
        decide(.cancel)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        load()
    }

    private var exporting: EngineRequest?

    private func export(_ url: URL) {
        var name = "导出.md", body = Data(), status = 0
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
                guard status == 200 else { return self.complain("没能导出", "这个区域可能已经被删除") }
                self.chooseWhereToSave(name.replacingOccurrences(of: "/", with: "-")) { target in
                    do { try body.write(to: target) } catch { self.complain("没能保存", error.localizedDescription) }
                }
            case .failure(let error):
                self.exporting = nil
                self.complain("没能导出", error.localizedDescription)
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
        setShell(window.styleMask.contains(.fullScreen) ? "fullscreen" : "window")
    }

    private func setShell(_ mode: String) {
        strip.isHidden = mode == "fullscreen"  // 全屏时没有标题栏，这一条会挡住按钮
        web.evaluateJavaScript("document.documentElement.dataset.shell = '\(mode)'")
    }
}
