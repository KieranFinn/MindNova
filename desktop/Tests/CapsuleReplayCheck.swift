import AppKit
@preconcurrency import WebKit

/// 使用自己的研究区域和胶囊。所有写入、收纳、撤回、跳转都由界面触发。
extension AppCheck {
    func checkCapsuleReplay() async {
        guard failures == 0 else { return }
        let env = Edition.environment(ProcessInfo.processInfo.environment, serving: true)
        let scheme = "sqlite+aiosqlite:///"
        let path = env["DATABASE_URL"] ?? ""
        let db = URL(fileURLWithPath: String(path.dropFirst(scheme.count))).resolvingSymlinksInPath()
        guard path.hasPrefix(scheme), db.path.hasPrefix(folder.resolvingSymlinksInPath().path + "/") else {
            return expect(false, "胶囊检查只在独立的临时库中运行")
        }
        await step("为胶囊新建参考区域，提取知识卡并从卡片跳回原回答") {
            try await page("window.capsuleCase = {};" + capsuleHelpers)
            try await page("""
                const s = capsuleCase, {read, check, hit, title} = s;
                const areas = (await read('regions')).regions, queue = await read('capsules');
                const original = $('.region-row.active')?.dataset.flip;
                const selected = $('.tree-row.active')?.dataset.testid;
                const topic = '步长研究室', question = '梯度下降怎么选步长';
                check(original && selected && !$('.streaming,dialog[open]'), '需要先回到空闲的研究区域');
                check(!areas.some(r => r.name === topic) && !queue.some(n => n.title === question) &&
                  queue.length < 20 && !s.fresh()?.value, '已有同名测试资料、草稿或胶囊已满');
                Object.assign(s, {original, selected, topic, question, ids: areas.map(r => r.id).sort(),
                  queue: queue.map(n => n.id).sort(), faults: problems.length, draft: '试试另一种步长',
                  marker: '撤回后只在胶囊里可见的提问', layout: JSON.stringify(await read('regions/' + original + '/layout'))});
                if (!$('[aria-label="区域名称"]')) await hit('＋ 新建');
                fill(await until(() => $('[aria-label="区域名称"]')), topic);
                await hit('创建区域');
                await until(() => title() === topic && $('.region-row.active')?.dataset.flip !== original);
                s.id = $('.region-row.active').dataset.flip;
                check(!s.ids.includes(s.id), '未创建独立区域');
                await send('梯度下降的损失曲线如何变化？这张卡有步长'); await answered(1);
                s.source = (await s.get('nodes'))[0].id;
                await hit('知识卡', () => $('.message.assistant'));
                await hit('从所选回答提取 / 刷新');
                await until(() => $('.knowledge-card')?.textContent.includes('这张卡有步长'));
                const cards = await read('nodes/' + s.source + '/knowledge');
                check(cards.length === 1 && cards[0].sourceMessageId === $('.message.assistant').dataset.messageId,
                  '知识卡缺少精确的回答出处');
                s.card = cards[0].id;
                $('.knowledge-card .citation').click();
                await until(() => $('.message.highlighted')?.dataset.messageId === cards[0].sourceMessageId);
                """)
            try await shot("胶囊-卡片来源")
        }
        await step("首问明确选卡，先取消再确认，确认本身不创建胶囊") {
            try await page("""
                const {graph, hit, modal, fresh, question, read, queue, check, choose} = capsuleCase;
                if (!graph()) await hit('图谱');
                await until(graph);
                fill(fresh(), question);
                await choose('新胶囊参考研究区域');
                await hit('取消', modal);
                await until(() => !modal());
                check(fresh().value === question, '取消参考时丢失了问题');
                await choose('新胶囊参考研究区域');
                """)
            try await shot("胶囊-首问勾选")
            try await page("""
                const {hit, modal, read, queue, check} = capsuleCase;
                await hit('仅用于这一问', modal);
                await until(() => !modal() && byText('取消本次参考'));
                check((await read('capsules')).map(n => n.id).sort().join() === queue.join(),
                  '确认参考时不应提前创建胶囊');
                """)
        }
        await step("回车发送首问，核对参考小票、已存消息和按请求找回的回答") {
            try await page("""
                const s = capsuleCase, {fresh, title, question, read, check} = s;
                fresh().dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true}));
                await until(() => title() === question && $('.depth-label')?.textContent.includes('灵感胶囊'));
                await answered(1);
                await until(() => $('.message.assistant .receipt')?.textContent.includes('1 张手动参考卡'));
                const queue = (await read('capsules')).filter(n => n.title === question);
                check(queue.length === 1 && queue[0].hasReferences && !s.queue.includes(queue[0].id), '首问应创建一条带参考的胶囊');
                s.node = queue[0].id;
                const messages = await s.messages(), reply = messages[1], trace = reply?.context;
                check(messages.length === 2 && messages[0].content === question && reply.role === 'assistant' &&
                  trace?.referenceIds?.join() === s.card && !trace.knowledgeIds.length && trace.inheritedMessages === 0,
                  '首问只能看到选中的参考卡');
                const recovered = await read('nodes/' + s.node + '/requests/' + reply.requestId);
                check(recovered.at(-1)?.id === reply.id && recovered.at(-1).context.referenceIds.join() === s.card,
                  '按请求找回的回答或参考不一致');
                check(!byText('取消本次参考') && !byText('从这里分支') && !byText('知识卡'),
                  '参考授权没有清空或未收纳时显示了分支、知识工具');
                """)
            try await shot("胶囊-回答依据")
        }
        await step("监督条列出临时参考和来源，改题要重新选卡，取消后下一问不带卡") {
            try await page("""
                const {topic, choose, modal, hit} = capsuleCase;
                fill(box(), '梯度下降的步长多大');
                await choose('参考研究区域');
                await hit('仅用于这一问', modal);
                const bar = () => $('[aria-label="这一问会带上什么"]');
                (await until(() => !modal() && bar()?.querySelector('button'))).click();
                await until(() => bar()?.textContent.includes('本轮参考「' + topic + '」的 1 张知识卡'));
                """)
            try await shot("胶囊-本轮预算")
            try await page("""
                const s = capsuleCase, {hit, check, messages, marker, draft} = s;
                fill(box(), marker);
                await until(() => byText('重新选择参考资料')?.textContent.trim() === '重新选卡');
                await hit('取消本次参考');
                await until(() => !byText('取消本次参考'));
                await send(marker); await answered(2);
                const rows = await messages(), trace = rows[3]?.context;
                check(rows.length === 4 && rows[2].content === marker && trace?.ownMessages === 2 &&
                  !trace.referenceIds?.length && !trace.knowledgeIds.length && !trace.inheritedMessages,
                  '第二问应只带胶囊自己的上一轮消息');
                s.rows = rows.map(m => m.id);
                fill(box(), draft);
                """)
        }
        await step("收纳前说明引用权限，取消不移动，确认后成为同级起点") {
            try await page("""
                const s = capsuleCase, {hit, modal, pill, topic, check} = s;
                await hit('放进「' + topic + '」→');
                await until(() => modal()?.innerText.includes('参考权限不会带过去'));
                await hit('取消', modal);
                await until(() => !modal() && pill());
                await s.adopt();
                s.version = (await s.adopted()).adoptionVersion;
                check(s.version && box().value === s.draft, '收纳缺少撤回凭证或丢失草稿');
                """)
            try await shot("胶囊-收纳为起点")
        }
        await step("撤回前可以取消，确认后原消息和草稿跟随胶囊，区域不再有读取权限") {
            try await page("""
                const s = capsuleCase, {hit, modal, pill, check, get, messages} = s;
                await hit('撤回收纳');
                await hit('取消', modal);
                await until(() => !modal());
                check(!pill() && (await s.adopted())?.adoptionVersion === s.version, '取消撤回改变了归属');
                await hit('撤回收纳');
                await until(() => modal()?.innerText.includes('最久没聊'));
                await hit('确认撤回', modal);
                await until(() => pill() && $('.depth-label')?.innerText.includes('灵感胶囊') &&
                  document.querySelectorAll('.graph-section .react-flow__node').length === 1);
                await answered(2);
                check(box().value === s.draft && (await messages()).map(m => m.id).join() === s.rows.join(),
                  '撤回丢失或重建了消息、草稿');
                const roots = await get('nodes');
                check(roots.length === 1 && roots[0].id === s.source, '撤回后图谱仍含胶囊');
                const forbidden = await fetch('/api/v1/nodes/' + s.node + '/messages?regionId=' + s.id);
                check(forbidden.status === 404, '原区域仍可以读取已撤回的消息');
                await s.replay(false);
                """)
            try await shot("胶囊-撤回回放")
            try await page("await capsuleCase.exitReplay()")
        }
        await step("重启引擎后打开原胶囊，重新收纳仍不能从上一次的回放读原文") {
            guard let saved = try await page("""
                capsuleCase.check(problems.length === capsuleCase.faults, '重启前界面报错：' + problems.join('；'));
                return JSON.stringify(capsuleCase);
                """) as? String else { return expect(false, "没有保存验收对象的编号") }
            await withCheckedContinuation { done in engine.stop { done.resume() } }
            engine.start()
            main.load()
            try await opened()
            // 只恢复检查用的编号与预期值，不向应用注入状态。
            _ = try await main.web.callAsyncJavaScript(
                "window.capsuleCase = JSON.parse(record);" + capsuleHelpers,
                arguments: ["record": saved], in: nil, contentWorld: .page)
            try await page("""
                const s = capsuleCase, {pill, check, read, messages, title} = s;
                s.faults = 0;
                const row = await until(() => [...document.querySelectorAll('.region-row')].find(r => r.dataset.flip === s.id));
                if (!row.classList.contains('active')) row.querySelector('.region-select').click();
                await until(() => $('.region-row.active')?.dataset.flip === s.id && pill());
                pill().querySelector('.capsule').click();
                await until(() => title() === s.question);
                await answered(2);
                const old = (await read('capsules')).find(n => n.id === s.node);
                check(old?.rounds === 2 && old.hasReferences && !old.adoptionVersion &&
                  (await messages()).map(m => m.id).join() === s.rows.join(), '重启后对话或撤回状态有变');
                await s.adopt();
                check((await s.adopted()).adoptionVersion !== s.version, '重复使用了上次的收纳凭证');
                await s.replay(true);
                """)
            try await shot("胶囊-再次收纳回放")
            try await page("await capsuleCase.exitReplay()")
        }
        await step("未配向量时仍能按原文查找，关闭线索不写入关系或历史") {
            try await page("""
                const {hit, graph, pick, check} = capsuleCase;
                const panel = () => $('.relations:not(.leaving)');
                await hit('寻找联系', graph);
                await pick('[aria-label="寻找方式"]', 'topic');
                await until(() => panel()?.textContent.includes('没有选择本机向量模型') &&
                  panel().querySelectorAll('.relation-quote').length === 2);
                check(panel().textContent.includes('梯度下降'), '未显示共同词项的原话');
                """)
            try await shot("胶囊-原文查找")
            try await page("""
                const {hit, get, check, timeline} = capsuleCase;
                await hit('关闭寻找联系');
                await until(() => !$('.relations:not(.leaving)'));
                check(!(await get('relations')).length && JSON.stringify(await get('timeline')) === timeline,
                  '未确认的联系不应写入区域');
                """)
        }
        await step("收纳后新增一问会阻止撤回，改放到独立区，再完整放回图谱") {
            try await page("""
                const s = capsuleCase, {hit, modal, messages, check} = s;
                await send('收纳后的第三问'); await answered(3);
                const trace = (await messages()).at(-1).context;
                check(trace.ownMessages === 4 && !trace.inheritedMessages && !trace.referenceIds?.length &&
                  !trace.knowledgeIds.length, '再次收纳后不应继承别的起点或沿用旧授权');
                await hit('撤回收纳');
                await hit('确认撤回', modal);
                await until(() => modal()?.querySelector('[role="alert"]')?.innerText.includes('独立区'));
                check(!s.pill() && (await s.adopted()).placement === 'main', '不能撤回时擅自移动了节点');
                """)
            try await shot("胶囊-撤回保护")
            try await page("""
                const {hit, modal, adopted, pill} = capsuleCase;
                await hit('放到独立区', modal);
                await until(() => !modal() && $('.aside-area')?.innerText.includes('独立区 1'));
                await until(async () => !pill() && (await adopted()).placement === 'independent');
                await answered(3);
                """)
            try await shot("胶囊-独立区")
            try await page("""
                const {hit, graph, adopted, check, get} = capsuleCase;
                await hit('放回图谱', graph);
                await until(() => !$('.aside-area') && byText('放到独立区', graph()));
                await until(async () => (await adopted()).placement === 'main');
                const changes = (await get('timeline')).filter(e => e.kind === 'placement');
                check(changes.map(e => e.data.to).join() === 'independent,main', '移入、移出独立区的记录不完整');
                """)
        }
        await step("从首轮回答点两次同一追问只建一个分支，仅继承首轮上下文") {
            try await page("""
                const s = capsuleCase, {hit, check, get, read} = s;
                await hit('追问建议', () => $('.message.assistant'));
                const choice = await until(() => $('.suggestion-list > button'));
                const question = choice.textContent.trim();
                choice.click(); choice.click();
                await until(() => $('.source-banner') && s.title() !== s.question);
                await answered(1);
                const nodes = await get('nodes'), child = nodes.find(n => n.parentId === s.node);
                check(nodes.length === 3 && child?.sources.some(src => src.kind === 'branch' && src.through === s.rows[1]),
                  '建议开出重复分支或没有锚定所选回答');
                const turns = await read('nodes/' + child.id + '/messages'), trace = turns[1]?.context;
                check(turns.length === 2 && turns[0].content === question && trace?.inheritedMessages === 2 &&
                  !trace.ownMessages && !trace.referenceIds?.length && !trace.knowledgeIds.length,
                  '重复提问、读到分叉后的上下文或跨分支沿用了参考权限');
                """)
            try await shot("胶囊-首轮分支追问")
        }
        await step("检查重启前的知识提取和重启后的追问请求，各自只登记并完成一次") {
            guard let id = try await page("return capsuleCase.id") as? String, UUID(uuidString: id) != nil
                else { return expect(false, "未找到测试区域编号") }
            let sql = "SELECT action,state,count(*) FROM operation_requests WHERE region_id='\(id)' " +
                "AND action IN ('knowledge','follow_ups') GROUP BY action,state ORDER BY action"
            let rows = shell("/usr/bin/sqlite3", ["-readonly", db.path, sql])
            expect(rows == "follow_ups|committed|1\nknowledge|committed|1\n", "知识卡与追问登记不一致：\(rows)")
        }
        if failures > 0 { try? await cleanCapsuleCase(); return }
        await step("清理胶囊演练，恢复原来的区域、节点和布局") {
            try await cleanCapsuleCase()
            try await shot("胶囊-恢复原场景")
        }
    }

