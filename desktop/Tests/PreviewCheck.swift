import AppKit

#if MINDNOVA_PREVIEW
extension AppCheck {
    func runPreview() async {
        let path = Edition.data.resolvingSymlinksInPath()
        guard path.path.hasPrefix(folder.resolvingSymlinksInPath().path + "/") else {
            print("✗ 用于验证的主目录未隔离，未启动引擎")
            exit(2)
        }
        let db = path.appendingPathComponent("preview.db")
        let env = Edition.environment(ProcessInfo.processInfo.environment, serving: true)
        let backupEnv = Edition.environment(ProcessInfo.processInfo.environment, serving: false)
        guard env == backupEnv && env["DATABASE_URL"]?.hasSuffix("/MindNova 图示预览/preview.db") == true
                && env["UPDATE_PLATFORM"] == "" && env["LLM_PROVIDER"] == ""
                && env["OPENAI_API_KEY"] == "" && env["DEEPSEEK_API_KEY"] == "" && env["SHELL"] == nil else {
            print("✗ 发现应用外部的引擎配置")
            exit(2)
        }
        do {
            try FileManager.default.createDirectory(at: path, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        } catch { print("无法创建隔离目录"); exit(2) }
        engine.start()
        main.load()
        main.window.setFrame(NSRect(x: 0, y: 0, width: 1280, height: 820), display: true)
        main.window.alphaValue = 0.01
        // 预览自检通过网页里的控件操作。透明窗口不拦截桌面上的鼠标和触控板。
        main.window.ignoresMouseEvents = true
        main.window.orderFrontRegardless()
        recorder?.begin(main.web)
        await step("预览版独立身份、空白库、无环境密钥、更新关闭") {
            try await opened()
            try await page("""
                await until(() => $('[aria-label="区域名称"]'));
                if (document.documentElement.dataset.preview !== 'true') throw Error('没有独立预览标识');
                const read = async path => (await fetch('/api/v1/'+path)).json();
                const models = await read('settings/model');
                if (models.provider !== 'fake' || models.keyOrigins.length || models.locked) throw Error('模型设置未隔离');
                if ((await read('regions')).regions.length !== 0) throw Error('不是空白预览库');
                if ((await read('update')).supported) throw Error('预览版不应有在线更新');
                """)
            expect(FileManager.default.fileExists(atPath: db.path), "预览数据库存在")
            try await shot("预览-空白")
        }
        if CommandLine.arguments.dropFirst(3).first == "--figures" {
            await interactiveTour()
            await withCheckedContinuation { done in engine.stop { done.resume() } }
            await recorder?.finish(main.web)
            print(failures == 0 ? "内嵌图示演示全部通过" : "内嵌图示演示未通过")
            exit(failures == 0 ? 0 : 1)
        }
        if CommandLine.arguments.dropFirst(3).first == "--tour" {
            await tourRoots()
            await withCheckedContinuation { done in engine.stop { done.resume() } }
            await recorder?.finish(main.web)
            print(failures == 0 ? "起点操作演示全部通过" : "起点操作演示未通过")
            exit(failures == 0 ? 0 : 1)
        }
        await checkBrokenPipe()
        await checkSingleRoot()
        await step("预览切换三种视图后仍能返回原起点") {
            try await page("""
                for (const view of ['知识层级', '关系网', '探索路径']) {
                    await press(view, $('.graph-section'));
                    await until(() => byText(view,$('.graph-section')).getAttribute('aria-pressed') === 'true');
                    await until(() => $('.react-flow__node'));
                    await new Promise(r => setTimeout(r,400));
                }
                await until(() => document.querySelectorAll('.react-flow__node.virtual').length === 1);
                """)
            main.tell("settings")
            try await page("await until(() => $('dialog[open]'))")
        }
        await checkTheme()
        await step("预览备份只读取测试库，重启后原关联仍在") {
            try await page("await press('关闭设置'); await until(() => !$('dialog[open]'))")
            let saved = folder.appendingPathComponent("backup.db")
            let result: Result<String, Engine.Failure> = await withCheckedContinuation { done in
                engine.run(["app.backup", "--to", saved.path]) { done.resume(returning: $0) }
            }
            let printed = try result.get()
            guard FileManager.default.fileExists(atPath: saved.path) else {
                throw Engine.Failure(errorDescription: "没有在指定位置找到备份，实际返回 " + printed)
            }
            let address = saved.absoluteString + "?immutable=1"
            let regions = shell("/usr/bin/sqlite3", ["-readonly", address, "SELECT name FROM regions WHERE name='梯度下降'"])
            expect(regions.contains("梯度下降"), "备份中未核对到预期的合成主题")
            await withCheckedContinuation { done in engine.stop { done.resume() } }
            try await page("""
                const lost = await fetch('/api/v1/regions');
                if (lost.status !== 503 || (await lost.json()).detail?.code !== 'engine_unreachable') {
                  throw Error('没有区分本机断线和业务拒绝');
                }
                """)
            print("  引擎关闭期间，外壳准确标识本机连接中断")
            engine.start()
            main.load()
            try await opened()
            try await page("""
                await until(() => document.querySelectorAll('.react-flow__node.virtual').length === 1);
                await until(() => $('.breadcrumbs').innerText.includes('牛顿法'));
                if (problems.length) throw Error(problems.join(' '));
                """)
            try await shot("预览-再次打开")
        }
        await checkPeerRoots()
        await checkGraphTopics()
        await checkCapsuleReplay()
        await checkNativeExtras()
        await withCheckedContinuation { done in engine.stop { done.resume() } }
        await recorder?.finish(main.web)
        print(failures == 0 ? "独立预览检查全部通过" : "独立预览检查未通过")
        exit(failures == 0 ? 0 : 1)
    }
}
#endif
