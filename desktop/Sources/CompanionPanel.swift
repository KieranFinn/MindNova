import AppKit
@preconcurrency import WebKit

/// 独立窗口只收到绘制所需的外观，以及要做的动作或心情的固定名称。严格限定字段和取值，不能夹带会话或任意文本。
struct CompanionState {
    let fields: [String: Any]
    let dark: Bool

    init?(_ raw: Any?) {
        func integer(_ value: Any?, in range: ClosedRange<Int>) -> Bool {
            guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
                  let n = value as? Int else { return false }
            return range.contains(n)
        }

        guard let state = raw as? [String: Any], state.count == 5,
              let theme = state["theme"] as? String, ["light", "archive", "workshop", "hologram"].contains(theme),
              integer(state["finish"], in: 0...3),
              let paused = state["paused"] as? NSNumber, CFGetTypeID(paused) == CFBooleanGetTypeID(),
              let lights = state["lights"] as? [[String: Any]], lights.count <= 9 else { return nil }
        let stages = ["left", "right", "idle", "working", "ready", "failed", "answering", "first", "second"]
        for light in lights {
            guard light.count == 7, let stage = light["stage"] as? String, stages.contains(stage),
                  let motion = light["motion"] as? String, ["steady", "breath", "pulse"].contains(motion),
                  let color = light["color"] as? String,
                  ["theme", "gold", "violet", "mint", "sky", "warn"].contains(color)
                    || (color.utf8.count == 7 && color.count == 7 && color.first == "#" && color.dropFirst().allSatisfy(\.isHexDigit)),
                  integer(light["ms"], in: 400...5000), integer(light["strength"], in: 10...100),
                  integer(light["length"], in: 20...95), integer(light["id"], in: 0...9_007_199_254_740_991)
            else { return nil }
        }
        if !(state["cue"] is NSNull) {
            let acts = ["hatch", "wave", "joy", "smile", "nod", "tilt", "wink", "peek", "gasp"]
            let feelings = ["calm", "glad", "thanks", "proud", "curious", "puzzled", "rushed", "sad", "angry", "tired", "surprised"]
            guard let cue = state["cue"] as? [String: Any], cue.count == 3, let name = cue["name"] as? String,
                  acts.contains(name) ? integer(cue["level"], in: 0...0)
                    : feelings.contains(name) && integer(cue["level"], in: 1...3),
                  integer(cue["id"], in: 0...9_007_199_254_740_991) else { return nil }
        }
        fields = state
        dark = theme == "workshop" || theme == "hologram"
    }
}

/// 与主窗口不同的来源、数据容器和资源处理器。不注册引擎、预览页、脚本消息或客户端令牌。
@MainActor
private final class CompanionFiles: NSObject, WKURLSchemeHandler {
    static let scheme = "mindnova-companion"
    static let home = URL(string: "\(scheme)://localhost/companion.html")!
    private let root: URL
    private static let assets = ["js": "text/javascript", "css": "text/css", "svg": "image/svg+xml"]
    private static let policy = "default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; "
        + "script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:"

    init(root: URL) { self.root = root.resolvingSymlinksInPath() }