    private var capsuleHelpers: String {
        """
        const s = capsuleCase;
        const check = (ok, reason) => { if (!ok) throw Error(reason); };
        const read = async path => {
          const response = await fetch('/api/v1/' + path);
          check(response.ok, path + ' 返回 ' + response.status);
          return response.json();
        };
        check((await read('settings/model')).provider === 'fake', '胶囊检查只使用离线模型');
        const graph = () => $('.graph-section'), modal = () => $('dialog[open]');
        const fresh = () => $('[aria-label="新的灵感"]');
        const title = () => $('.breadcrumbs button.current')?.textContent.trim();
        const pill = () => [...document.querySelectorAll('.capsule-row:not(.leaving)')].find(n => n.dataset.flip === s.node);
        const get = path => read('regions/' + s.id + '/' + path);
        const messages = () => read('nodes/' + s.node + '/messages');
        const adopted = async () => (await get('nodes')).find(n => n.id === s.node);
        const hit = async (name, scope = () => document) => {
          const target = await until(() => {
            const holder = scope(), item = holder && byText(name, holder);
            return item && !item.disabled && item;
          });
          target.scrollIntoView({block: 'nearest'}); target.click();
        };
        const pick = async (selector, value) => {
          const input = await until(() => {
            const field = $(selector);
            return field && !field.disabled && [...field.options].some(o => o.value === value) && field;
          });
          input.value = value; input.dispatchEvent(new Event('change', {bubbles: true}));
        };
        const choose = async entry => {
          await hit(entry);
          await until(() => modal() && byText('仅用于这一问', modal())?.disabled);
          await pick('[aria-label="本次参考的研究区域"]', s.id);
          await until(() => modal()?.textContent.includes('这张卡有步长'));
          const card = modal().querySelector('input[type=checkbox]');
          check(card && !card.checked && modal().textContent.includes('本机处理'), '没有说明发送去向或预先勾了卡');
          card.click();
          await until(() => modal().innerText.includes('会带上约') && !byText('仅用于这一问', modal()).disabled);
        };
        const adopt = async () => {
          await hit('放进「' + s.topic + '」→');
          await hit('确认放入', modal);
          await until(() => !modal() && byText('撤回收纳') && !pill());
          await answered(2);
          const node = await adopted();
          check(node && !node.parentId && !node.sources.length && node.rounds === 2 &&
            node.regionId === s.id && (await messages()).map(m => m.id).join() === s.rows.join(),
            '收纳改变了父子关系或丢失历史消息');
        };
        const replay = async again => {
          const steps = await get('timeline');
          const events = steps.filter(e => e.kind === 'capsule' || e.kind === 'capsule_return');
          check(events.every(e => e.nodeId === s.node && !e.inferred) &&
            events.map(e => e.kind).join() === (again ? 'capsule,capsule_return,capsule' : 'capsule,capsule_return'),
            '胶囊收纳与撤回的记录不完整');
          s.timeline = JSON.stringify(steps);
          await hit('回放', graph);
          const seek = async (label, last = false) => {
            const button = await until(() => {
              const items = [...document.querySelectorAll('.replay-steps button')].filter(b => b.textContent.includes(label));
              return last ? items.at(-1) : items[0];
            });
            button.click(); await until(() => button.getAttribute('aria-current') === 'step');
          };
          await seek('把灵感胶囊');
          await until(() => modal()?.textContent.includes('原区域只保留标题'));
          const item = await until(() => [...modal().querySelectorAll('.react-flow__node')].find(n => n.textContent.includes(s.question)));
          item.click();
          await until(() => $('[aria-label="当时的对话"]')?.textContent.includes('原区域只保留标题'));
          check(!modal().textContent.includes(s.marker) && !byText('去现在的对话', modal()), '回放泄露撤回的对话');
          if (again) {
            await seek('撤回到灵感胶囊');
            await until(() => modal().querySelectorAll('.react-flow__node').length === 1);
            await seek('把灵感胶囊', true);
            await until(() => modal().textContent.includes(s.marker));
          }
        };
        const exitReplay = async () => {
          await hit('退出回放', modal);
          await until(() => !$('.replay'));
          check(JSON.stringify(await get('timeline')) === s.timeline, '回放不应写入历史');
        };
        Object.assign(s, {check, read, get, hit, pick, graph, modal, fresh, title, pill, messages, adopted, choose, adopt, replay, exitReplay});
        """
    }

