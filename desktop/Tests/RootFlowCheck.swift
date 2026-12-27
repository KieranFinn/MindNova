import AppKit

/// 正式外壳和预览外壳都要走同一条补全与人工确认路径。前者在独立验收区运行，后者保留到备份后。
extension AppCheck {
    func checkSingleRoot() async {
        await step("单起点抽象，保留两个待探索的虚节点") {
            try await page("""
                fill($('[aria-label="区域名称"]'), '梯度下降');
                await press('创建区域'); await until(() => $('.breadcrumbs .current'));
                await press('抽象', $('.graph-section')); await press('开始抽象'); await press('采用抽象');
                await until(() => document.querySelectorAll('.react-flow__node.virtual').length === 2);
                """)
            try await shot("预览-两个候选")
            try await page("""
                await until(() => {
                  const area = $('.graph-canvas').getBoundingClientRect();
                  const cards = Array.from(document.querySelectorAll('.graph-canvas .react-flow__node'));
                  return cards.length === 4 && cards.every(card => {
                    const b = card.getBoundingClientRect();
                    return b.left >= area.left && b.right <= area.right && b.top >= area.top && b.bottom <= area.bottom;
                  });
                }, 1800);
                """)
        }
        await step("虚影用 Tab 与 Enter 补全，可修改，不代发") {
            try await page("""
                const candidate = await until(() => Array.from(document.querySelectorAll('.react-flow__node.virtual'))
                  .find(el => el.innerText.includes('牛顿法')));
                candidate.click();
                await until(() => box() && box().placeholder.includes('牛顿法'));
                const prompt = box().placeholder;
                if (box().value !== '') throw Error('预设问题不应写入草稿');
                if (byText('确认关联')) throw Error('提问前不能确认');
                for (const props of [
                  {key: 'Enter', isComposing: true}, {key: 'Tab', shiftKey: true}, {key: 'Enter', shiftKey: true}
                ]) {
                    box().dispatchEvent(new KeyboardEvent('keydown', {...props, bubbles: true, cancelable: true}));
                    await new Promise(r => setTimeout(r, 20));
                    if (box().value !== '' || $('.message.user')) throw Error('输入法或组合键误补全');
                }
                for (const key of ['Tab', 'Enter']) {
                    fill(box(), '');
                    box().dispatchEvent(new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true}));
                    box().dispatchEvent(new KeyboardEvent('keyup', {key, bubbles: true}));
                    await until(() => box().value === prompt);
                    box().dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', repeat:true, bubbles:true, cancelable:true}));
                    await new Promise(r => setTimeout(r, 60));
                    if ($('.message.user') || box().value !== prompt) throw Error('补全与长按不应发送');
                }
                fill(box(), prompt+' 请举一个二次函数的例子。');
                """)
            try await shot("预览-补全后改写")
        }
        await step("回答完成仍是虚节点，手动确认才建立正式关联") {
            try await page("""
                await press('发送'); await answered(1); await until(() => byText('确认关联'));
                if (document.querySelectorAll('.react-flow__node.virtual').length !== 2) throw Error('回答后不能自动转实');
                """)
            try await shot("预览-等待确认")
            try await page("""
                await press('确认关联');
                await until(() => document.querySelectorAll('.react-flow__node.virtual').length === 1);
                await until(() => $('.breadcrumbs').innerText.includes('优化方法'));
                await until(() => document.querySelectorAll('.react-flow__edge.virtual').length === 1);
                const id = $('.region-row.active').dataset.flip;
                const nodes = await until(async () => {
                  const response = await fetch('/api/v1/regions/' + id + '/nodes');
                  if (!response.ok) throw Error('采用后无法读取当前区域');
                  const all = await response.json();
                  return all.some(n => n.title === '牛顿法' && !n.virtual && n.rounds === 1) && all;
                });
                const child = nodes.find(n => n.title === '牛顿法');
                const parent = nodes.find(n => n.title === '优化方法');
                if (nodes.length !== 4 || child.virtual || child.parentId !== parent.id || child.rounds !== 1
                    || nodes.filter(n => n.virtual).length !== 1) throw Error('没有只把回答完并选择确认的节点转实');
                """)
            try await shot("预览-确认关联")
        }
    }

