import AppKit

/// 补测说明文字、离线模板的任务分配和从回答延伸分支。只对自检创建的临时数据动手。
extension AppCheck {
    func checkNativeExtras() async {
        guard failures == 0 else { return }
        let env = Edition.environment(ProcessInfo.processInfo.environment, serving: true)
        let scheme = "sqlite+aiosqlite:///"
        let connection = env["DATABASE_URL"] ?? ""
        let db = String(connection.dropFirst(scheme.count))
        let paths = [db, env["MODEL_SETTINGS_PATH"] ?? ""]
        // model.json 首次保存前还不存在。先解析已存在的目录，避免 /private/var 和 /var 的别名误判。
        let root = folder.resolvingSymlinksInPath().path
        guard connection.hasPrefix(scheme), paths.allSatisfy({ path in
            guard path.hasPrefix("/") else { return false }
            let file = URL(fileURLWithPath: path)
            return file.deletingLastPathComponent().resolvingSymlinksInPath().path == root
                && !["", ".", ".."].contains(file.lastPathComponent)
                && (try? FileManager.default.destinationOfSymbolicLink(atPath: path)) == nil
        }) else { return expect(false, "额外检查只能使用临时库和临时模型设置") }

        await step("单独打开演练区域，关闭说明文字仍会提示离线状态和删除影响") {
            try await page(nativeExtraSetup)
            try await page("""
                const {mode, modal, check, topic, id} = nativeExtras;
                await mode('永不');
                await until(() => !$('[data-hint]') && box()?.placeholder === '输入一个问题');
                check(document.body.innerText.includes('现在是离线演示，回答只是占位内容。'), '隐藏说明后丢了离线提示');
                await requestRegionDeletion(id, topic);
                await until(() => modal()?.innerText.includes('都会删除'));
                check(modal().innerText.includes('确定删除「' + topic + '」') && !$('[data-hint]'), '删除说明不准确');
                """)
            try await shot("说明-永不仍提示删除风险")
            try await page("""
                const {hit, modal, title, topic} = nativeExtras;
                await hit('取消', modal); await until(() => !modal() && title() === topic);
                """)
        }
        await step("一直显示时切换学习记录和图谱均可见图谱说明，切回仅初次显示后不再重复") {
            try await page("""
                const {mode, hit, check, seen} = nativeExtras;
                await mode('一直');
                await until(() => $('[data-hint="talk.first"]') && box()?.placeholder.includes('Shift + Enter'));
                for (let i = 0; i < 2; i++) {
                  await hit('学习记录');
                  await until(() => $('.knowledge-changes'));
                  await hit('图谱');
                  await until(() => $('[data-hint="graph.moves"]'));
                }
                await until(() => seen('talk.first') && seen('graph.moves'));
                check($('[data-hint="talk.first"]'), '看过的说明不能在当前画面中途消失');
                """)
            try await shot("说明-一直显示")
            try await page("""
                const {mode, hit, graph} = nativeExtras;
                await mode('仅初次显示');
                await until(() => !$('[data-hint="talk.first"]') && !$('[data-hint="graph.moves"]'));
                await hit('学习记录');
                await until(() => $('.knowledge-changes'));
                await hit('图谱'); await until(graph);
                """)
        }
        await step("重置后当前图谱恢复说明，再次打开时不再打扰") {
            try await page("""
                const {settings, hit, modal, seen} = nativeExtras;
                await settings();
                await hit('重新显示初次说明', modal);
                await until(() => !seen('graph.moves'));
                await hit('关闭设置', modal); await until(() => !modal());
                await until(() => $('[data-hint="talk.first"]') && $('[data-hint="graph.moves"]'));
                await until(() => seen('graph.moves'));
                """)
            try await shot("说明-重新显示初次说明")
            try await page("""
                const {hit} = nativeExtras;
                await hit('学习记录'); await until(() => $('.knowledge-changes'));
                await hit('图谱'); await until(nativeExtras.graph);
                await until(() => !$('[data-hint="graph.moves"]'));
                """)
        }
        await step("只复制离线演示模板，不添加服务地址或密钥") {
            try await page("""
                const s = nativeExtras, {profiles, hit, modal, check, load, status} = s;
                await profiles();
                const card = await until(() => $('.profile-card'));
                check(card.innerText.includes('离线演示') && card.innerText.includes('当前对话') &&
                  byText('删除', card)?.disabled, '应只显示默认的离线模板');
                await hit('复制', () => card);
                const name = await until(() => $('.profile-editor .profile-columns input'));
                check($('.profile-editor select').value === 'fake' && !$('.profile-editor input[type="password"]'),
                  '复制离线模板时不应进入联网设置');
                fill(name, s.copyName);
                await hit('保存模板', modal); await status('模板已保存');
                const result = await load();
                const copy = result.profiles.find(p => p.name === s.copyName);
                check(copy && result.profiles.length === 2 && result.defaultId === s.defaultId &&
                  !Object.keys(result.tasks).length, '新增模板不应切换默认模型或任务');
                s.copyId = copy.id;
                """)
            try await shot("模板-离线副本")
        }
        await step("只把摘要和追问交给副本，默认对话不变，向量不能误选离线对话") {
            try await page("""
                const s = nativeExtras, {tasks, field, assign, check} = s;
                await tasks();
                check(field('默认模型').value === s.defaultId && !field('对话').value, '对话没有跟随原来的默认模型');
                check(field('向量').options.length === 1 && !field('向量').value, '离线模板不支持向量');
                s.originalIntent = field('意图识别').value;
                assign('早期对话摘要', s.copyId); assign('追问', s.copyId);
                const before = await s.load();
                check(!Object.keys(before.tasks).length, '没有点保存就写入了任务分配');
                """)
            try await shot("模板-任务分配")
            try await page("""
                const s = nativeExtras, {saveTasks, check, load, copyCard, hit, modal} = s;
                await saveTasks();
                const after = await load(), keys = Object.keys(after.tasks).sort();
                check(keys.join() === 'followUps,summary' && keys.every(k => after.tasks[k] === s.copyId) &&
                  after.defaultId === s.defaultId && byText('删除', copyCard())?.disabled, '任务范围不对或可以删除在用模板');
                await hit('关闭设置', modal); await until(() => !modal());
                const active = await s.read('settings/model?includeVersion=true');
                check(active.provider === 'fake' && !active.keyOrigins.length &&
                  active.taskModels?.followUps?.profileName === s.copyName && active.taskModels?.summary?.profileName === s.copyName,
                  '当前对话与任务设置不一致');
                """)
        }
        await step("重新打开设置核对分配，解除引用后才能删除副本，恢复单一离线模板") {
            try await page("""
                const s = nativeExtras, {profiles, tasks, field, check} = s;
                await profiles(); await tasks();
                check(field('早期对话摘要').value === s.copyId && field('追问').value === s.copyId &&
                  !field('融合').value && !field('静态图示').value && field('意图识别').value === s.originalIntent, '重新打开时任务分配丢失或影响了其他任务');
                await s.undoTemplate();
                """)
            try await shot("模板-恢复单一离线模型")
            try await page("await nativeExtras.close()")
        }
        await step("从两个同级起点选择延伸，交换方向后明确选择较早的来源回答和参考原话") {
            try await page("""
                const s = nativeExtras, {hit, graph, title, check, modal, topic, peer, idea, get} = s;
                await send('步长太大会来回震荡吗'); await answered(1);
                s.fork = $('.message.assistant').dataset.messageId;
                await send('后来才提到的损失曲线'); await answered(2);
                await hit('新思路');
                fill(await until(() => $('[aria-label="思路名称"]')), peer);
                await hit('开始对话');
                await until(() => title() === peer && !$('.message.user'));
                await send(idea); await answered(1);
                const nodes = await get('nodes');
                s.parent = nodes.find(n => n.title === topic).id;
                s.reference = nodes.find(n => n.title === peer).id;
                s.before = JSON.stringify(await get('timeline'));
                await hit('⋎ 融合', graph);
                const radio = await until(() => modal()?.querySelector('input[name="partner"]'));
                check(radio.closest('label').innerText.includes(topic) && byText('延伸', modal()).disabled,
                  '没有选择来源前不应允许延伸');
                radio.click(); await hit('延伸', modal);
                const direction = (target, source) => modal()?.textContent.includes('从「' + target + '」的一条回答继续，参考「' + source + '」');
                const available = () => modal()?.querySelector('input[name="idea"]');
                await until(() => direction(topic, peer) && available());
                await hit('交换方向', modal);
                await until(() => direction(peer, topic) && available());
                await hit('交换方向', modal);
                await until(() => direction(topic, peer) && available() && modal().querySelectorAll('input[name="answer"]').length === 2);
                const first = modal().querySelector('input[name="answer"]');
                check(!first.checked && first.closest('label').innerText.includes('步长太大') && byText('建立分支', modal()).disabled,
                  '默认回答或首问草稿不正确');
                first.click();
                const option = [...modal().querySelectorAll('input[name="idea"]')].find(n => n.closest('label').textContent.includes(idea));
                option.click();
                const input = await until(() => $('.merge-draft textarea')?.value.startsWith('> ' + idea) && $('.merge-draft textarea'));
                s.draft = input.value + '如何区分步长太大和样本太少？';
                fill(input, s.draft);
                check(first.checked && JSON.stringify(await get('timeline')) === s.before && (await get('nodes')).length === 2,
                  '选择延伸方向或改写草稿时不应提前创建分支');
                """)
            try await shot("延伸-原话与草稿")
        }
        await step("确认延伸只建一个分支，保留改写的首问而不发送，核对实际存储的两条来源") {
            try await page("""
                const s = nativeExtras, {hit, modal, check, title, get, peer, idea} = s;
                await hit('建立分支', modal);
                await until(() => !modal() && title() === idea && box()?.value === s.draft);
                await until(() => $('.react-flow__edge.related') && byText('参考了「' + peer + '」↗'));
                await until(async () => (await get('nodes')).length === 3);
                const nodes = await get('nodes'), child = nodes.find(n => n.parentId === s.parent);
                check(child && child.sources.length === 2 && !child.rounds && !nodes.some(n => n.lockedBy),
                  '延伸不应冻结原节点或代发消息');
                s.child = child.id;
                const from = child.sources.find(src => src.kind === 'branch');
                const related = child.sources.find(src => src.kind === 'related');
                check(from?.sourceId === s.parent && from.through === s.fork &&
                  related?.sourceId === s.reference && related.through === null,
                  '来源必须定位到所选回答，参考线不应额外继承对话');
                const events = (await get('timeline')).slice(JSON.parse(s.before).length), event = events[0];
                check(events.length === 1 && event.kind === 'extend' && event.nodeId === child.id &&
                  event.data.parent === s.parent && event.data.fork === s.fork && event.data.reference === s.reference,
                  '延伸的历史记录与实际来源不符');
                check(!$('.message,.streaming') && !(await s.messages()).length, '草稿被自动发出了');
                """)
            try await shot("延伸-等待本人发送")
        }
        await step("分别回到参考节点和来源回答，原回答准确高亮，往返后草稿仍可编辑") {
            try await page("""
                const s = nativeExtras, {hit, title, check, peer, topic} = s;
                const back = async () => {
                  const row = await until(() => $('[data-testid="tree-node-' + s.child + '"] .tree-select'));
                  row.click(); await until(() => title() === s.idea && box()?.value === s.draft);
                };
                await hit('参考了「' + peer + '」↗');
                await until(() => title() === peer && $('.message.user')?.textContent.includes(s.idea));
                await back();
                await hit('回到来源回答 ↑');
                await until(() => title() === topic && $('.message.highlighted')?.dataset.messageId === s.fork);
                check($('.message.highlighted').textContent.includes('步长太大'), '定位到了别的回答');
                """)
            try await shot("延伸-精确定位来源")
            try await page("""
                const s = nativeExtras;
                $('[data-testid="tree-node-' + s.child + '"] .tree-select').click();
                await until(() => s.title() === s.idea && box()?.value === s.draft);
                fill(box(), s.draft + '先只比较第一轮。');
                s.check(!box().disabled && !(await s.messages()).length, '回到草稿时不应锁定或发出提问');
                """)
        }
        if failures > 0 { try? await cleanNativeExtras(); return }
        await step("删除延伸演练主题，核对模板、说明档位、初始节点和原布局") {
            try await cleanNativeExtras()
            try await shot("延伸-回到原区域")
        }
    }

