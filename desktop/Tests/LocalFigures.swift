import AppKit

/// 仅核验本机 Mac 安装候选。使用正式版的运行路径和同一批界面、图示、引擎资源。
extension AppCheck {
    func runLocalFigures() async {
        let env = ProcessInfo.processInfo.environment
        guard !Edition.preview, let recorder,
              env["DATABASE_URL"] == "sqlite+aiosqlite:///" + folder.appendingPathComponent("check.db").path,
              env["MODEL_SETTINGS_PATH"] == folder.appendingPathComponent("model.json").path,
              env["LLM_PROVIDER"] == "fake", env["SHELL"] == nil,
              env["OPENAI_API_KEY"] == "", env["DEEPSEEK_API_KEY"] == "",
              env["UPDATE_URL"] == "http://127.0.0.1:9/none" else {
            print("✗ 临时库或模型环境未隔离，未启动")
            exit(2)
        }
        engine.start()
        main.load()
        main.window.setFrame(NSRect(x: 0, y: 0, width: 1280, height: 820), display: true)
        main.window.alphaValue = 0.01
        main.window.ignoresMouseEvents = true
        main.window.orderFrontRegardless()
        recorder.begin(main.web)
        await step("Mac 安装候选 · 临时库与离线模型") {
            try await opened()
            try await page("""
                await until(() => $('[aria-label="区域名称"]') && !document.hidden);
                if (document.documentElement.dataset.preview === 'true') throw Error('预览包');
                const read = async path => (await fetch('/api/v1/' + path)).json();
                const settings = await read('settings/model');
                if (settings.provider !== 'fake' || settings.keyOrigins.length) throw Error('模型设置未隔离');
                if ((await read('regions')).regions.length) throw Error('未从空库开始');
                """)
            expect(FileManager.default.fileExists(atPath: folder.appendingPathComponent("check.db").path), "独立数据库")
        }
        let stress = CommandLine.arguments.dropFirst(3).first == "--local-scroll"
        if failures == 0 {
            if stress { await checkFigureScroll() }
            else { await interactiveTour() }
        }
        await step("Mac 窗口无报错，模型未切换") {
            try await page("""
                const settings = await (await fetch('/api/v1/settings/model')).json();
                if (settings.provider !== 'fake' || problems.length) throw Error(problems.join(' '));
                """)
        }
        await withCheckedContinuation { done in engine.stop { done.resume() } }
        await recorder.finish(main.web)
        let name = stress ? "Mac 长对话图示测试" : "Mac 安装候选的 11 类图示流程"
        print(name + (failures == 0 ? "全部通过" : "未通过"))
        exit(failures == 0 ? 0 : 1)
    }
}
