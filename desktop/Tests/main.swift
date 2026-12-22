import AppKit

checkParser()
print(failures == 0 ? "✓ 响应解析器" : "✗ 响应解析器")

MainActor.assumeIsolated {
    NSApplication.shared.setActivationPolicy(.accessory)
    let check = AppCheck(
        app: URL(fileURLWithPath: CommandLine.arguments[1]), folder: URL(fileURLWithPath: CommandLine.arguments[2]))
    Task { await check.run() }
    DispatchQueue.main.asyncAfter(deadline: .now() + 90) { print("✗ 超过 90 秒还没跑完"); exit(1) }
    withExtendedLifetime(check) { NSApplication.shared.run() }
}
