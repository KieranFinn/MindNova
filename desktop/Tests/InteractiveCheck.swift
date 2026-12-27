import AppKit

/// 在打包的 WebKit 页面及独立引擎上验收，不借用开发服务器。只接手保存路径，不会弹出实际保存窗口。
extension AppCheck {
    func interactiveTour() async {
        let oldSave = main.chooseWhereToSave, oldError = main.exportFailure
        defer {
            main.chooseWhereToSave = oldSave
            main.exportFailure = oldError
        }
        let samples = [
            ("gradient", "梯度下降", "演示梯度下降与学习率的变化", "把学习率调大十倍", "0.2", "2"),
            ("solar", "三维太阳系", "给我一个三维太阳系轨道时间模拟", "把地球质量增加到十倍", "1", "10"),
            ("fourier", "频谱与叠加", "用傅里叶变换叠加波形", "把谐波项数改为 7", "5", "7"),
            ("neural", "前向传播", "演示神经网络前向传播", "把权重改为 -2", "0.8", "-2"),
            ("network", "概念关系", "给我一张知识关系网络", "把节点间距调整到 1.3", "1", "1.3"),
            ("function", "函数变化", "演示动态函数的参数变化", "把 a 改成 2", "1", "2"),
            ("algorithm", "执行算法", "逐步演示冒泡排序算法", "改成降序", "1", "-1"),
            ("flow", "实验流程", "给我一个交互流程图", "把节点间距调整到 1.4", "1", "1.4"),
            ("tree", "知识层级", "给我一个单根层级图", "把节点间距改为 1.25", "1", "1.25"),
            ("chart", "季度对比", "给我一个交互柱状图", "把纵轴缩放调整到 0.75", "1", "0.75"),
            ("custom", "扩展画布", "自定义交互图示，画相位花环", "把 a 改成 6", "4", "6"),
        ]
        await step("为每个案例分别建立新的本地对话") {
            try await page("""
                window.figure = () => [...document.querySelectorAll('figure[data-figure-id]')].at(-1);
                window.board = () => figure()?.querySelector('.figure-body');
                window.prepareChart = async (title, content, kind) => {
                  if (!$('[aria-label="区域名称"]')) await press('＋ 新建');
                  fill(await until(() => $('[aria-label="区域名称"]')), title);
                  await press('创建区域');
                  await until(() => $('.breadcrumbs .current').textContent === title);
                  await until(() => !figure());
                  await send(content); await answered(1);
                  await until(board); board().scrollIntoView({block:'center'});
                  await until(() => board()?.dataset.ready === 'true' || board()?.querySelector('[role="alert"]'));
                  const status = board().querySelector('[role="alert"]');
                  if (status) throw Error(status.textContent);
                  if (board().dataset.kind !== kind) throw Error('类型不符');
                  if (!figure().previousElementSibling.matches('.markdown') || !figure().nextElementSibling.matches('.markdown'))
                    throw Error('未嵌在正文中');
                  window.initialFigureId = figure().dataset.figureId;
                };
                window.field = () => {
                  const options = board().querySelectorAll('.figure-option input[type="number"],.figure-option select');
                  return options[['solar','neural'].includes(board().dataset.kind) ? 1 : 0];
                };
                window.positionOfFigure = () => board().querySelector('[aria-label="演示进度"]').value;
                """)
        }
        for (kind, title, question, follow, initial, target) in samples {
            await step("\(title) · 内嵌、单步与全屏操作") {
                let renderer = try await page("""
                    await prepareChart('\(title)', '\(question)', '\(kind)');
                    await press('单步', board()); await until(() => positionOfFigure() === '1');
                    await press('全屏查看', board()); await until(() => $('dialog.figure-sheet[open]'));
                    await press('播放', board()); await until(() => byText('暂停', board()));
                    await new Promise(done => setTimeout(done, 700));
                    await press('暂停', board());
                    await press('放大', board());
                    const { renderer, firstMs, readyMs, submittedMs, firstRenderer } = board().dataset;
                    if (!renderer || !firstRenderer || !(Number(firstMs) >= Number(submittedMs) && Number(readyMs) >= Number(submittedMs))) throw Error('首帧统计缺失');
                    return renderer + ' · 首帧 ' + firstRenderer + ' · 可交互 ' + readyMs + ' ms · 双帧 ' + firstMs + ' ms';
                    """) as? String ?? ""
                print("  \(title) 使用 \(renderer)")
                expect(!renderer.isEmpty, "已绘制")
                try await shot("全屏-" + kind)
                try await page("""
                    await press('重置', board()); await until(() => positionOfFigure() === '0');
                    await press('单步', board()); await until(() => positionOfFigure() === '1');
                    await press('退出全屏', board()); await until(() => !$('dialog.figure-sheet'));
                    await until(() => positionOfFigure() === '1' && field()?.value === '\(initial)');
                    board().scrollIntoView({block:'center'});
                    """)
                try await shot("内嵌-" + kind)
            }
            await step("\(title) · 保存、针对图示追问与导出") {
                let file = folder.appendingPathComponent(kind + ".html")
                var problem = "", proposed = ""
                main.exportFailure = { title, detail in problem = title + detail }
                main.chooseWhereToSave = { name, save in proposed = name; save(file) }
                try await page("""
                    await press('保存版本', board()); await until(() => figure().dataset.version === '2');
                    await press('问这张图', board()); await until(() => $('.figure-attachment'));
                    await send('\(follow)'); await answered(2);
                    await until(() => figure()?.dataset.version === '3' && field()?.value === '\(target)');
                    if (figure().dataset.figureId !== initialFigureId || positionOfFigure() !== '1') throw Error('追问丢失图示现场');
                    board().scrollIntoView({block:'center'});
                    await until(() => board()?.dataset.ready === 'true');
                    await press('导出交互图', board());
                    """)
                try await wait("外壳导出交互图", until: { !proposed.isEmpty || !problem.isEmpty })
                expect(problem.isEmpty && proposed.hasSuffix(".html"), "导出位置 \(problem)")
                let html = try String(contentsOf: file, encoding: .utf8)
                expect(html.contains("Content-Security-Policy") && html.contains("sha256-"), "文件使用本地脚本白名单")
                expect(!html.contains(question) && !html.contains("messageHandlers"), "不含问题或原生桥接")
                try await shot("追问-" + kind)
            }
            await step("\(title) · 版本对比并恢复") {
                try await page("""
                    await press('版本对比', board()); await until(() => $('.figure-history td.changed'));
                    $('.figure-history').scrollIntoView({block:'center'});
                    await until(() => $('.figure-history .figure-body')?.dataset.ready === 'true');
                    """)
                try await shot("对比-" + kind)
                try await page("""
                    await press('恢复这个版本', board());
                    await until(() => figure()?.dataset.version === '4' && field()?.value === '\(initial)');
                    if (problems.length) throw Error(problems.join(' '));
                    """)
            }
        }
        await step("重开后从本地恢复最后一张图") {
            main.load()
            try await opened()
            try await page("""
                await until(() => $('figure[data-version="4"]'));
                const graph = [...document.querySelectorAll('figure[data-version="4"]')].at(-1);
                graph.scrollIntoView({block:'center'});
                await until(() => !!graph.querySelector('[data-kind="custom"][data-ready="true"]'));
                if (problems.length) throw Error(problems.join(' '));
                """)
            try await shot("重新打开交互图")
        }
    }
}
