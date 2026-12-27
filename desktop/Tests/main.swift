import AppKit

// 录制、重启引擎和验签都耗时。单步仍限 90 秒，不能用前面已完成的步骤挤占后面的等待时间。
extension AppCheck {
    func watchProgress(_ step: String? = nil) {
        watchdog?.cancel()
        let alarm = DispatchWorkItem { [weak self] in
            if let step { self?.recorder?.mark(step, "failed") }
            print("✗ 90 秒未完成「\(step ?? "启动或收尾")」")
            exit(1)
        }
        watchdog = alarm
        DispatchQueue.main.asyncAfter(deadline: .now() + 90, execute: alarm)
    }
}

checkParser()
print(failures == 0 ? "✓ 响应解析器" : "✗ 响应解析器")

MainActor.assumeIsolated {
    NSApplication.shared.setActivationPolicy(.accessory)
    let check = AppCheck(
        app: URL(fileURLWithPath: CommandLine.arguments[1]), folder: URL(fileURLWithPath: CommandLine.arguments[2]))
    #if MINDNOVA_PREVIEW
    Task { await check.runPreview() }
    #else
    if ["--local-figures", "--local-scroll"].contains(CommandLine.arguments.dropFirst(3).first ?? "") {
        Task { await check.runLocalFigures() }
    } else {
        Task { await check.run() }
    }
    #endif
    check.watchProgress()
    DispatchQueue.main.asyncAfter(deadline: .now() + 300) { print("✗ 应用检查超过 5 分钟"); exit(1) }
    withExtendedLifetime(check) { NSApplication.shared.run() }
}
