import AppKit

MainActor.assumeIsolated {
    let delegate = AppDelegate()
    NSApplication.shared.delegate = delegate
    // NSApplication 不替我们留着 delegate，所以要让它活到应用退出
    withExtendedLifetime(delegate) { NSApplication.shared.run() }
}