    func checkPeerRoots() async {
        guard failures == 0 else { return }
        let env = Edition.environment(ProcessInfo.processInfo.environment, serving: true)
        let prefix = "sqlite+aiosqlite:///"
        let address = env["DATABASE_URL"] ?? ""
        let path = URL(fileURLWithPath: String(address.dropFirst(prefix.count))).resolvingSymlinksInPath().path
        guard address.hasPrefix(prefix), path.hasPrefix(folder.resolvingSymlinksInPath().path + "/") else {
            return expect(false, "起点验收须在临时目录中运行")
        }
        await step("核对本地离线环境，记下当前区域、停留位置和消息") {
            try await page("""
                const read = async url => {
                  const response = await fetch('/api/v1/' + url);
                  if (!response.ok) throw Error(url + ' 读取失败');
                  return response.json();
                };
                const id = $('.region-row.active')?.dataset.flip;
                const selected = $('.tree-row.active')?.dataset.testid;
                if (!id || !selected || (await read('settings/model')).provider !== 'fake') throw Error('环境不适合演练');
                const ids = (await read('regions')).regions.map(r => r.id).sort();
                if (!ids.includes(id)) throw Error('当前区域尚未保存');
                const initial = await read('regions/' + id + '/nodes');
                const saved = JSON.stringify(initial);
                const active = initial.find(n => 'tree-node-' + n.id === selected);
                if (!active) throw Error('选中的节点不在原图中');
                const messages = () => read('nodes/' + active.id + '/messages?regionId=' + id);
                const conversation = JSON.stringify(await messages());
                const open = async title => {
                  if ((await read('regions')).regions.some(r => r.name === title)) throw Error('名称已存在');
                  if (!$('[aria-label="区域名称"]')) await press('＋ 新建');
                  await until(() => $('[aria-label="区域名称"]'));
                };
                const close = async title => {
                  const next = $('.region-row.active')?.dataset.flip;
                  const row = $('.region-row.active');
                  const area = (await read('regions')).regions.find(r => r.id === next);
                  if (ids.includes(next) || area?.name !== title || !row) throw Error('临时区域的编号或名称不符');
                  await press('删除区域 ' + title, row);
                  await until(() => $('dialog[open]')?.innerText.includes('确定删除「' + title + '」'));
                  await press('确认删除', $('dialog[open]'));
                  const original = await until(() => !$('dialog') &&
                    [...document.querySelectorAll('.region-row')].find(r => r.dataset.flip === id));
                  if (!original.classList.contains('active')) original.querySelector('.region-select').click();
                  await until(() => $('.region-row.active')?.dataset.flip === id);
                  const node = await until(() => [...document.querySelectorAll('.tree-row')].find(r => r.dataset.testid === selected));
                  if (!node.classList.contains('active')) node.querySelector('.tree-select').click();
                  await until(() => $('.tree-row.active')?.dataset.testid === selected);
                  await checkRemoval(read, ids, next);
                  if (JSON.stringify(await read('regions/' + id + '/nodes')) !== saved) throw Error('原图中的节点发生变化');
                  if (JSON.stringify(await messages()) !== conversation) throw Error('原节点的消息发生变化');
                };
                window.rootCheck = { read, id, selected, open, close };
                """)
        }
        #if !MINDNOVA_PREVIEW
        await step("另开临时区域，仅验收单起点") { try await page("await rootCheck.open('梯度下降')") }
        await checkSingleRoot()
        await step("返回刚才的工作位置") { try await page("await rootCheck.close('梯度下降')") }
        #endif
        await step("添加同级起点后，先预览两个根的联系，取消不改变归属") {
            try await page("""
                await rootCheck.open('模型评估');
                fill($('[aria-label="区域名称"]'), '模型评估'); await press('创建区域');
                await until(() => $('.breadcrumbs .current')?.textContent === '模型评估');
                await press('添加同级起点', $('.graph-section'));
                fill(await until(() => $('[aria-label="同级主题"]')), '特征工程');
                await press('创建起点');
                await until(() => $('.breadcrumbs .current')?.textContent === '特征工程' && !$('.pending') && !$('dialog'));
                const id = $('.region-row.active').dataset.flip;
                const nodes = () => rootCheck.read('regions/' + id + '/nodes');
                const items = await until(async () => {
                  const list = await nodes();
                  return list.length === 2 && list;
                });
                if (items.length !== 2 || items.some(n => n.parentId || n.virtual)) throw Error('同级起点应独立');
                await press('抽象', $('.graph-section'));
                await until(() => ['模型评估','特征工程'].every(t => $('dialog[open]')?.innerText.includes(t)));
                await press('开始抽象', $('dialog[open]'));
                await until(() => $('dialog[open]')?.innerText.includes('机器学习'));
                rootCheck.nodes = nodes;
                rootCheck.before = items;
                """)
            try await shot("同级起点-采用前")
            try await page("""
                await press('取消', $('dialog[open]')); await until(() => !$('dialog'));
                if (JSON.stringify(await rootCheck.nodes()) !== JSON.stringify(rootCheck.before)) throw Error('取消后归属变了');
                """)
        }
        await step("采用共同主题后，两个原起点保留编号且没有追加虚节点") {
            try await page("""
                await press('抽象', $('.graph-section')); await press('开始抽象'); await press('采用抽象');
                await until(() => $('.breadcrumbs .current')?.textContent === '机器学习' &&
                  document.querySelectorAll('.react-flow__node').length === 3 && !$('dialog'));
                const nodes = await until(async () => {
                  const list = await rootCheck.nodes();
                  return list.length === 3 && list;
                });
                const top = nodes.find(n => n.title === '机器学习' && !n.parentId);
                if (!top || nodes.length !== 3 || nodes.some(n => n.virtual) ||
                  !rootCheck.before.every(old => nodes.some(n => n.id === old.id && n.title === old.title && n.parentId === top.id))) {
                    throw Error('采用后原有编号、共同主题或虚节点数量不对');
                }
                """)
            try await shot("同级起点-采用后")
            try await page("await rootCheck.close('模型评估'); delete window.rootCheck")
        }
    }
}