    private func cleanCapsuleCase() async throws {
        try await page("""
            if (!window.capsuleCase?.id) return;
            const s = capsuleCase, {check, read, modal, hit, pill} = s;
            const region = (await read('regions')).regions.find(r => r.id === s.id);
            check(!s.ids.includes(s.id) && region?.name === s.topic, '不清理非测试区域');
            if (modal()) {
              modal().dispatchEvent(new Event('cancel', {cancelable: true}));
              await until(() => !modal());
            }
            const remove = async (row, label, name) => {
              await hit(label + name, row);
              await until(() => modal()?.textContent.includes('确定删除「' + name + '」'));
              await hit('确认删除', modal);
              await until(() => !row() && !modal());
            };
            const own = (await read('capsules')).find(n => n.id === s.node && n.title === s.question);
            if (own && !s.queue.includes(own.id)) {
              await remove(pill, '删除灵感胶囊 ', own.title);
              await checkRemoval(read, s.queue, own.id, 'capsules');
            }
            const row = id => [...document.querySelectorAll('.region-row')].find(r => r.dataset.flip === id);
            await remove(() => row(s.id), '删除区域 ', s.topic);
            if (!row(s.original).classList.contains('active')) row(s.original).querySelector('.region-select').click();
            await until(() => $('.region-row.active')?.dataset.flip === s.original);
            const node = await until(() => [...document.querySelectorAll('.tree-row')].find(n => n.dataset.testid === s.selected));
            if (node.dataset.selected !== 'true') node.querySelector('.tree-select').click();
            await until(() => $('.tree-row.active')?.dataset.testid === s.selected && s.title());
            await checkRemoval(read, s.ids, s.id);
            check((await read('capsules')).map(n => n.id).sort().join() === s.queue.join() &&
              JSON.stringify(await read('regions/' + s.original + '/layout')) === s.layout, '区域、胶囊或原来的位置有变');
            check(problems.length === s.faults, '胶囊操作期间界面报错：' + problems.slice(s.faults).join('；'));
            delete window.capsuleCase;
            """)
    }
}
