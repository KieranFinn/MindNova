import AppKit

/// 通过主窗口的设置和备份桥接写入隔离目录，再从这份文件恢复。
extension AppCheck {
    func checkBackup() async {
        let saved = folder.appendingPathComponent("备份.db")
        await step("设置备份只允许主窗口，取消不放开清理，保存后可以恢复") {
            let previous = main.chooseWhereToSave
            defer { main.chooseWhereToSave = previous }
            var prompts = 0
            main.chooseWhereToSave = { name, choose in
                prompts += 1
                expect(name.hasSuffix(".db"), "备份文件名是 \(name)")
                choose(nil)
            }
            try await page("""
                const request = await window.fetch('/_inline/backup', {method:'POST'});
                if (request.status !== 403) throw Error('没有主窗口凭据也能发起备份');
                """)
            expect(prompts == 0, "无凭据请求打开了保存面板")
            main.tell("settings")
            try await page("""
                (await until(() => $('dialog[open] button[data-page=storage]'))).click();
                const clean = '.storage-region button[aria-label^="清理区域 "]';
                await until(() => $(clean));
                await press('导出完整备份');
                await until(() => $('.storage-feedback')?.textContent.includes('已取消备份'));
                if ($(clean + ':enabled')) throw Error('取消备份后仍可清理');
                """)
            expect(prompts == 1 && !FileManager.default.fileExists(atPath: saved.path), "取消备份未生效")
            main.chooseWhereToSave = { _, choose in choose(saved) }
            try await page("""
                await press('导出完整备份');
                await until(() => $('.storage-feedback')?.textContent.includes('备份已保存'), 15000);
                await press('关闭设置'); await until(() => !$('dialog[open]'));
                """)
            expect(FileManager.default.fileExists(atPath: saved.path), "没有写入备份文件")
            try await page("await send('备份之后才问的'); await answered(3)")
            let restored = await withCheckedContinuation { done in data.restore(from: saved) { done.resume(returning: $0) } }
            guard case .success(let text) = restored, text.contains("恢复前") else { return expect(false, "恢复：\(restored)") }
            try await opened()
            try await page("await until(() => document.querySelectorAll('.tree-select').length === 2)")
            try await page("await press('光反应'); await answered(2)")
        }
        await step("选错文件恢复不了，也不会丢现在的对话") {
            let wrong = folder.appendingPathComponent("导出.md")
            let result = await withCheckedContinuation { done in data.restore(from: wrong) { done.resume(returning: $0) } }
            guard case .failure(let reason) = result else { return expect(false, "居然成功了") }
            expect(reason.localizedDescription.contains("损坏"), "原因：\(reason.localizedDescription)")
            try await opened()
            try await page("await until(() => document.querySelectorAll('.tree-select').length === 2)")
        }
    }
}