    private func file(_ url: URL) -> (URL, String)? {
        if url == Self.home { return (root.appendingPathComponent("companion.html"), "text/html") }
        guard url.scheme == Self.scheme, url.host == Self.home.host, url.port == nil,
              url.user == nil, url.password == nil, url.query == nil,
              url.pathComponents.count == 3, url.pathComponents[1] == "assets",
              let type = Self.assets[url.pathExtension] else { return nil }
        let directory = root.appendingPathComponent("assets", isDirectory: true)
        let file = directory.appendingPathComponent(url.lastPathComponent)
        guard file.deletingLastPathComponent().path == directory.path else { return nil }
        return (file, type)
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard task.request.httpMethod == "GET", let url = task.request.url, let (path, type) = file(url),
              path.path == path.resolvingSymlinksInPath().path,
              let data = try? Data(contentsOf: path),
              let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [
                "Content-Type": type + "; charset=utf-8", "Content-Security-Policy": Self.policy,
                "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store",
              ]) else { return task.didFailWithError(URLError(.noPermissionsToReadFile)) }
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

@MainActor
private final class CompanionCanvas: WKWebView {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

/// 上沿独立拖动，不占用玻璃体的戳按、凝视和拉动手势。
@MainActor
private final class CompanionGrip: NSView {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) { window?.performDrag(with: event) }
    override func resetCursorRects() {
        addCursorRect(NSRect(x: 0, y: 0, width: bounds.width - 30, height: bounds.height), cursor: .openHand)
    }
    override func draw(_ dirtyRect: NSRect) {
        NSColor.tertiaryLabelColor.setFill()
        NSBezierPath(roundedRect: NSRect(x: bounds.midX - 14, y: 10, width: 28, height: 4),
                     xRadius: 2, yRadius: 2).fill()
    }
}

@MainActor
final class CompanionPanel: NSPanel, WKNavigationDelegate {
    let web: WKWebView
    var didRetract: (() -> Void)?
    private var initialNavigation = true
    private var ready = false
    private var pending: CompanionState?
    private var presenting = false
    private var shown = false
    private var ended = false
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    init(files: URL, owner: NSWindow) {
        let bounds = NSRect(x: 0, y: 0, width: 184, height: 156)
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.setURLSchemeHandler(CompanionFiles(root: files), forURLScheme: CompanionFiles.scheme)
        web = CompanionCanvas(frame: bounds, configuration: config)
        super.init(contentRect: bounds, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        title = "MindNova 桌宠"
        isReleasedWhenClosed = false
        isFloatingPanel = true
        level = .floating
        hidesOnDeactivate = false
        acceptsMouseMovedEvents = true
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        isOpaque = false
        hasShadow = true
        backgroundColor = .clear
        // 隔离自检使用不可交互的透明主窗口，浮窗也不能挡住用户的桌面。
        alphaValue = owner.alphaValue
        ignoresMouseEvents = owner.ignoresMouseEvents
        let desktop = (owner.screen ?? NSScreen.main)?.visibleFrame ?? owner.frame
        setFrameOrigin(NSPoint(x: desktop.maxX - bounds.width - 24, y: desktop.minY + 24))
        setFrameAutosaveName("companion")
        let view = NSView(frame: bounds)
        view.wantsLayer = true
        view.layer?.cornerRadius = 22
        view.layer?.masksToBounds = true
        contentView = view
        web.setValue(false, forKey: "drawsBackground")
        web.navigationDelegate = self
        web.allowsLinkPreview = false
        view.addSubview(web)

        let grip = CompanionGrip(frame: NSRect(x: 0, y: bounds.maxY - 24, width: bounds.width, height: 24))
        grip.toolTip = "拖动桌宠"
        let button = NSButton(image: NSImage(systemSymbolName: "xmark.circle.fill", accessibilityDescription: "收回桌宠")!,
                              target: self, action: #selector(retract))
        button.frame = NSRect(x: bounds.width - 30, y: 0, width: 24, height: 24)
        button.toolTip = "收回桌宠"
        button.isBordered = false
        button.contentTintColor = .secondaryLabelColor
        grip.addSubview(button)
        view.addSubview(grip)
        web.load(URLRequest(url: CompanionFiles.home))
        DispatchQueue.main.asyncAfter(deadline: .now() + 8) { [weak self] in
            guard let self, !self.shown else { return }
            self.close()
        }
    }

    @objc private func retract() { close() }

    override func close() {
        guard !ended else { return }
        ended = true
        web.navigationDelegate = nil
        web.stopLoading()
        super.close()
        didRetract?()
        didRetract = nil
    }

    func show(_ state: CompanionState) {
        appearance = NSAppearance(named: state.dark ? .darkAqua : .aqua)
        pending = state
        deliver()
    }

    /// 载入或跨进程投递期间只记最新帧。状态通过参数传递，不能拼进脚本。
    private func deliver() {
        guard ready, !presenting, !ended, let state = pending else { return }
        presenting = true
        pending = nil
        let script = """
            window.dispatchEvent(new CustomEvent('mindnova:companion', {detail: state}));
            for (let n = 0; n < 50; n++) {
                if (document.querySelector('.companion-desktop')) return true;
                await new Promise(resolve => setTimeout(resolve, 40));
            }
            return false;
            """
        Task { [weak self, web] in
            let result = try? await web.callAsyncJavaScript(script, arguments: ["state": state.fields], in: nil, contentWorld: .page)
            guard let self, !self.ended else { return }
            guard result as? Bool == true else { self.close(); return }
            if !self.shown {
                self.shown = true
                self.orderFrontRegardless()
            }
            self.presenting = false
            self.deliver()
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler decide: @escaping (WKNavigationActionPolicy) -> Void) {
        guard initialNavigation, action.targetFrame?.isMainFrame == true,
              action.navigationType == .other, action.request.url == CompanionFiles.home,
              action.request.httpMethod == "GET" else { return decide(.cancel) }
        initialNavigation = false
        decide(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        ready = true
        deliver()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { close() }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { close() }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { close() }
}
