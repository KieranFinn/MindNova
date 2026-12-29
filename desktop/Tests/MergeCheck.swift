import AppKit

/// 融合要拖着停一秒，还要在原话上做标记，这些只有在应用自己的窗口里才试得准。
extension AppCheck {
    func checkMerging() async {
        await step("拖到另一个节点上停一下，融合出新节点；点出处能标出原话；消解后照常") {
            try await page("await press('重新整理'); await new Promise((done) => setTimeout(done, 500))")
            func center(_ title: String) -> String {
                """
                (() => { const b = [...document.querySelectorAll('.react-flow__node')].find((n) => n.querySelector('strong').textContent === '\(title)')
                  .getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()
                """
            }
            let from = try await point(center("光反应")), to = try await point(center("光合作用"))
            mouse(.leftMouseDown, at: from)
            try await glide(from, to)
            try await page("await until(() => $('[data-zone=\"merge\"]'))")
            let zone = try await point("(() => { const b = $('[data-zone=\"merge\"]').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()")
            try await glide(to, zone)
            try await page("await until(() => $('[data-zone=\"merge\"].over'))")
            try await shot("融合-落区")
            mouse(.leftMouseUp, at: zone)
            try await page("""
                await until(() => document.querySelectorAll('.merge-side input').length > 1);
                for (const side of document.querySelectorAll('.merge-side')) side.querySelector('input').click();
                """)
            try await shot("融合-挑选")
            try await page("""
                await press('生成融合节点'); await until(() => $('.merge-card'));
                await until(() => document.querySelectorAll('.react-flow__node').length === 3 && !$('dialog'));
                """)
            try await shot("融合-新节点")
            let back = try await point(center("光反应"))
            expect(abs(back.x - from.x) < 400 && back.y < zone.y + 200, "来源还在图上")
            try await page("""
                $('.merge-card .citation').click();
                await until(() => $('.held-bar') && CSS.highlights?.get('evidence')?.size === 1);
                await press('消解融合'); await until(box);
                (await until(() => $('[aria-label^="节点操作 光反应与"]'))).click();
                (await until(() => $('.space-menu [aria-label^="删除节点 光反应与"]'))).click();
                await press('确认删除');
                await until(() => document.querySelectorAll('.react-flow__node').length === 2 && !$('dialog'));
                await press('光反应', $('.node-tree')); await until(() => $('.breadcrumbs .current')?.textContent === '光反应'); await answered(2);
                """)
        }
        await step("寻找联系：点一下就有结果，关掉就收起") {
            try await page("""
                await press('寻找联系', $('.graph-actions')); await until(() => $('.relations-coverage')?.textContent.includes('看过 2 个'));
                await press('关闭寻找联系'); await until(() => !$('.relations'));
                """)
        }
    }

    /// 按着鼠标一步步挪过去。
    private func glide(_ from: CGPoint, _ to: CGPoint) async throws {
        for step in 1...10 {
            try await Task.sleep(for: .milliseconds(16))
            let part = CGFloat(step) / 10
            mouse(.leftMouseDragged, at: CGPoint(x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part))
        }
    }
}
