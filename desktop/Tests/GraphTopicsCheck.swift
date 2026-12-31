import AppKit

/// 需要处于空闲的研究区域，使用测试库和离线模型。所有写入和跳转都走实际界面。
extension AppCheck {
    func checkGraphTopics() async {
        guard failures == 0 else { return }
        let env = Edition.environment(ProcessInfo.processInfo.environment, serving: true)
        let scheme = "sqlite+aiosqlite:///"
        let path = env["DATABASE_URL"] ?? ""
        let db = URL(fileURLWithPath: String(path.dropFirst(scheme.count))).resolvingSymlinksInPath()
        guard path.hasPrefix(scheme), db.path.hasPrefix(folder.resolvingSymlinksInPath().path + "/") else {
            return expect(false, "图谱检查只在独立的临时库中运行")
        }

        await step("独立研究区域里加同级起点，分别完成一轮问答") {
            try await page("""
                const read = async path => {
                  const response = await fetch('/api/v1/' + path);
                  if (!response.ok) throw Error(path + ' 返回 ' + response.status);
                  return response.json();
                };
                if ((await read('settings/model')).provider !== 'fake') throw Error('图谱检查须使用离线模型');
                const check = (ok, why) => { if (!ok) throw Error(why); };
                const topic = '优化算法实验', peer = '自适应步长实验';
                const original = $('.region-row.active')?.dataset.flip;
                const selected = $('.tree-row.active')?.dataset.testid;
                const regions = (await read('regions')).regions;
                check(original && selected && !$('.streaming,dialog[open]'), '缺少原区域、节点，或有进行中的操作');
                check(!regions.some(r => r.name === topic), '验收用的区域名已存在');
                const graph = () => $('.graph-section');
                const modal = () => $('dialog[open]');
                const current = () => $('.breadcrumbs button.current')?.textContent.trim();
                const hit = async (name, parent) => {
                  const target = await until(() => {
                    const scope = parent ? parent() : document;
                    const button = scope && byText(name, scope);
                    return button && !button.disabled && button;
                  });
                  target.scrollIntoView({block: 'nearest'});
                  target.click();
                };
                const state = window.graphTopics = {
                  original, selected, topic, peer, read, hit, current, graph, modal, check,
                  ids: regions.map(r => r.id).sort(), faults: problems.length
                };
                fill(await regionInput(), topic);
                await hit('创建区域');
                await until(() => current() === topic && $('.region-row.active')?.dataset.flip !== original);
                state.id = $('.region-row.active').dataset.flip;
                state.get = suffix => read('regions/' + state.id + '/' + suffix);
                const question = '梯度下降如何使用损失曲线选择步长，避免反复越过最低点？';
                await send(question); await answered(1);
                await hit('新思路');
                fill(await until(() => $('[aria-label="思路名称"]')), peer);
                await hit('开始对话');
                await until(() => current() === peer && !$('.message.user'));
                await send(question); await answered(1);
                const nodes = await state.get('nodes');
                check(nodes.length === 2 && nodes.every(n => !n.parentId && !n.virtual && n.rounds === 1),
                      '加同级后应有两个各聊过一轮的正式起点');
                state.before = JSON.stringify(nodes);
                state.events = JSON.stringify(await state.get('timeline'));
                """)
            try await shot("主题-同级起点")
        }

        await step("图谱只显示一行工具，切换布局保留同级起点与当前对话") {
            try await page("""
                const {graph, hit, check, current, peer, get, before, events} = graphTopics;
                const layouts = () => graph().querySelector('.star-switch');
                const selected = await until(() => layouts()?.querySelector('button[aria-pressed="true"]'));
                const initial = selected.textContent.trim();
                check(!graph().querySelector('.view-switch'), '不应再显示视图切换栏');
                check(!byText('寻找联系', graph()), '已停用的图谱操作仍在显示');
                for (const mode of [initial === '树状脉络' ? '环形星轨' : '树状脉络', initial]) {
                  await hit(mode, layouts);
                  await until(() => byText(mode, layouts())?.getAttribute('aria-pressed') === 'true' &&
                    graph().querySelectorAll('.graph-canvas .graph-node').length === 2);
                  check(current() === peer, '切换星图布局改变了当前对话');
                }
                check(JSON.stringify(await get('nodes')) === before, '布局切换不应改变原始节点');
                check(JSON.stringify(await get('timeline')) === events, '布局切换不应新增区域事件');
                """)
        }

        if failures == 0 {
            await step("只清理验收区域，返回原区域及原来正在看的节点") {
                try await cleanGraphTopics()
                try await shot("主题-返回原区域")
            }
        } else {
            // 失败时仍尝试恢复。删除动作始终按本次新建区域的编号和名称双重核对。
            try? await cleanGraphTopics()
        }
    }

    private func cleanGraphTopics() async throws {
        try await page("""
            if (!window.graphTopics) return;
            const {original, selected, topic, id, read, hit, modal, check, ids, faults} = graphTopics;
            if (!id || ids.includes(id)) throw Error('未找到独立验收区域');
            const area = (await read('regions')).regions.find(r => r.id === id);
            check(area?.name === topic, '待删区域名称不一致');
            if (modal()) {
              modal().dispatchEvent(new Event('cancel', {cancelable: true}));
              await until(() => !modal());
            }
            const row = () => [...document.querySelectorAll('.region-row')].find(r => r.dataset.flip === id);
            await requestRegionDeletion(id, topic);
            await until(() => modal()?.innerText.includes('确定删除「' + topic + '」'));
            await hit('确认删除', modal);
            await until(() => !row() && !modal());
            await pickRegion(original);
            const node = await until(() => [...document.querySelectorAll('.tree-row')].find(n => n.dataset.testid === selected));
            if (node.dataset.selected !== 'true') node.querySelector('.tree-select').click();
            await until(() => $('.tree-row.active')?.dataset.testid === selected && $('.breadcrumbs button.current'));
            await checkRemoval(read, ids, id);
            check(problems.length === faults, '原生界面异常：' + problems.slice(faults).join('；'));
            delete window.graphTopics;
            """)
    }
}
