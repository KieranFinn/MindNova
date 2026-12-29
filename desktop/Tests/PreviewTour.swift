#if MINDNOVA_PREVIEW
import AppKit

/// 独立的慢速演示。每一步仍读取实际界面或数据库，录制只覆盖预览版网页。
/// 点击前给真实控件短暂画一个指示圈，方便观众跟上。正式应用不编入这段代码。
extension AppCheck {
    func tourRoots() async {
        await step("新建一个起点「梯度下降」") {
            try await page("""
                window.pauseTour = ms => new Promise(done => setTimeout(done, ms));
                window.typeTour = async (input, text, delay=115) => {
                  input.focus();
                  for (const c of text) {
                    fill(input, input.value + c);
                    await pauseTour(delay);
                  }
                };
                window.pointTour = async el => {
                  await until(() => !el.disabled && el.getBoundingClientRect().width > 0);
                  const ring = el.animate([
                    { outline: '3px solid transparent', outlineOffset: '6px' },
                    { outline: '3px solid var(--accent)', outlineOffset: '3px', offset:.4 },
                    { outline: '3px solid var(--accent)', outlineOffset: '3px', offset:.85 },
                    { outline: '2px solid transparent', outlineOffset: '1px' }
                  ], {duration: 940});
                  await ring.finished;
                  el.click();
                };
                window.clickTour = async (name, scope=document) => {
                  const target = await until(() => byText(name, scope));
                  await pointTour(target);
                };
                window.graphTour = () => $('.graph-section');
                window.virtualTour = () => document.querySelectorAll('.react-flow__node.virtual').length;
                window.checkTreeTour = count => {
                  const canvas = $('.graph-canvas');
                  const bounds = canvas.getBoundingClientRect();
                  const nodes = [...canvas.querySelectorAll('.react-flow__node')];
                  if (nodes.length !== count) throw Error('画布中的节点数不一致');
                  for (const n of nodes) {
                    const r = n.getBoundingClientRect();
                    if (!r.width || r.left < bounds.left || r.right > bounds.right ||
                        r.top < bounds.top || r.bottom > bounds.bottom) throw Error('节点被裁切：' + n.innerText);
                  }
                };
                window.nodesTour = async () => {
                  const id = $('.region-row.active').dataset.flip;
                  const reply = await fetch('/api/v1/regions/' + id + '/nodes');
                  if (!reply.ok) throw Error('读取图谱失败');
                  return await reply.json();
                };
                await pauseTour(600);
                await typeTour(await regionInput(),'梯度下降',220);
                await pauseTour(450);
                await clickTour('创建区域');
                await until(() => $('.breadcrumbs .current')?.innerText === '梯度下降');
                await pauseTour(1300);
                """)
        }
        await step("抽象前核对起点，预览「优化方法」和两个待探索方向") {
            try await page("""
                await clickTour('向上归纳', $('.tree-section'));
                await pauseTour(1600);
                await clickTour('开始归纳');
                await until(() => byText('采用归纳'));
                if ((await nodesTour()).length !== 1) throw Error('预览期间已经改变了结构');
                await pauseTour(2300);
                """)
            try await shot("操作-01-采用前")
        }
        await step("采用抽象，在图上点开虚线节点「牛顿法」") {
            try await page("""
                await clickTour('采用归纳');
                await until(() => virtualTour() === 2 && !$('dialog'));
                await pauseTour(2100);
                checkTreeTour(4);
                """)
            try await shot("操作-02-两个方向")
            try await page("""
                const node = await until(() => [...document.querySelectorAll('.react-flow__node.virtual')]
                  .find(n => n.innerText.includes('牛顿法')));
                await pointTour(node);
                await until(() => box()?.placeholder.includes('牛顿法'));
                if (box().value || byText('确认关联')) throw Error('未编辑就出现真实草稿或确认按钮');
                await pauseTour(2200);
                """)
            try await shot("操作-03-虚影")
        }
        await step("按一次 Tab，保留原问题并补充自己的条件") {
            try await page("""
                const input = box(), prompt=input.placeholder;
                input.focus();
                for(const type of ['keydown','keyup']) input.dispatchEvent(
                  new KeyboardEvent(type, {key:'Tab', bubbles:true, cancelable:true}));
                await until(() => input.value === prompt);
                await pauseTour(1300);
                if ($('.message.user')) throw Error('补全误发');
                await typeTour(input,' 请用一个二次函数举例，比较它与梯度下降的第一步。');
                await pauseTour(1150);
                """)
            try await shot("操作-04-补全再改写")
        }
        await step("发送改写后的问题，完整回答结束后仍显示虚线") {
            try await page("""
                await clickTour('发送');
                await answered(1);
                await until(() => byText('确认关联'));
                const all = await nodesTour();
                if (virtualTour() !== 2 || all.filter(n => n.virtual).length !== 2
                    || !$('.message.user')?.innerText.includes('比较它与梯度下降的第一步')) throw Error('回答或虚实状态有误');
                await pauseTour(2700);
                """)
            try await shot("操作-05-等待确认")
        }
        await step("确认关联，只有这一个子节点变成实线") {
            try await page("""
                await clickTour('确认关联');
                await until(() => virtualTour() === 1 && document.querySelectorAll('.react-flow__edge.virtual').length === 1);
                await until(async () => (await nodesTour()).some(n => n.title==='牛顿法' && !n.virtual && n.rounds===1));
                await pauseTour(2100);
                """)
            try await shot("操作-06-确认之后")
        }
        await step("添加同级起点「模型评估」") {
            try await page("""
                await clickTour('新思路', $('.tree-section'));
                const input = await until(() => $('[aria-label="思路名称"]'));
                await pauseTour(520);
                await typeTour(input,'模型评估',220);
                await pauseTour(560);
                await clickTour('开始对话');
                await until(async () => !$('dialog') && (await nodesTour()).filter(n=>!n.parentId).length===2);
                await pauseTour(1900);
                checkTreeTour(5);
                """)
            try await shot("操作-07-两个起点")
        }
        await step("从两个起点再次抽象，仍保留未确认的方向") {
            try await page("""
                await clickTour('向上归纳', $('.tree-section'));
                const dialog=await until(()=>$('dialog[open]'));
                if(!['模型评估','优化方法'].every(t=>dialog.innerText.includes(t))) throw Error('没有展示两个起点');
                await pauseTour(1700);
                await clickTour('开始归纳');
                await until(()=>byText('采用归纳'));
                await pauseTour(2050);
                await clickTour('采用归纳');
                const all = await until(async () => {
                  const list=await nodesTour();
                  return list.length===6 && list;
                });
                const top=all.find(n=>!n.parentId && n.title==='机器学习');
                const parent=all.find(n=>n.title==='优化方法');
                const peer=all.find(n=>n.title==='模型评估');
                const child=all.find(n=>n.title==='牛顿法');
                if (!top || peer?.parentId!==top.id || parent?.parentId!==top.id || child?.parentId!==parent.id
                  || child.virtual || all.filter(n=>n.virtual).length!==1) throw Error('共同主题或子节点归属有误');
                await until(() => !$('dialog') && virtualTour() === 1);
                await pauseTour(2500);
                checkTreeTour(6);
                if (problems.length) throw Error(problems.join(' '));
                """)
            try await shot("操作-08-共同父主题")
        }
    }
}
#endif
