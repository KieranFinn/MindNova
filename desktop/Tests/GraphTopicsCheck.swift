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
                const topic = '优化算法实验', peer = '自适应步长实验', group = '优化步长与损失曲线';
                const original = $('.region-row.active')?.dataset.flip;
                const selected = $('.tree-row.active')?.dataset.testid;
                const regions = (await read('regions')).regions;
                check(original && selected && !$('.streaming,dialog[open]'), '缺少原区域、节点，或有进行中的操作');
                check(!regions.some(r => r.name === topic), '验收用的区域名已存在');
                const graph = () => $('.graph-section');
                const panel = () => $('.relations:not(.leaving)');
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
                const pick = async (selector, value) => {
                  const field = await until(() => {
                    const select = $(selector);
                    return select && !select.disabled && [...select.options].some(o => o.value === value) && select;
                  });
                  field.value = value;
                  field.dispatchEvent(new Event('change', {bubbles: true}));
                };
                const view = async name => {
                  await hit(name, graph);
                  await until(() => byText(name, graph())?.getAttribute('aria-pressed') === 'true');
                };
                const state = window.graphTopics = {
                  original, selected, topic, peer, group, read, hit, current, panel, graph, modal, pick, view, check,
                  ids: regions.map(r => r.id).sort(), faults: problems.length
                };
                if (!$('[aria-label="区域名称"]')) await hit('＋ 新建');
                fill(await until(() => $('[aria-label="区域名称"]')), topic);
                await hit('创建区域');
                await until(() => current() === topic && $('.region-row.active')?.dataset.flip !== original);
                state.id = $('.region-row.active').dataset.flip;
                state.get = suffix => read('regions/' + state.id + '/' + suffix);
                const question = '梯度下降如何使用损失曲线选择步长，避免反复越过最低点？';
                await send(question); await answered(1);
                await hit('添加同级起点', graph);
                fill(await until(() => $('[aria-label="同级主题"]')), peer);
                await hit('创建起点');
                await until(() => current() === peer && !$('.message.user'));
                await send(question); await answered(1);
                const nodes = await state.get('nodes');
                check(nodes.length === 2 && nodes.every(n => !n.parentId && !n.virtual && n.rounds === 1),
                      '加同级后应有两个各聊过一轮的正式起点');
                state.parent = nodes.find(n => n.title === topic).id;
                state.child = nodes.find(n => n.title === peer).id;
                state.before = JSON.stringify(nodes);
                state.layout = JSON.stringify(await state.get('layout'));
                state.events = JSON.stringify(await state.get('timeline'));
                """)
            try await shot("主题-同级起点")
        }

        await step("查找双方原话，忽略后恢复，核对偏好不改变演化记录") {
            try await page("""
                const {graph, panel, hit, check, get, events} = graphTopics;
                await hit('寻找联系', graph);
                await until(() => panel()?.querySelectorAll('.relation-quote').length === 2);
                check(panel().innerText.includes('损失曲线') && !(await get('relations')).length, '候选不应成为正式关系');
                await hit('忽略本条', panel);
                await until(() => panel()?.innerText.includes('已忽略这组原话'));
                check((await get('relations/dismissals')).length === 1, '忽略偏好没有保存');
                await hit('已忽略', panel);
                await until(() => panel()?.querySelectorAll('.relation-quote').length === 2);
                """)
            try await shot("主题-已忽略的原话")
            try await page("""
                const {hit, panel, get, events, check} = graphTopics;
                await hit('恢复线索', panel);
                await until(() => panel()?.innerText.includes('已恢复'));
                check(!(await get('relations/dismissals')).length, '忽略偏好没有撤销');
                check(JSON.stringify(await get('timeline')) === events, '预览、忽略和恢复不应记入演化');
                await hit('线索', panel);
                await until(() => panel()?.querySelectorAll('.relation-quote').length === 2);
                """)
        }

        await step("保留包含联系，跳到另一侧的准确原话，再返回出发节点") {
            try await page("""
                const {topic, peer, current, hit, panel, pick, parent, child, get, check} = graphTopics;
                await hit('标注联系', panel);
                await pick('.relations .relation-form select', 'hierarchy');
                await hit('交换方向', panel);
                await until(() => panel().querySelector('.relation-direction > div')?.textContent.includes(topic));
                fill(panel().querySelector('textarea'), '自适应步长是优化算法实验中的一种方法。');
                await hit('保留联系', panel);
                await until(() => panel()?.innerText.includes('已保留联系'));
                const saved = await get('relations'), edge = saved[0];
                check(saved.length === 1 && edge.kind === 'hierarchy' && edge.status === 'active' &&
                  edge.fromId === parent && edge.toId === child, '包含方向、类型或确认状态不符');
                graphTopics.edge = edge.id;
                const proof = await until(() => [...panel().querySelectorAll('.relation-quote')]
                  .find(b => b.textContent.includes(topic)));
                proof.click();
                await until(() => current() === topic && $('.message.user.highlighted'));
                check($('.message.user.highlighted').dataset.messageId === edge.evidence.from[0].messageId,
                      '定位到的消息与保存的出处不同');
                if (window.Highlight && CSS.highlights) {
                  await until(() => CSS.highlights.get('evidence')?.size === 1);
                  check([...CSS.highlights.get('evidence')][0].toString().includes('损失曲线'), '标出的不是原句');
                }
                """)
            try await shot("主题-保留并定位")
            try await page("""
                const {peer, current, panel, hit} = graphTopics;
                await hit('关闭寻找联系', panel);
                await until(() => current() === peer && !$('.relations'));
                """)
        }

        await step("按问答预览主题分组，检查两端依据，再自行命名并采用") {
            try await page("""
                const {group, view, hit, graph, modal, get, check} = graphTopics;
                await view('知识层级');
                await hit('管理分组', graph);
                await hit('根据问答自动分组', modal);
                await hit('预览分组', modal);
                await until(() => modal()?.innerText.includes('1 个候选组'));
                const proof = await until(() => modal()?.querySelector('.group-proof summary'));
                proof.click();
                await until(() => modal().querySelector('.group-proof[open]'));
                check((modal().querySelector('.group-proof').innerText.match(/损失曲线/g) || []).length >= 2,
                      '分组依据不足两条');
                check(!(await get('views/hierarchy')).groups.length, '预览不能提前保存');
                fill(modal().querySelector('[aria-label="第1组名称"]'), group);
                """)
            try await shot("主题-自动分组依据")
            try await page("""
                const {group, hit, graph, modal, get, check, parent, child} = graphTopics;
                await hit('采用分组', modal);
                await until(() => !modal() && graph().querySelector('.topic-group')?.textContent.includes(group));
                const groups = (await get('views/hierarchy')).groups;
                check(groups.length === 1 && groups[0].name === group && groups[0].refs[parent] && groups[0].refs[child],
                      '已采用的主题组缺少名称或问答出处');
                """)
        }

        await step("拦住会拆散主题组的分类，取消后主动解散，原节点和联系仍在") {
            try await page("""
                const {hit, get, modal, graph, check} = graphTopics;
                const before = JSON.stringify(await get('views/hierarchy'));
                await hit('生成分类树', graph);
                await until(() => modal()?.innerText.includes('1 条主线'));
                await hit('采用分类树', modal);
                await until(() => modal()?.innerText.includes('下级主题会随上级一起分组'));
                check(before === JSON.stringify(await get('views/hierarchy')), '分类冲突时不应改动已保存分组');
                """)
            try await shot("主题-阻止拆散分组")
            try await page("""
                const {hit, get, modal, graph, check, group, edge} = graphTopics;
                await hit('取消', modal);
                await until(() => !$('dialog'));
                graph().querySelector('.topic-group').click();
                await until(() => modal()?.querySelector('[data-modal-focus]')?.value === group);
                await hit('解散这个组', modal);
                await hit('确认解散', modal);
                await until(() => !$('dialog') && !graph().querySelector('.topic-group'));
                check(!(await get('views/hierarchy')).groups.length && (await get('nodes')).length === 2 &&
                  (await get('relations'))[0]?.id === edge, '解散分组只能影响主题组');
                """)
        }

        await step("预览分类树，独立成根后重新选父，确认只修改知识层级") {
            try await page("""
                const {peer, hit, graph, modal, pick, parent, child, edge, get, check} = graphTopics;
                await hit('生成分类树', graph);
                await until(() => modal()?.innerText.includes('1 条主线'));
                const selector = 'dialog[open] select[aria-label="' + peer + '的上位主题"]';
                await pick(selector, 'root');
                await until(() => modal()?.innerText.includes('0 条主线'));
                check(!(await get('views/hierarchy')).primary.length, '预览时不应保存上位关系');
                await pick(selector, parent);
                await until(() => modal()?.innerText.includes('1 条主线'));
                await hit('采用分类树', modal);
                await until(() => !modal() && byText('分类线', graph()));
                const tree = await get('views/hierarchy');
                check(tree.primary.length === 1 && tree.primary[0].id === edge &&
                  tree.primary[0].parent === parent && tree.primary[0].child === child && tree.pinned[child] === parent,
                  '固定的上位关系与原来的包含联系不符');
                await until(() => graph().querySelector('.react-flow__edge'));
                """)
            try await shot("主题-固定上位关系")
        }

        await step("关系网按模板筛选，还原后仍指向原来的包含关系") {
            try await page("""
                const {view, graph, pick, check, get, edge} = graphTopics;
                await view('关系网');
                const wire = () => graph().querySelector('.network-wire')?.textContent.includes('包含');
                await until(wire);
                const template = 'select[aria-label="关系网模板"]';
                await pick(template, 'study');
                await until(() => graph().querySelector('.view-summary')?.textContent.includes('暂无联系') &&
                  !graph().querySelector('.view-saving'));
                check((await get('views/network')).template === 'study', '学习模板没有保存');
                await pick(template, 'all');
                await until(() => wire() && !graph().querySelector('.view-saving'));
                check((await get('views/network')).template === 'all', '没有还原全部联系');
                const items = await get('relations');
                check(items.length === 1 && items[0].id === edge && items[0].version === 1, '切换模板不应修订原关系');
                """)
            try await shot("主题-关系网")
        }

        await step("按历史逐帧回看关系、主题组、分类树与模板，实际分支和坐标不变") {
            try await page("""
                const {get, graph, hit, check, modal, group} = graphTopics;
                const timeline = await get('timeline');
                const events = timeline.filter(s => ['relation_save','group','view_tree'].includes(s.kind));
                check(events.map(s => s.kind).join() === 'relation_save,group,group,view_tree,view_tree,view_tree'
                  && events.every(s => !s.inferred), '联系、分组、分类树或两次模板切换的记录不准确');
                graphTopics.after = JSON.stringify(timeline);
                await hit('回放', graph);
                const seek = async (title, last = false) => {
                  const element = await until(() => {
                    const buttons = [...document.querySelectorAll('.replay-steps button')].filter(b => b.textContent.includes(title));
                    return last ? buttons.at(-1) : buttons[0];
                  });
                  element.click();
                  await until(() => element.getAttribute('aria-current') === 'step');
                };
                await seek('包含联系');
                await seek('调整主题分组');
                await until(() => modal()?.querySelector('.topic-group')?.textContent.includes(group));
                graphTopics.seek = seek;
                """)
            try await shot("主题-回放分组")
            try await page("""
                const {seek, get, view, modal, hit, check, after, before, layout} = graphTopics;
                await seek('采用分类树');
                await seek('切换关系网模板', true);
                await hit('退出回放', modal);
                await until(() => !$('.replay'));
                await view('探索路径');
                await until(() => document.querySelectorAll('.graph-section .react-flow__node').length === 2);
                check(JSON.stringify(await get('timeline')) === after, '回放不能新增记录');
                check(JSON.stringify(await get('nodes')) === before && JSON.stringify(await get('layout')) === layout,
                      '联系、视图或回放改变了实际节点、层级或布局');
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
            await hit('删除区域 ' + topic, row);
            await until(() => modal()?.innerText.includes('确定删除「' + topic + '」'));
            await hit('确认删除', modal);
            await until(() => !row() && !modal());
            const active = () => $('.region-row.active')?.dataset.flip;
            if (active() !== original) {
              const old = [...document.querySelectorAll('.region-row')].find(r => r.dataset.flip === original);
              old.querySelector('.region-select').click();
            }
            await until(() => active() === original);
            const node = await until(() => [...document.querySelectorAll('.tree-row')].find(n => n.dataset.testid === selected));
            if (node.dataset.selected !== 'true') node.querySelector('.tree-select').click();
            await until(() => $('.tree-row.active')?.dataset.testid === selected && $('.breadcrumbs button.current'));
            await checkRemoval(read, ids, id);
            check(problems.length === faults, '原生界面异常：' + problems.slice(faults).join('；'));
            delete window.graphTopics;
            """)
    }
}
