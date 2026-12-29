import AppKit

/// 走实际窗口、引擎和下载拦截。选路径和报错由测试接手，避免在系统对话框里阻塞。
extension AppCheck {
    func checkDiagram() async {
        await step("图示要先确认。导出可取消，路径不可写时报错，重试保存为 UTF-8 HTML") {
            let oldSave = main.chooseWhereToSave, oldError = main.exportFailure
            defer {
                main.chooseWhereToSave = oldSave
                main.exportFailure = oldError
            }
            let target = folder.appendingPathComponent("光反应图示.html")
            try await page("""
                const text = await until(() => [...document.querySelectorAll('.message.assistant .markdown p')].at(-1));
                text.scrollIntoView({ block: 'center' });
                const range = document.createRange();
                range.selectNodeContents(text);
                getSelection().removeAllRanges();
                getSelection().addRange(range);
                await press('画图');
                await until(() => $('dialog[open] .diagram-refresh'));
                (await until(() => byText('查看全部候选'))).click();
                await until(() => !byText('查看全部候选') && $('dialog[open] .diagram-refresh'));
                (await until(() => $('.diagram-option'))).click();
                await press('取消', $('dialog[open]'));
                await until(() => $('.diagram-option') && !$('.diagram-reader'));
                $('.diagram-option').click(); await press('确认生成');
                await until(() => $('.diagram-reader table'));
                """)
            try await shot("图示-本地对照表")
            var proposed = "", problem = ""
            main.chooseWhereToSave = { name, _ in proposed = name }
            try await page("await press('导出 HTML')")
            try await wait("图示的保存窗口", until: { !proposed.isEmpty })
            expect(proposed.hasSuffix(".html") && proposed.contains("光反应"), "图示文件名是 \(proposed)")
            expect(!FileManager.default.fileExists(atPath: target.path), "取消时没有创建文件")
            main.exportFailure = { title, _ in problem = title }
            let invalid = folder.appendingPathComponent("不存在的目录/图示.html")
            main.chooseWhereToSave = { _, save in save(invalid) }
            try await page("await press('导出 HTML')")
            try await wait("无法保存时有提示", until: { problem == "没能保存" })
            main.chooseWhereToSave = { _, save in save(target) }
            try await page("await press('导出 HTML')")
            try await wait("图示文件", until: { FileManager.default.fileExists(atPath: target.path) })
            let content = try String(contentsOf: target, encoding: .utf8)
            expect(content.contains("光反应") && content.contains("<table>"), "中文对照表可读")
            expect(content.contains("default-src 'none'") && !content.contains("<script"), "图示离线可读")
            try await page("await press('关闭图示'); await until(() => !$('dialog'))")
        }
    }
}
