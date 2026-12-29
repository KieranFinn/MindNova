import AppKit
@preconcurrency import WebKit

/// 对做好的应用做一次完整检查：用它自己的窗口、引擎和界面，走一遍真实操作。
///     app-check <MindNova.app> <临时文件夹>
/// 数据库和设置由环境变量指到临时文件夹，不碰真正的对话。

var failures = 0

func expect(_ condition: Bool, _ name: String) {
    if !condition {
        failures += 1
        print("  ✗ \(name)")
    }
}

/// 在页面里模拟人的操作。React 的输入框要用原生的写法才会认。
let helpers = """
window.problems = [];
addEventListener('error', (e) => problems.push(e.message));
addEventListener('unhandledrejection', (e) => problems.push(String(e.reason)));
addEventListener('securitypolicyviolation', (e) => problems.push(`${e.violatedDirective} ${e.blockedURI}`));
const { error } = console;
console.error = (...text) => { problems.push(text.join(' ')); error(...text); };
window.until = async (what, limit = 8000) => {
  const start = performance.now();
  for (;;) {
    const found = await what();
    if (found) return found;
    if (performance.now() - start > limit) throw new Error('等不到：' + what);
    await new Promise((done) => setTimeout(done, 20));
  }
};
// 删除时界面会先切回原图。只允许本次删除的临时项短暂留在读回的清单里。
window.checkRemoval = async (read, original, removed, kind = 'regions') => {
  if (!removed || original.includes(removed)) throw Error('删除检查的临时编号不正确');
  await until(async () => {
    const data = await read(kind);
    const ids = (kind === 'regions' ? data.regions : data).map(item => item.id);
    const rest = ids.filter(key => key !== removed).sort();
    if (JSON.stringify(rest) !== JSON.stringify(original)) throw Error('清理临时项时原清单发生变化：' + kind);
    return !ids.includes(removed);
  });
};
window.$ = (selector) => document.querySelector(selector);
window.byText = (text, scope = document) => [...scope.querySelectorAll('button, a, label')]
  .find((item) => item.textContent.trim() === text || item.getAttribute('aria-label') === text);
window.press = async (text, scope) => (await until(() => { const item = byText(text, scope ?? document); return item && !item.disabled && item; })).click();
window.fill = (input, value) => {
  const kind = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(kind.prototype, 'value').set.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
window.box = () => $('[aria-label="输入消息"]');
window.send = async (text) => { fill(await until(box), text); await until(() => byText('发送')?.disabled === false); byText('发送').click(); };
window.answered = (count) => until(() => !$('.streaming') && document.querySelectorAll('.message.assistant[data-status="completed"]').length === count);
"""

@MainActor
final class AppCheck {
    let recorder = Recorder()
    var watchdog: DispatchWorkItem?
    let app: URL, engine: Engine, main: MainWindow, data: DataActions, folder: URL

