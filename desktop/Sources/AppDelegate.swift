import AppKit

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private let engine: Engine
    private let main: MainWindow
    private let data: DataActions
    private let updater = Updater(app: Bundle.main.bundleURL)

    override init() {
        let contents = Bundle.main.bundleURL.appendingPathComponent("Contents")
        let logs = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask)[0]
        engine = Engine(
            program: contents.appendingPathComponent("Helpers/deepmind-engine"),
            log: logs.appendingPathComponent("Logs/DeepMind Query/engine.log"))
        main = MainWindow(engine: engine, files: contents.appendingPathComponent("Resources/frontend"))
        data = DataActions(engine: engine, main: main)
        super.init()
        main.installUpdate = { [weak self] in self?.installUpdate() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        engine.start()
        NSApp.mainMenu = AppMenu.make(target: self, main: main, data: data)
        main.load()  // 不用等引擎：界面先出来，它的请求会在 WebBridge 里等
        main.window.makeKeyAndOrderFront(nil)
        main.window.makeFirstResponder(main.web)  // 打开就能直接打字
        NSApp.activate()
    }

    /// 点程序坞图标时，把收起来的窗口放回来。
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows visible: Bool) -> Bool {
        main.window.makeKeyAndOrderFront(nil)
        return false
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if main.bridge.isGenerating {
            let alert = NSAlert()
            alert.messageText = "还在生成，现在退出吗？"
            alert.informativeText = "已经写出来的回答会保存，下次可以重新生成。正在做的报告不会保存。"
            alert.addButton(withTitle: "继续等")
            alert.addButton(withTitle: "退出")
            guard alert.runModal() == .alertSecondButtonReturn else {
                updater.forget()
                return .terminateCancel
            }
        }
        engine.stop { [updater] in
            do { try updater.finish() } catch {
                let alert = NSAlert()
                alert.alertStyle = .warning
                alert.messageText = "没能更新"
                alert.informativeText = error.localizedDescription
                alert.runModal()
            }
            NSApp.reply(toApplicationShouldTerminate: true)
        }
        return .terminateLater
    }

    /// 界面说新版已经下载好了。先检查，没问题再走正常的退出，正在生成时照样会问。
    private func installUpdate() {
        updater.prepare { [main] result in
            switch result {
            case .success: NSApp.terminate(nil)
            case .failure(let failure): main.complain("没能更新，还是原来的版本", failure.localizedDescription)
            }
        }
    }

    // MARK: 菜单

    /// 菜单项的 representedObject 就是要告诉界面的命令。
    @objc func tellPage(_ sender: NSMenuItem) {
        if let command = sender.representedObject as? String { main.tell(command) }
    }

    @objc func zoomIn(_ sender: Any?) { main.zoom(by: 0.1) }
    @objc func zoomOut(_ sender: Any?) { main.zoom(by: -0.1) }
    @objc func zoomReset(_ sender: Any?) { main.zoom(by: nil) }

    @objc func openDataFolder(_ sender: Any?) {
        NSWorkspace.shared.open(FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".deepmind-query"))
    }

    @objc func openLog(_ sender: Any?) {
        NSWorkspace.shared.activateFileViewerSelecting([engine.log])
    }
}
