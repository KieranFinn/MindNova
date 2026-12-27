import AppKit
@preconcurrency import WebKit

@MainActor private var failures = 0

@MainActor func expect(_ condition: Bool, _ note: String) {
    if !condition { print("✗ " + note); failures += 1 }
}

@MainActor final class FilesOnly: NSObject, WKNavigationDelegate {
    var selected: URL?
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let allowed = action.request.url == selected && action.request.url?.isFileURL == true
        expect(allowed, "出现未选择的跳转")
        decisionHandler(allowed ? .allow : .cancel)
    }
}

@main
struct Files {
    @MainActor static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        Task {
            do { try await run() }
            catch { print("检查失败", error.localizedDescription); exit(1) }
        }
        app.run()
    }

    @MainActor static func run() async throws {
        guard CommandLine.arguments.count == 2, let recorder = Recorder() else { exit(2) }
        let base = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true).resolvingSymlinksInPath()
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let frame = NSRect(x: 0, y: 0, width: 1230, height: 850)
        let window = NSWindow(contentRect: frame, styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.ignoresMouseEvents = true
        // 放到桌布背后时 WebKit 会将页面标记为 hidden，浏览器本来就应暂停离屏动画。
        // 与 Mac 应用自检窗口使用同样的前台合成路径，不接收鼠标或切换当前应用。
        window.alphaValue = 0.01
        let web = WKWebView(frame: frame, configuration: config)
        let local = FilesOnly()
        web.navigationDelegate = local
        window.contentView = web
        window.orderFrontRegardless()
        let cases = ["gradient", "solar", "fourier", "neural", "network", "function",
                     "algorithm", "flow", "tree", "chart", "custom"]
        recorder.begin(web)
        for kind in cases {
            let file = base.appendingPathComponent(kind + ".html")
            let source = try String(contentsOf: file, encoding: .utf8)
            guard source.contains("default-src 'none'"), source.contains("connect-src 'none'"),
                  source.contains("script-src 'sha256-"), source.contains("style-src 'sha256-"),
                  !source.contains("unsafe-eval") else {
                expect(false, "独立文件未通过策略检查")
                continue
            }
            let title = kind + " · 文件打开、调节、播放、全屏与恢复"
            recorder.mark(title, "start")
            local.selected = file
            web.loadFileURL(file, allowingReadAccessTo: file)
            for _ in 0..<180 {
                try? await Task.sleep(for: .milliseconds(55))
                if !web.isLoading, web.url == file { break }
            }
            do {
                let result = try await web.callAsyncJavaScript("""
                    const get = s => document.querySelector(s);
                    const check = (b, why) => { if (!b) throw Error(why) };
                    const wait = ms => new Promise(f => setTimeout(f, ms));
                    const until = async (f, why) => {
                      const started = performance.now();
                      while (performance.now() - started < 6500) { if(f()) return; await wait(50); }
                      throw Error(why + ' · ' + document.visibilityState + ' · ' + (get('[role=alert]')?.textContent || '无报错'));
                    };
                    const button = name => [...document.querySelectorAll('button')].find(el =>
                      el.getAttribute('aria-label') === name || el.textContent === name);
                    const click = name => {
                      const b = button(name);
                      check(b && !b.disabled, name + ' 不可用');
                      b.click();
                    };
                    const doc = get('main');
                    check(location.protocol === 'file:' && doc?.dataset.kind === expected, '文件不符');
                    await until(() => doc.dataset.ready === 'true', '首帧未就绪');
                    const data = JSON.parse(get('#data').textContent);
                    const clock = get('input[aria-label="演示进度"]');
                    check(+clock.value === data.state.step, '初始进度不符');
                    const control = get('.figure-options input[type=number],.figure-options select');
                    const initial = control?.value;
                    check(control && !control.matches(':disabled'), '参数区未就绪');
                    const select = control.tagName === 'SELECT';
                    control.value = select ? String(-Number(initial)) : control.value === control.max ? control.min : control.max;
                    control.dispatchEvent(new Event(select ? 'change' : 'input', {bubbles:true}));
                    check(control.value !== initial, '参数未变化');
                    await wait(190);
                    click('重置');
                    click('单步');
                    await until(() => +clock.value === 1, '单步错误');
                    click('播放');
                    await until(() => +clock.value > 1, '未播放');
                    click('暂停');
                    const stop = clock.value;
                    click('全屏查看');
                    await until(() => !!button('退出全屏'), '全屏失败');
                    await wait(180);
                    click('退出全屏');
                    await until(() => !!button('全屏查看'), '未退出全屏');
                    check(clock.value === stop, '切换全屏时进度发生改变');
                    click('返回导出时的状态');
                    await until(() => +clock.value === data.state.step && control.value === initial, '恢复不符');
                    await wait(320);
                    check(!get('[role=alert]').textContent, '绘制发生错误');
                    check(performance.getEntriesByType('resource').every(x => /^(file|blob|data):/.test(x.name)), '外部资源');
                    return doc.dataset.renderer + '，v' + data.version + '，第 ' + clock.value + ' 步';
                    """, arguments: ["expected": kind], in: nil, contentWorld: .page)
                guard let detail = result as? String else { throw CocoaError(.fileReadCorruptFile) }
                print("✓ \(kind) · \(detail)")
                recorder.mark(title, "passed")
            } catch {
                let message = (error as NSError).userInfo["WKJavaScriptExceptionMessage"] ?? error.localizedDescription
                print("✗ \(kind) · \(message)")
                recorder.mark(title, "failed")
                failures += 1
                if failures >= 2 { break }
            }
        }
        await recorder.finish(web)
        web.stopLoading()
        window.orderOut(nil)
        print("WebKit 独立文件检查结束，失败 \(failures) 项")
        exit(failures == 0 ? 0 : 1)
    }
}
