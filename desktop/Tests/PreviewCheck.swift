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
                await until(() => $('#first-question'));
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
        if CommandLine.arguments.dropFirst(3).first == "--tour" {
            await tourRoots()
            await withCheckedContinuation { done in engine.stop { done.resume() } }
            await recorder?.finish(main.web)
            print(failures == 0 ? "起点操作演示全部通过" : "起点操作演示未通过")
            exit(failures == 0 ? 0 : 1)
        }
        await checkBrokenPipe()
        await checkCompanion()
        await checkSingleRoot()
        await step("预览直接显示原起点和候选节点") {
            try await page("""
                await until(() => $('.graph-section .graph-canvas'));
                if ($('.graph-section .view-switch')) throw Error('图谱不再显示视图切换栏');
                await until(() => document.querySelectorAll('.react-flow__node.virtual').length === 1);
                """)
            main.tell("settings")
            try await page("await until(() => $('dialog[open]'))")
        }
        await checkLampSamples()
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

    private func checkLampSamples() async {
        await step("九个样灯逐项预览，不影响当前对话和桌宠") {
            try await page("""
                (await until(() => $('dialog[open] button[data-page=automation]'))).click();
                (await until(() => $('dialog[open] button[data-tab=intent]'))).click();
                (await until(() => $('.light-preferences summary'))).click();
                const scene = await until(() => $('.light-editor select[aria-label="提示场景"]'));
                const pet = $('.conversation-header .companion-visual');
                const initial = pet.dataset.lights;
                const enabled = () => byText('启用此光效', $('.light-editor'));
                for (const stage of ['left','right','idle','working','ready','failed','answering','first','second']) {
                  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(scene,stage);
                  scene.dispatchEvent(new Event('change',{bubbles:true}));
                  await new Promise(requestAnimationFrame);
                  if (stage === 'answering') {
                    if (enabled().getAttribute('aria-checked') !== 'false') throw Error('生成灯未默认关闭');
                    enabled().click();
                  }
                  const source = await until(() => $('.lamp-preview :is(.intent-light,.drift-light,.suggestion-light)'));
                  source.scrollIntoView({block:'center',behavior:'instant'});
                  if ($('.lamp-preview .companion-visual')) throw Error('样灯里不应再出现桌宠');
                  if (pet.dataset.lights !== initial) throw Error(stage+' 预览串到了当前对话');
                  if (stage === 'answering') enabled().click();
                }
                // 停在亮起的一帧，避免 WebKit 截图读到合成动画的起始帧。
                const ring = $('.lamp-preview .drift-light');
                await until(() => Number(getComputedStyle(ring).opacity) > .7);
                for (const animation of ring.getAnimations()) animation.pause();
                """)
            try await shot("光效预览")
        }
    }

    private func checkCompanion() async {
        await step("标志连点十下才醒，浮窗独立渲染且不抢焦点，主窗口和浮窗均可收回") {
            try await page("""
                const mark = await until(() => $('.conversation-header .companion-mark'));
                for (let i = 0; i < 9; i++) mark.click();
                await new Promise(resolve => setTimeout(resolve, 300));
                if ($('.companion [role=button]')) throw Error('不到十下就醒了');
                if (!$('.companion [data-seed]')) throw Error('点击没有让标志变立体');
                mark.click();
                await until(() => $('.companion [role=button]') && $('.conversation-header canvas[data-renderer=webgl]'));
                """)
            try await shot("桌宠-醒来")
            main.tell("settings")
            try await page("""
                (await until(() => $('dialog[open] button[data-page=appearance]'))).click();
                await until(() => byText('悬浮到桌面', $('dialog[open]')));
                await press('悬浮到桌面');
                await until(() => byText('收回桌宠', $('dialog[open]')) && !$('.companion-visual'));
                """)
            try await wait("桌宠浮窗", 8) { main.companion?.isVisible == true }
            guard let panel = main.companion else { return expect(false, "桌宠没有打开") }
            expect(!panel.canBecomeKey && !panel.canBecomeMain && panel.level == .floating, "浮窗不能抢焦点")
            expect(!panel.web.configuration.websiteDataStore.isPersistent && panel.web.url?.scheme == "mindnova-companion"
                   && panel.web.configuration.urlSchemeHandler(forURLScheme: WebBridge.scheme) == nil,
                   "浮窗与主窗口使用不同来源及隔离存储")
            let check = """
                if (window.__mindnovaClient || window.webkit?.messageHandlers?.shell) throw Error('浮窗拿到了主窗口权限');
                for (let i = 0; i < 100; i++) {
                  const pet = document.querySelector('.companion-desktop');
                  const canvas = pet?.querySelector('canvas');
                  if (pet?.dataset.finish === finish && canvas?.dataset.renderer === 'webgl') {
                    const gl = canvas?.getContext('webgl');
                    if (gl && gl.drawingBufferWidth && gl.drawingBufferHeight && gl.getParameter(gl.CURRENT_PROGRAM)) return true;
                  }
                  await new Promise(resolve => setTimeout(resolve, 40));
                }
                throw Error('未能使用 WebGL 绘制材质 ' + finish + ' ' + document.body.innerHTML.slice(0, 450));
                """
            _ = try await panel.web.callAsyncJavaScript(check, arguments: ["finish": "0"], in: nil, contentWorld: .page)
            try await shot("桌宠")
            // 从主文档模拟四盏同时亮起的灯，核对跨窗口传递。
            try await page("""
                const light = {color:'#7a4cec',motion:'breath',strength:65,ms:1500,length:60};
                const lights = ['second','left','right','answering'].map((stage,id)=>({...light,stage,id}));
                const state = {theme:'hologram',finish:2,paused:true,lights,cue:{id:9_000,name:'thanks',level:2}};
                document.dispatchEvent(new CustomEvent('mindnova:host',
                  {detail:JSON.stringify({kind:'companion',state})}));
                """)
            _ = try await panel.web.callAsyncJavaScript("""
                for (let i=0; i<80; i++) {
                  const pet = document.querySelector('.companion-desktop[data-theme=hologram] .companion-visual');
                  if (pet?.dataset.lights === 'second left right answering' &&
                      getComputedStyle(pet).getPropertyValue('--lamp').trim() === '#7a4cec') return true;
                  await new Promise(resolve=>setTimeout(resolve,30));
                }
                throw Error('桌宠没有收到主窗口的组合光效');
                """, arguments: [:], in: nil, contentWorld: .page)
            try await page("$('dialog[open] input[name=companion]:not(:checked)').click()")
            _ = try await panel.web.callAsyncJavaScript(check, arguments: ["finish": "1"], in: nil, contentWorld: .page)
            try await page("await press('收回桌宠'); await until(() => $('.conversation-header .companion-visual'));")
            try await wait("从主窗口收回") { main.companion == nil && !panel.isVisible }
            try await page("await press('悬浮到桌面'); await until(() => byText('收回桌宠', $('dialog[open]')));")
            try await wait("再次打开桌宠") { main.companion?.isVisible == true }
            let controls = main.companion?.contentView?.subviews.flatMap { $0.subviews }
            guard let close = controls?.compactMap({ $0 as? NSButton }).first else { return expect(false, "找不到收回键") }
            close.performClick(nil)
            try await page("""
                await until(() => byText('悬浮到桌面', $('dialog[open]')) && $('.conversation-header .companion-visual'));
                await press('关闭设置');
                await until(() => !$('dialog[open]'));
                """)
            expect(main.companion == nil, "从浮窗收回后释放窗口")
        }
    }
}
#endif
