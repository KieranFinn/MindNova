import AppKit

/// 自动更新：从看到提醒，到换上新版。新版和发布页都由 test.sh 准备在本机。
extension AppCheck {
    func checkUpdating() async {
        await step("有新版会提醒，点一下就下载好") {
            var asked = false
            main.installUpdate = { asked = true }
            try await page("await until(() => $('.update-notice')?.textContent.includes('有新版 99.0'))")
            try await shot("有新版")
            try await page("$('.update-notice button').click()")
            try await wait("下载好新版", 60, until: { asked })
            expect(FileManager.default.fileExists(atPath: Updater.downloaded.path), "安装包不在约好的位置")
        }

        let place = folder.appendingPathComponent("装在这里")
        let installed = place.appendingPathComponent("MindNova.app")
        let workshop = place.appendingPathComponent(".deepmind-query-update")
        let opened = folder.appendingPathComponent("opened"), opener = folder.appendingPathComponent("opener")
        let updater = Updater(app: installed, opener: opener.path)
        func version() -> String? {
            let info = NSDictionary(contentsOf: installed.appendingPathComponent("Contents/Info.plist"))
            return info?["CFBundleShortVersionString"] as? String
        }
        func prepare(_ updater: Updater) async -> Result<Void, Engine.Failure> {
            await withCheckedContinuation { done in updater.prepare { done.resume(returning: $0) } }
        }
        let exists = { (url: URL) in FileManager.default.fileExists(atPath: url.path) }

        await step("坏的安装包、选了继续等，都不会动现在的应用") {
            try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
            expect(shell("/usr/bin/ditto", [app.path, installed.path]).isEmpty, "复制应用")
            try "#!/bin/sh\necho \"$1\" > '\(opened.path)'\n".write(to: opener, atomically: true, encoding: .utf8)
            try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: opener.path)
            let old = version()
            expect(old != nil && old != "99.0", "原来的版本是 \(old ?? "读不到")")

            let broken = folder.appendingPathComponent("broken.zip")
            try Data(contentsOf: Updater.downloaded).prefix(100_000).write(to: broken)
            let result = await prepare(Updater(app: installed, package: broken, opener: opener.path))
            if case .success = result { expect(false, "坏的安装包居然能用") }
            expect(!exists(workshop), "留下了解到一半的文件")

            guard case .success = await prepare(updater) else { return expect(false, "好的安装包却不能用") }
            updater.forget()
            try updater.finish()
            expect(version() == old && !exists(workshop) && !exists(opened), "不该换")
        }
        await step("换上新版，等旧的退出后才打开") {
            let result = await prepare(updater)
            guard case .success = result else { return expect(false, "\(result)") }
            // 只在替换前启动替身，避免解压计入等待旧进程退出的时间。
            let running = Process()
            running.executableURL = URL(fileURLWithPath: "/bin/sleep")
            running.arguments = ["60"]
            running.standardInput = FileHandle.nullDevice
            running.standardOutput = FileHandle.nullDevice
            running.standardError = FileHandle.nullDevice
            try running.run()
            defer { if running.isRunning { running.terminate() } }
            try updater.finish(waitingFor: running.processIdentifier)
            expect(version() == "99.0", "现在是 \(version() ?? "读不到")")
            try await Task.sleep(for: .milliseconds(400))
            expect(!exists(opened), "旧的还没退出就打开了")
            running.terminate()
            try await wait("打开新版", until: { exists(opened) })
            try await Task.sleep(for: .milliseconds(100))
            let target = try String(contentsOf: opened, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
            expect(target == installed.path, "打开的是 \(target)")
            expect(!exists(workshop), "旧版没有清掉")
            expect(shell("/usr/bin/codesign", ["--verify", "--deep", "--strict", installed.path]).isEmpty, "签名")
        }
    }
}