    init(app: URL, folder: URL) {
        self.app = app
        self.folder = folder
        let contents = app.appendingPathComponent("Contents")
        engine = Engine(
            program: contents.appendingPathComponent("Helpers/deepmind-engine"),
            log: folder.appendingPathComponent("engine.log"), realModelOnly: false)
        main = MainWindow(
            engine: engine, files: contents.appendingPathComponent("Resources/frontend"), store: .nonPersistent())
        data = DataActions(engine: engine, main: main)
        main.web.configuration.userContentController.addUserScript(
            WKUserScript(source: helpers + "\n" + workspaceControls, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    @discardableResult
    func page(_ script: String) async throws -> Any? {
        try await main.web.callAsyncJavaScript(Self.testConnection + script, arguments: [:], in: nil, contentWorld: .page)
    }

    /// 后面的步骤接着前面的结果做，所以一步不过就不再往下试。
    func step(_ name: String, _ work: () async throws -> Void) async {
        guard failures == 0 else { return print("– 跳过：\(name)") }
        let before = failures, started = Date()
        watchProgress(name)
        recorder?.mark(name, "start")
        defer {
            recorder?.mark(name, failures == before ? "passed" : "failed")
            watchProgress()
        }
        do { try await work() } catch {
            let detail = (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String
            expect(false, detail ?? "\(error)")
            try? await shot("失败")
            let state = try? await page("return `${$('main')?.innerText.slice(-500)}\\n报错：${window.problems?.join('；')}`")
            print("  当时的界面：\(state as? String ?? "读不到")")
        }
        print("\(failures == before ? "✓" : "✗") \(name)（\(Int(Date().timeIntervalSince(started) * 1000)) 毫秒）")
    }

    /// 页面里某处的坐标，从左上角算起。东西还没画出来，或者还在挪位置，就等它停稳。
    func point(_ script: String) async throws -> CGPoint {
        let spot = try await page("""
            const read = () => { try { return \(script); } catch { return null; } };
            let last = '', since = 0;
            return until(() => {
              const spot = read(), now = JSON.stringify(spot);
              if (now !== last) { last = now; since = performance.now(); }
              return performance.now() - since > 150 && spot;
            });
            """) as? [Double] ?? [0, 0]
        return CGPoint(x: spot[0], y: spot[1])
    }

    func mouse(_ type: NSEvent.EventType, at point: CGPoint) {
        let window = main.window
        let event = NSEvent.mouseEvent(
            with: type, location: NSPoint(x: point.x, y: window.frame.height - point.y), modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
            eventNumber: 0, clickCount: 1, pressure: 1)!
        NSApp.postEvent(event, atStart: false)  // 排进事件队列，和真的鼠标走同一条路
    }

    /// 和真的点一下走同一条路：事件先到窗口，再由窗口决定交给谁。
    func click(_ script: String) async throws {
        let spot = try await point(script)
        mouse(.leftMouseDown, at: spot)
        try await Task.sleep(for: .milliseconds(30))
        mouse(.leftMouseUp, at: spot)
    }

    func shot(_ name: String) async throws {
        try await Task.sleep(for: .milliseconds(400))  // 等颜色渐变走完
        let image = try await main.web.takeSnapshot(configuration: nil)
        let bitmap = NSBitmapImageRep(data: image.tiffRepresentation!)!
        try bitmap.representation(using: .png, properties: [:])!.write(to: folder.appendingPathComponent("\(name).png"))
    }

    func wait(_ what: String, _ limit: Double = 8, until ready: () -> Bool) async throws {
        let end = Date().addingTimeInterval(limit)
        while !ready() {
            guard Date() < end else { throw NSError(domain: "等不到：\(what)", code: 0) }
            try await Task.sleep(for: .milliseconds(20))
        }
    }

    /// 等新页面真正打开。刚发出打开的命令时，旧页面还在。
    func opened() async throws {
        let mark = "return location.href === 'dmq://localhost/' && typeof until === 'function' && !window.checked && (window.checked = true)"
        let end = Date().addingTimeInterval(8)
        while try await page(mark) as? Bool != true {
            guard Date() < end else { throw NSError(domain: "页面打不开", code: 0) }
            try await Task.sleep(for: .milliseconds(10))
        }
    }

    func run() async {
        let launched = Date()
        engine.start()
        main.load()
        main.window.setFrame(NSRect(x: 0, y: 0, width: 1280, height: 820), display: true)
        main.window.alphaValue = 0.01  // 测试窗口不挡着人
        main.window.ignoresMouseEvents = true
        main.window.orderFrontRegardless()
        recorder?.begin(main.web)

        await step("打开就能用，不用等，也不用管端口") {
            try await opened()
            try await page("await until(() => $('label[for=first-question]')?.textContent === '想弄明白什么？' && $('#first-question'))")
            print("  从启动到能操作：\(Int(Date().timeIntervalSince(launched) * 1000)) 毫秒")
            expect(try await page("return isSecureContext && location.origin") as? String == "dmq://localhost", "安全环境")
            let ports = shell("/usr/sbin/lsof", ["-nP", "-a", "-p", "\(getpid()),\(enginePid() ?? 0)", "-iTCP", "-sTCP:LISTEN"])
            expect(ports.isEmpty, "不占用任何端口：\(ports)")
        }
        await checkBrokenPipe()
        await step("新建区域、提问，回答一段一段出来") {
            try await page("fill(await regionInput(), '光合作用'); await press('创建区域'); await until(() => $('.breadcrumbs .current'))")
            let steps = try await page("""
                let seen = new Set();
                await send('能量去哪了？' + '再说细一点。'.repeat(40));
                await until(() => { const now = $('.message.assistant[aria-busy=true] .markdown')?.textContent.length; if (now) seen.add(now); return seen.size && !$('.streaming'); });
                await answered(1); return seen.size;
                """) as? Int ?? 0
            expect(steps > 3, "应该看到逐段出现，实际只有 \(steps) 次变化")
            expect(try await page("return $('.message.assistant').textContent.includes('离线回答')") as? Bool == true, "有回答")
        }
        await step("公式、代码高亮和复制能用") {
            try await page(#"await send('\\(E=mc^2\\)\n\n```python\ndef f(x):\n    return x\n```\n\n[外链](https://example.com/a) ![图](https://example.com/b.png)'); await answered(2)"#)
            try await page("await until(() => $('.message.assistant .katex') && $('.message.assistant .hljs-keyword')); await document.fonts.ready")
            expect(try await page("return [...document.fonts].some((f) => f.family.includes('KaTeX') && f.status === 'loaded')") as? Bool == true, "公式字体")
            expect(try await page("return $('.message.assistant img') === null") as? Bool == true, "图片不自动加载")
        }
        await step("回答里的网址交给浏览器，不会把应用页面带走") {
            var opened: [URL] = []
            main.openLink = { opened.append($0) }
            try await page("[...document.querySelectorAll('.message.assistant a')].find((a) => a.href === 'https://example.com/a').click()")
            try await wait("打开网址", until: { !opened.isEmpty })
            expect(opened.map(\.absoluteString) == ["https://example.com/a"], "打开了 \(opened)")
            expect(main.web.url == WebBridge.home, "页面还在")
        }
        await step("从回答分支，图谱跟着变") {
            try await page("""
                await press('从这里分支', $('.message.assistant')); fill(await until(() => $('[aria-label="分支标题"]')), '光反应');
                await press('创建分支'); await until(() => $('.breadcrumbs .current')?.textContent === '光反应');
                await send('光反应在哪里发生？'); await answered(1);
                await until(() => document.querySelectorAll('.react-flow__node').length === 2);
                """)
            try await page("await until(() => $('.receipt')?.textContent.includes('来源路径 2 条'))")
            try await shot("对话")
        }
        await step("按 Esc 停止，半截回答还在，节点马上能用") {
            try await page("""
                await send('长问题' + '再长一点'.repeat(250)); await until(() => $('.message.assistant[aria-busy=true] .markdown')?.textContent.length > 20);
                box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
                await until(() => $('.message.assistant[data-status="interrupted"]')?.textContent.includes('离线回答'));
                await press('重新生成', await until(() => $('.message-feedback[role=alert]'))); await answered(2);
                """)
            expect(!main.bridge.isGenerating, "没有剩下的请求")
        }
        await step("菜单栏打开设置") {
            main.tell("settings")
            try await page("await until(() => $('dialog[open]'))")
        }
        await checkTheme()
        await step("菜单栏：设置、新建区域、切换面板") {
            try await page("await until(() => $('dialog[open]')); await press('工坊'); await until(() => document.documentElement.dataset.theme === 'workshop')")
            try await wait("窗口换成深色", until: { main.window.appearance?.name == .darkAqua })
            try await shot("设置")
            try await page("await press('明亮'); await press('关闭设置'); await until(() => !$('dialog'))")
            main.tell("new-region")
            try await page("await until(() => $('[aria-label=\"区域名称\"]') === document.activeElement)")
            main.tell("panel-knowledge")
            try await page("await until(() => $('.tool-tabs [data-panel=\"knowledge\"][aria-pressed=\"true\"]') && $('.analysis-section'))")
            try await shot("学习记录")
            main.tell("panel-graph")
            try await page("await until(() => $('.graph-canvas'))")
        }
        await step("窗口顶端只用来拖动，没有按钮被压住") {
            let strip = main.window.frame.height - main.window.contentLayoutRect.height
            expect(strip >= 28, "标题栏高 \(strip)")
            let look = """
                await new Promise((done) => setTimeout(done, 300));
                const hit = new Set();
                for (let x = 2; x < innerWidth; x += 6) for (let y = 1; y < \(strip); y += 4) {
                  const item = document.elementFromPoint(x, y)?.closest('button:not(.drawer-scrim), a, input, textarea');
                  if (item) hit.add(item.textContent || item.getAttribute('aria-label'));
                }
                return [...hit].join('、');
                """
            for (width, before) in [
                (1280.0, ""), (1280, "await press('全屏')"), (1280, "await press('退出全屏')"),
                (900, ""), (900, "await press('打开探索工具')"), (900, "await press('关闭探索工具')"),
                (520, ""), (520, "await press('打开区域栏')"), (520, "await press('关闭区域栏')"),
            ] {
                main.window.setContentSize(NSSize(width: width, height: 820))
                let blocked = try await page(before + ";" + look) as? String
                expect(blocked == "", "窗口宽 \(width) \(before)：\(blocked ?? "") 被压住了")
                if before.contains("区域栏"), width == 520, before.contains("打开") { try await shot("窄窗口") }
            }
            main.window.setContentSize(NSSize(width: 1280, height: 820))
        }
        // 应用不在前台时系统不把点击交给页面，所以这两步要到前台来，做完马上还回去
        let previous = NSWorkspace.shared.frontmostApplication
        main.window.ignoresMouseEvents = false
        NSApp.activate(ignoringOtherApps: true)
        main.window.makeKeyAndOrderFront(nil)
        try? await wait("到前台", 3, until: { NSApp.isActive && main.window.isKeyWindow })
        await step("按住窗口顶端和标题空白处能拖动窗口，按钮照常能点") {
            var drags = 0
            main.drag.begin = { event in
                expect(event.type == .leftMouseDown && event.window === self.main.window, "交给系统的不是按下的那一下")
                drags += 1
            }
            for (name, spot) in [
                ("左上角按钮旁边", "[120, 12]"), ("顶端正中", "[innerWidth / 2, 3]"), ("顶端最右", "[innerWidth - 6, 25]"),
                ("路径旁边的空白", "headerGap('.conversation-title')"),
                ("层数那行字", "(() => { const b = $('.depth-label').getBoundingClientRect(); return [b.x + 20, b.y + 8]; })()"),
                ("面板标签旁边的空白", "headerGap('.tools-header')"),
            ] {
                let before = drags
                try await click(spot)
                try? await wait(name, 1, until: { drags > before })
                expect(drags == before + 1, "\(name)：按住没有反应")
            }
            let count = drags
            try await click("(() => { const b = byText('光合作用', $('.breadcrumbs')).getBoundingClientRect(); return [b.x + 10, b.y + 10]; })()")
            try await page("await until(() => $('.breadcrumbs .current')?.textContent === '光合作用')")
            try await click("(() => { const b = byText('学习记录').getBoundingClientRect(); return [b.x + 10, b.y + 10]; })()")
            try await page("await until(() => $('.analysis-section')); await press('图谱'); await press('光反应'); await until(() => $('.graph-canvas') && $('.breadcrumbs .current')?.textContent === '光反应')")
            expect(drags == count, "点按钮不该变成拖窗口")
        }
        await step("图谱里的节点能拖动") {
            try await page("await until(() => document.querySelectorAll('.react-flow__node').length === 2)")
            let place = "(() => { const b = $('.react-flow__node').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()"
            let from = try await point(place)
            mouse(.leftMouseDown, at: from)
            for step in 1...8 {
                try await Task.sleep(for: .milliseconds(16))
                mouse(.leftMouseDragged, at: CGPoint(x: from.x - CGFloat(step) * 5, y: from.y + CGFloat(step) * 10))
            }
            mouse(.leftMouseUp, at: CGPoint(x: from.x - 40, y: from.y + 80))
            try await Task.sleep(for: .milliseconds(300))
            let to = try await point(place)
            expect(abs(to.y - from.y - 80) < 12 && abs(to.x - from.x + 40) < 12, "从 \(from) 到了 \(to)")
        }
        await checkMerging()
        await checkDiagram()
        main.window.ignoresMouseEvents = true
        previous?.activate()
        await checkPeerRoots()
        await checkGraphTopics()
        await checkCapsuleReplay()
        await checkNativeExtras()
        await step("菜单里每一项都有人接") {
            let delegate = AppDelegate()  // 菜单不替我们留着它，要自己拿住
            let menu = AppMenu.make(target: delegate, main: main, data: data)
            let items = menu.items.flatMap { $0.submenu?.items ?? [] }.filter { !$0.isSeparatorItem }
            expect(items.count > 25, "只有 \(items.count) 项")
            for item in items {
                guard let action = item.action else { expect(false, "「\(item.title)」没有动作"); continue }
                let receivers: [NSObject] = [main.web, NSTextView(), main.window, NSApp]
                let answered = item.target.map { $0.responds(to: action) } ?? receivers.contains { $0.responds(to: action) }
                expect(answered, "「\(item.title)」点了没反应")
            }
            let shortcuts = items.filter { !$0.keyEquivalent.isEmpty }.map { "\($0.keyEquivalentModifierMask.rawValue)\($0.keyEquivalent)" }
            expect(Set(shortcuts).count == shortcuts.count, "快捷键重复")
            withExtendedLifetime(delegate) {}
        }
        await step("导出区域") {
            var name = ""
            let target = folder.appendingPathComponent("导出.md")
            main.chooseWhereToSave = { name = $0; $1(target) }
            main.tell("export")
            try await wait("导出文件", until: { FileManager.default.fileExists(atPath: target.path) })
            expect(name == "光合作用.md", "文件名是 \(name)")
            expect(try String(contentsOf: target, encoding: .utf8).contains("光反应"), "内容")
        }
        let saved = folder.appendingPathComponent("备份.db")
        await step("备份，再从备份恢复") {
            let backedUp = await withCheckedContinuation { done in data.backUp(to: saved) { done.resume(returning: $0) } }
            guard case .success = backedUp else { return expect(false, "备份：\(backedUp)") }
            try await page("await send('备份之后才问的'); await answered(3)")
            let restored = await withCheckedContinuation { done in data.restore(from: saved) { done.resume(returning: $0) } }
            guard case .success(let text) = restored, text.contains("恢复前") else { return expect(false, "恢复：\(restored)") }
            try await opened()
            try await page("await until(() => document.querySelectorAll('.tree-select').length === 2)")
            try await page("await press('光反应'); await answered(2)")
        }
        await step("选错文件恢复不了，也不会丢现在的对话") {
            let wrong = folder.appendingPathComponent("导出.md")
            let result = await withCheckedContinuation { done in data.restore(from: wrong) { done.resume(returning: $0) } }
            guard case .failure(let reason) = result else { return expect(false, "居然成功了") }
            expect(reason.localizedDescription.contains("损坏"), "原因：\(reason.localizedDescription)")
            try await opened()
            try await page("await until(() => document.querySelectorAll('.tree-select').length === 2)")
        }
        await step("引擎意外停掉，会自己恢复") {
            try await Task.sleep(for: .seconds(5.2))
            guard let pid = enginePid() else { return expect(false, "引擎不在") }
            kill(pid, SIGKILL)
            try await wait("新引擎", until: { self.engine.state == .ready && self.enginePid() != pid })
            try await page("await send('还在吗'); await answered(3)")
        }
        await checkUpdating()
        await step("整个过程没有任何报错") {
            let problems = try await page("return problems.join('\\n')") as? String ?? ""
            expect(problems.isEmpty, problems)
            let log = (try? String(contentsOf: folder.appendingPathComponent("engine.log"), encoding: .utf8)) ?? ""
            expect(log.isEmpty, "引擎日志：\(log.prefix(600))")
        }
        await step("退出时不留下任何东西") {
            guard let pid = enginePid() else { return expect(false, "引擎不在") }
            let socket = engine.socket
            await withCheckedContinuation { done in engine.stop { done.resume() } }
            expect(kill(pid, 0) != 0, "引擎还在运行")
            expect(!FileManager.default.fileExists(atPath: socket), "套接字还在")
        }
        await recorder?.finish(main.web)
        print(failures == 0 ? "应用检查全部通过" : "有 \(failures) 处没通过")
        exit(failures == 0 ? 0 : 1)
    }

    func enginePid() -> pid_t? {
        shell("/usr/bin/pgrep", ["-P", "\(getpid())", "deepmind-engine"]).split(separator: "\n").first.flatMap { pid_t($0) }
    }

    func shell(_ program: String, _ arguments: [String]) -> String {
        let task = Process(), output = Pipe()
        task.executableURL = URL(fileURLWithPath: program)
        task.arguments = arguments
        task.standardOutput = output
        try? task.run()
        task.waitUntilExit()
        return String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    }
}