    private var nativeExtraSetup: String {
        """
        const check = (ok, why) => { if (!ok) throw Error(why); };
        const read = async path => {
          const response = await fetch('/api/v1/' + path);
          check(response.ok, path + ' 返回 ' + response.status);
          return response.json();
        };
        const load = async () => {
          const state = await read('settings/model-profiles');
          check(!state.locked && state.profiles.every(p => p.provider === 'fake' && !p.hasKey),
            '只能在隔离的离线设置中检查模板');
          return state;
        };
        const base = await load(), areas = (await read('regions')).regions;
        const original = $('.region-row.active')?.dataset.flip, selected = $('.tree-row.active')?.dataset.testid;
        const topic = '学习率与震荡', peer = '小批量训练', idea = '样本太少梯度噪声会变大吗', copyName = '阅读练习专用';
        const graph = () => $('.graph-section'), modal = () => $('dialog[open]:not(.leaving)');
        const title = () => $('.breadcrumbs button.current')?.textContent.trim();
        const region = id => [...document.querySelectorAll('.region-row')].find(r => r.dataset.flip === id);
        check(base.profiles.length === 1 && base.profiles[0].name !== copyName && !Object.keys(base.tasks).length,
          '演练前应只有原始离线模板且无任务覆盖');
        check(original && selected && !modal() && !$('.streaming') && !areas.some(r => r.name === topic), '未找到空闲的测试场景');
        const hit = async (name, where = () => document) => {
          const button = await until(() => {
            const scope = where(), item = scope && byText(name, scope);
            return item && !item.disabled && item;
          });
          button.scrollIntoView({block: 'nearest'}); button.click();
        };
        const hints = () => JSON.parse(localStorage.getItem('mindnova_hints') || '{"mode":"first","seen":{}}');
        const seen = key => !!hints().seen[key];
        const settingsPage = async key => {
          (await until(() => modal()?.querySelector('nav [data-page="' + (key === 'tasks' ? 'model' : key) + '"]'))).click();
          if (key === 'tasks') (await until(() => modal()?.querySelector('[data-tab="tasks"]'))).click();
        };
        const templates = async () => (await until(() => modal()?.querySelector('.model-heading button'))).click();
        const settings = async () => {
          (await until(() => $('.settings-button'))).click();
          await until(() => modal()?.querySelector('.settings-menu'));
          await settingsPage('appearance');
          await until(() => modal()?.querySelector('input[name="hints"]'));
        };
        const mode = async name => {
          await settings(); await hit(name, modal);
          await until(() => byText(name, modal())?.querySelector('input')?.checked);
          await hit('关闭设置', modal); await until(() => !modal());
        };
        const profiles = async () => {
          (await until(() => $('.settings-button'))).click();
          await templates();
          await until(() => modal()?.querySelector('.profile-card'));
        };
        const close = async () => {
          if (!modal()) return;
          modal().dispatchEvent(new Event('cancel', {cancelable: true}));
          await until(() => !modal());
        };
        const status = text => until(() => $('.profile-manager [role="status"]')?.textContent.includes(text));
        const field = key => [...document.querySelectorAll('.task-row select')]
          .find(select => select.getAttribute('aria-label') === key && select.getClientRects().length);
        const tasks = async () => { await settingsPage('tasks'); await until(() => field('对话')); };
        const assign = (key, value) => {
          const input = field(key);
          check(input && [...input.options].some(o => o.value === value && !o.disabled), '没有可用的' + key + '模板');
          input.value = value;
          input.dispatchEvent(new Event('change', {bubbles: true}));
        };
        const saveTasks = async () => {
          await hit('保存分配', modal); await status('任务分配已保存');
          await settingsPage('model'); await templates();
          await until(() => modal()?.querySelector('.profile-card')?.getClientRects().length);
        };
        const copyCard = () => [...document.querySelectorAll('.profile-card')].find(c => c.getAttribute('aria-label') === copyName);
        const undoTemplate = async () => {
          const state = await load(), copy = state.profiles.find(p => p.name === copyName);
          check(copy && copy.id !== base.defaultId && (!s.copyId || copy.id === s.copyId), '拒绝删除非测试模板');
          if (Object.keys(state.tasks).length) {
            await tasks();
            assign('早期对话摘要', ''); assign('追问', '');
            await saveTasks();
          }
          await hit('删除', copyCard);
          await until(() => modal()?.innerText.includes('删除「' + copyName + '」'));
          await hit('确认删除', modal); await status('模板已删除');
          await verify();
        };
        const verify = async () => {
          const restored = await load(), model = await read('settings/model?includeVersion=true');
          check(restored.defaultId === base.defaultId && restored.profiles.length === 1 &&
            restored.profiles[0].id === base.defaultId && !Object.keys(restored.tasks).length &&
            model.provider === 'fake' && !model.keyOrigins.length && !Object.keys(model.taskModels || {}).length,
            '没有恢复到原始离线模型设置');
        };
        const s = window.nativeExtras = {
          original, selected, topic, peer, idea, copyName, check, hit, read, load, graph, modal, title, region,
          seen, hints, mode, settings, profiles, status, field, tasks, assign, saveTasks, copyCard, undoTemplate, verify, close,
          row: () => region(s.id), get: path => read('regions/' + s.id + '/' + path),
          messages: () => read('nodes/' + s.child + '/messages'), startMode: hints().mode,
          ids: areas.map(r => r.id).sort(), defaultId: base.defaultId, faults: problems.length,
          layout: JSON.stringify(await read('regions/' + original + '/layout'))
        };
        fill(await regionInput(), topic); await hit('创建区域');
        await until(() => title() === topic && $('.region-row.active')?.dataset.flip !== original);
        s.id = $('.region-row.active').dataset.flip;
        check(!s.ids.includes(s.id), '演练需要独立区域');
        await until(async () => (await read('regions')).regions.some(r => r.id === s.id && r.name === topic));
        """
    }

