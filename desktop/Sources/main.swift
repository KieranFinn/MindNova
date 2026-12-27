import AppKit

MainActor.assumeIsolated {
    if Edition.preview {
        do {
            try FileManager.default.createDirectory(at: Edition.data, withIntermediateDirectories: true,
                                                    attributes: [.posixPermissions: 0o700])
        } catch {
            let alert = NSAlert()
            alert.messageText = "无法打开预览版的数据目录"
            alert.informativeText = error.localizedDescription
            alert.runModal()
            exit(1)
        }
    }
    let delegate = AppDelegate()
    NSApplication.shared.delegate = delegate
    // NSApplication 不替我们留着 delegate，所以要让它活到应用退出
    withExtendedLifetime(delegate) { NSApplication.shared.run() }
}