    private func cleanNativeExtras() async throws {
        try await page("""
            if (!window.nativeExtras) return;
            const s = nativeExtras, {check, close, modal, hit, topic, read, row, original, selected} = s;
            await close();
            if ((await s.load()).profiles.some(p => p.name === s.copyName)) {
              await s.profiles(); await s.undoTemplate(); await close();
            }
            await s.verify();
            if (s.hints().mode !== s.startMode) {
              await s.mode({first: '仅初次显示', always: '一直', never: '永不'}[s.startMode]);
            }
            check(s.hints().mode === s.startMode, '未恢复原说明档位');
            const area = (await read('regions')).regions.find(r => r.id === s.id);
            check(!s.ids.includes(s.id) && area?.name === topic, '不删除非测试区域');
            await requestRegionDeletion(s.id, topic);
            await until(() => modal()?.textContent.includes('确定删除「' + topic + '」'));
            await hit('确认删除', modal);
            await until(() => !row() && !modal());
            await pickRegion(original);
            const node = await until(() => [...document.querySelectorAll('.tree-row')].find(n => n.dataset.testid === selected));
            if (node.dataset.selected !== 'true') node.querySelector('.tree-select').click();
            await until(() => $('.tree-row.active')?.dataset.testid === selected && s.title());
            await checkRemoval(read, s.ids, s.id);
            check(JSON.stringify(await read('regions/' + original + '/layout')) === s.layout, '原区域位置发生变化');
            check(problems.length === s.faults, '操作过程有异常：' + problems.slice(s.faults).join('；'));
            delete window.nativeExtras;
            """)
    }
}
