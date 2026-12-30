import { registerPhoneIntent, registerSelectionCases } from './intentSelection';
import { expect, test, type Page } from '@playwright/test';
import { wheelPolicy } from './graph-wheel';
import { phrase, next, question, answer, ideas, related, buttons, branch, nodes, wait, fixture, count, checkPendingSelection, checkRenderedSelection } from './intentModel';
import { answers, artifact, composer, createRegion, currentTitle, regionId, rootAction, selectRegion, selectTreeNode, selectText, send } from './helpers';

// 使用临时数据库和本机合成服务，经过正式 HTTP 流、锚点和模型回执。整组独占实验引擎的模型配置。
test.describe.configure({ mode:'default' });
test('完整回答先出现，灰字与虚节点各自抵达，切换保存各自编辑，明确提问才建分支', async({page})=>{
  await fixture(page,async calls=>{
    await createRegion(page,'摄影用光');
    await send(page,question,'先看物体');
    const input=composer(page);
    await expect(input).toHaveAttribute('placeholder',next);
    await expect(input).toHaveValue('');
    await page.screenshot({path:artifact('01-next.png')});
    await input.press('Tab');
    await expect(input).toHaveValue(next);
    await input.fill('留在主线的实验草稿');
    await branch(page).click();
    await expect(page.locator('details.intent-source')).toBeVisible();
    await expect(input).toHaveValue('');
    await expect(input).not.toHaveAttribute('placeholder',phrase);
    await expect(nodes(page)).toHaveCount(4);
    await expect(input).toHaveAttribute('placeholder',phrase);
    await expect(page.getByLabel('分支标题')).toHaveValue('');
    await page.locator('.intent-source summary').click();
    await expect(page.locator('.intent-source blockquote')).toHaveText(answer);
    await expect(page.locator('.intent-source blockquote')).toBeVisible();
    await page.screenshot({path:artifact('02-full.png'), animations:'disabled'});
    await page.locator('.intent-source summary').click();
    await expect(page.locator('.intent-source blockquote')).toBeHidden();
    await expect(page.locator('.node-tree [data-testid^=tree-node-]')).toHaveCount(1);
    await input.press('Enter');
    await expect(input).toHaveValue(phrase);
    await nodes(page).filter({hasText:ideas[1].title}).click();
    await expect(input).toHaveValue('');
    await expect(input).toHaveAttribute('placeholder',ideas[1].question);
    await page.screenshot({path:artifact('03-map.png'), animations:'disabled'});
    await buttons(page,'补全').click();
    const edited=ideas[1].question+'请用数字举例。';
    await input.fill(edited);
    await nodes(page).filter({hasText:ideas[2].title}).click();
    await expect(input).toHaveAttribute('placeholder',ideas[2].question);
    await buttons(page,'原问题').click();
    await expect(input).toHaveValue(phrase);
    await buttons(page,'取消分支').click();
    await expect(input).toHaveValue('留在主线的实验草稿');
    await expect(nodes(page)).toHaveCount(0);
    await branch(page).click();
    await nodes(page).filter({hasText:ideas[1].title}).click();
    await expect(input).toHaveValue(edited);
    expect(count(calls,'INTENT_COMBINED_JSON')).toBe(1);
    expect(count(calls,'INTENT_BRANCH_JSON')).toBe(0);
    expect(count(calls,'INTENT_CHAT_JSON')).toBe(1);
    expect(calls.filter(c=>c.system.startsWith('INTENT_')).map(c=>c.max)).toEqual([undefined,undefined]);
    expect(JSON.stringify(calls)).not.toContain('留在主线的实验草稿');
    await buttons(page,'分支提问').click();
    await expect(currentTitle(page)).toHaveText('灯升高后，影子为什么变短');
    await expect(answers(page)).toHaveCount(1);
    await expect(page.locator('.message.user')).toContainText(edited);
    await expect(input).toHaveAttribute('placeholder',next);
    await page.screenshot({path:artifact('04-created.png')});
    const sent=calls.filter(c=>!c.system.startsWith('INTENT_'));
    expect(sent.length).toBe(2);
    expect(sent[1].messages.at(-1)?.content).toBe(edited);
    expect(sent[1].messages.filter(m=>m.content===answer)).toHaveLength(1);
    await selectTreeNode(page,'摄影用光');
    await expect(input).toHaveValue('留在主线的实验草稿');
    expect(count(calls,'INTENT_CHAT_JSON')).toBe(2);
    await page.reload();
    await expect(input).toHaveValue('留在主线的实验草稿');
    expect(count(calls,'INTENT_CHAT_JSON')).toBe(2);
  });
});

test('选中原句在窄屏立即显示，灰字不会覆盖先输入的文字',async({page})=>{
  await fixture(page,async calls=>{
    await page.setViewportSize({width:390,height:800});
    await createRegion(page,'折叠小屏');
    await send(page,question,'先看物体');
    await selectText(page,answers(page).first().locator('.markdown p').first(),145);
    await buttons(page,'就这句分支').click();
    const source=page.locator('.intent-source');
    await expect(source).toContainText('先看物体');
    const text=await source.innerText();
    expect(text.length).toBeLessThan(answer.length);
    const input=composer(page);
    await input.fill('我已经写到这里了');
    await page.getByLabel('分支标题').fill('我自己的标题');
    await expect(page.locator('.intent-choices button')).toHaveCount(5);
    await expect(page.locator('.intent-status')).toHaveText('提问后创建新分支');
    await expect(input).toHaveValue('我已经写到这里了');
    await expect(page.getByLabel('分支标题')).toHaveValue('我自己的标题');
    await page.screenshot({path:artifact('05-narrow.png')});
    expect(await page.locator('.intent-pad').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
    await buttons(page,ideas[3].title).click();
    await expect(input).toHaveAttribute('placeholder',ideas[3].question);
    await input.press('Tab');
    await buttons(page,'分支提问').click();
    await expect(currentTitle(page)).toHaveText('同一束光照在玻璃和纸上，反光会有什么不同');
    await expect(page.locator('.message.user')).toContainText(text);
    expect(calls.filter(c=>c.system.startsWith('INTENT_COMBINED')).every(c=>JSON.parse(c.messages[1].content).selection===text)).toBeTruthy();
  });
});

test('没有方向时不补虚节点，零建议也能手动开分支',async({page})=>{
  await fixture(page,async()=>{
    await createRegion(page,'安静');
    await send(page,question,'先看物体');
    await expect(composer(page)).not.toHaveClass(/intent-ghost/);
    await branch(page).click();
    await expect(composer(page)).toHaveAttribute('placeholder',phrase);
    await expect(nodes(page)).toHaveCount(0);
    await expect(page.locator('.intent-choices')).toHaveCount(0);
    await page.getByLabel('分支标题').fill('自行设计');
    await buttons(page,'创建分支').click();
    await expect(currentTitle(page)).toHaveText('自行设计');
    await expect(composer(page)).toHaveValue('');
  },{many:0,noChat:true});
});

test('模型越量只显示四个方向，窗口变化和全屏切换不丢编辑',async({page})=>{
  await fixture(page,async calls=>{
    await createRegion(page,'多条线索');
    await send(page,question,'先看物体');
    await branch(page).click();
    await expect(page.locator('.intent-choices button')).toHaveCount(5);
    await page.setViewportSize({width:1340,height:710});
    await page.evaluate(() => new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
    if (await buttons(page,'下一组预测').isVisible()) await buttons(page,'下一组预测').click();
    const last=nodes(page).filter({hasText:'方向 4'});
    const preview = page.locator('.intent-map .graph-canvas');
    await expect(last).toBeVisible();
    await wheelPolicy(preview);
    await preview.focus();
    await preview.press('End');
    await expect(preview.locator('.key-current')).toContainText('方向 4');
    await preview.press('Shift+F10');
    await expect(page.getByRole('dialog').getByRole('button', {name:'预览首问'})).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await preview.press('Enter');
    await expect(composer(page)).toHaveAttribute('placeholder','请详细讲解第 4 个观察角度。');
    await composer(page).fill('记录下我想验证的条件');
    await buttons(page,'全屏').click();
    await expect(last).toBeVisible();
    await page.screenshot({path:artifact('06-many.png'),animations:'disabled'});
    await buttons(page,'退出全屏').click();
    await expect(composer(page)).toHaveValue('记录下我想验证的条件');
    await buttons(page,'看全图').click();
    await expect(nodes(page)).toHaveCount(0);
    await buttons(page,'方向 3').click();
    await expect(nodes(page).first()).toBeVisible();
    await buttons(page,'方向 4').click();
    await expect(composer(page)).toHaveValue('记录下我想验证的条件');
    expect(count(calls,'INTENT_COMBINED_JSON')).toBe(1);
  },{many:7});
});

test('正常聊天不抢草稿，关闭分支不会被迟到的方向重新打开',async({page})=>{
  await fixture(page,async calls=>{
    await createRegion(page,'输入优先');
    await send(page,question,'先看物体');
    const input=composer(page);
    await input.fill('不应被覆盖的主线草稿');
    await expect(input).toHaveAttribute('placeholder',/输入一个问题/);
    await expect.poll(()=>count(calls,'INTENT_CHAT_JSON')).toBe(1);
    await branch(page).click();
    await expect(page.locator('.intent-source')).toBeVisible();
    await expect(input).toHaveAttribute('placeholder','');
    await expect.poll(()=>count(calls,'INTENT_COMBINED_JSON')).toBe(1);
    await input.fill('另一次独立编辑');
    await buttons(page,'取消分支').click();
    await wait(1450);
    await expect(input).toHaveValue('不应被覆盖的主线草稿');
    await expect(nodes(page)).toHaveCount(0);
    await expect(page.locator('.intent-source')).toHaveCount(0);
    expect(JSON.stringify(calls)).not.toContain('主线草稿');
    await input.fill('');
    await expect(input).toHaveAttribute('placeholder',next);
    await input.press('Enter');
    await expect(input).toHaveValue(next);
    await expect(answers(page)).toHaveCount(1);
    await branch(page).click();
    await expect(input).toHaveValue('另一次独立编辑');
    await buttons(page,'停止预测').click();
    await expect(input).toHaveValue('另一次独立编辑');
  },{slow:true});
});

test('模型只建议一项，未等到首问直接建分支仍接着同一次补全',async({page})=>{
  await fixture(page,async calls=>{
    await createRegion(page,'单个方向');
    await send(page,question,'先看物体');
    await branch(page).click();
    await expect(nodes(page)).toHaveCount(1);
    await page.getByLabel('分支标题').fill('先开一个分支');
    await buttons(page,'创建分支').click();
    await expect(currentTitle(page)).toHaveText('先开一个分支');
    await expect(page.locator('details.intent-source')).toBeVisible();
    await expect(composer(page)).toHaveValue('');
    await expect(composer(page)).toHaveAttribute('placeholder',phrase);
    await composer(page).press('Tab');
    await expect(composer(page)).toHaveValue(phrase);
    await expect(answers(page)).toHaveCount(0);
    expect(count(calls,'INTENT_COMBINED_JSON')).toBe(1);
    await buttons(page,'发送').click();
    await expect(answers(page)).toHaveCount(1);
    await expect(page.locator('.intent-source')).toHaveCount(0);
  },{many:1});
});

test('只预测分支与全部关闭均即时生效，方向出错仍能使用独立首问',async({page})=>{
  await fixture(page,async calls=>{
    const choose=async (name:string)=>{
      await page.getByRole('button',{name:/^设置/}).click();
      await page.getByRole('navigation',{name:'设置分类'}).getByRole('button',{name:'意图识别'}).click();
      const group=page.getByRole('group',{name:'意图建议'});
      await group.getByText(name,{exact:true}).click();
      await expect(group.getByRole('radio',{name,exact:true})).toBeChecked();
      await buttons(page,'关闭设置').click();
    };
    await createRegion(page,'按需使用');
    await choose('仅分支');
    await send(page,question,'先看物体');
    await branch(page).click();
    await expect(composer(page)).toHaveAttribute('placeholder',phrase);
    await expect(page.locator('.intent-status')).toContainText('未能获取分支方向');
    expect(count(calls,'INTENT_COMBINED_JSON')).toBe(1);
    expect(count(calls,'INTENT_CHAT_JSON')).toBe(0);
    await buttons(page,'取消分支').click();
    await choose('关闭');
    await page.reload();
    await send(page,'再来一次','先看物体');
    await branch(page).click();
    await expect(page.locator('.intent-source')).toBeVisible();
    await expect(composer(page)).toHaveAttribute('placeholder','在新分支里提问');
    expect(calls.filter(c=>c.system.startsWith('INTENT_'))).toHaveLength(1);
  },{broken:true});
});

test('跨轮灵感与下一问共用一次调用，虚影需主动补全且不创建胶囊',async({page})=>{
  await fixture(page,async calls=>{
    await page.bringToFront();
    await createRegion(page,'单独的灵感');
    await send(page,question,'先看物体');
    await expect(composer(page)).toHaveAttribute('placeholder',next);
    await expect(page.locator('.idea-chip')).toHaveCount(0);
    await send(page,'我想把这个观察方法用在实际拍摄中，怎么练习？','先看物体');
    await expect(composer(page)).toHaveAttribute('placeholder',next);
    const option=buttons(page,'在本对话预览追问 · '+related.title);
    await expect(option).toBeVisible();
    await page.screenshot({path:artifact('07-idea.png')});
    await option.click();
    await expect(composer(page)).toHaveValue('');
    await expect(composer(page)).toHaveAttribute('placeholder',related.question);
    await composer(page).press('Tab');
    await expect(composer(page)).toHaveValue(related.question);
    await expect(answers(page)).toHaveCount(2);
    await expect(page.locator('.capsule-list')).not.toContainText(related.title);
    expect(count(calls,'INTENT_CHAT_JSON')).toBe(2);
    expect(calls).toHaveLength(4);
  });
});

test('回答在后台完成时仍只预测一次，跨区来回只在对应对话显示',async({page})=>{
  await fixture(page, async calls=>{
    await createRegion(page,'甲区');
    await composer(page).fill(question);
    await buttons(page,'发送').click();
    await expect.poll(()=>calls.length).toBe(1);
    await createRegion(page,'乙区');
    await composer(page).fill('另一条主线的私有草稿');
    await expect.poll(()=>count(calls,'INTENT_CHAT_JSON')).toBe(1);
    await expect(composer(page)).toHaveValue('另一条主线的私有草稿');
    await expect(composer(page)).not.toHaveAttribute('placeholder',next);
    await selectRegion(page,'甲区');
    await expect(composer(page)).toHaveAttribute('placeholder',next);
    await selectRegion(page,'乙区');
    await expect(composer(page)).toHaveValue('另一条主线的私有草稿');
    expect(JSON.stringify(calls)).not.toContain('另一条主线');
    expect(count(calls,'INTENT_CHAT_JSON')).toBe(1);
  },{delayAnswer:true});
});

test('真实分段先显示标题和灰字，末项抵达不推移首项，切区和重载恢复独立现场',async({page})=>{
  await page.emulateMedia({reducedMotion:'no-preference',colorScheme:'dark'});
  const gates=Array.from({length:3},()=>{
    let release!:()=>void;
    const pending=new Promise<void>(resolve=>{release=resolve;});
    return {pending,release};
  });
  try {
    await fixture(page,async calls=>{
      await createRegion(page,'第一间暗房');
      await send(page,question,'先看物体');
      const input=composer(page);
      await expect(input).toHaveAttribute('placeholder',next);
      await branch(page).click();
      const first=nodes(page).filter({hasText:ideas[0].title});
      await expect(nodes(page)).toHaveCount(1);
      const tip=page.locator('.intent-map .growth-tip').first();
      await expect.poll(()=>tip.evaluateAll(list=>list.length ? Number(getComputedStyle(list[0]).opacity) : 0),
        {timeout:2300,intervals:[15,30,45]}).toBeGreaterThan(0);
      await page.screenshot({path:artifact('live-tip.png')});
      await first.click({button:'right',modifiers:['Shift']});
      await expect(nodes(page)).toHaveCount(1);
      await expect(buttons(page,'预览首问')).toHaveCount(0);
      await first.click({modifiers:['Shift']}); // 首问仍在生成，只能预览。
      await expect(page.locator('.intent-stream')).toHaveText(ideas[0].question.slice(0,3));
      await input.press('Tab');
      await expect(input).toHaveValue('');
      await page.screenshot({path:artifact('live-partial.png')});
      gates[0].release();
      await expect(page.locator('.intent-stream')).toHaveCount(0);
      await expect(input).toHaveAttribute('placeholder',ideas[0].question);
      await input.press('Tab');
      await expect(input).toHaveValue(ideas[0].question);
      await input.fill('我的半句，请用刻度');
      const title=page.getByRole('textbox',{name:'分支标题'});
      await title.fill('正在改的方向标题');
      // 卡片自身仍在回弹，比较不应位移的布局坐标。
      const slot=page.locator('.intent-map .react-flow__node').filter({hasText:ideas[0].title});
      const at=await slot.boundingBox();
      gates[1].release();
      await expect(nodes(page)).toHaveCount(2);
      await expect(input).toHaveValue('我的半句，请用刻度');
      await expect(title).toHaveValue('正在改的方向标题');
      gates[2].release();
      await expect(nodes(page)).toHaveCount(4);
      await expect(page.getByRole('button',{name:'停止预测',exact:true})).toHaveCount(0);
      const now=await slot.boundingBox();
      expect(Math.abs(now!.x-at!.x)+Math.abs(now!.y-at!.y),JSON.stringify({at,now})).toBeLessThan(2);
      await createRegion(page,'另一间暗房');
      await expect(input).toHaveValue('');
      await expect(page.locator('.intent-map')).toHaveCount(0);
      await selectRegion(page,'第一间暗房');
      await expect(input).toHaveValue('我的半句，请用刻度');
      await page.reload();
      await expect(input).toHaveValue('我的半句，请用刻度');
      await expect(title).toHaveValue('正在改的方向标题');
      await expect(nodes(page)).toHaveCount(4);
      await expect(page.locator('.intent-map .growth-tip')).toHaveCount(0);
      await buttons(page,ideas[1].title).click();
      await expect(input).toHaveAttribute('placeholder',ideas[1].question);
      await buttons(page,ideas[0].title).click();
      await expect(input).toHaveValue('我的半句，请用刻度');
      await buttons(page,'取消分支').click();
      await expect(input).toHaveAttribute('placeholder',next);
      expect(calls.map(c=>c.system).filter(s=>s.startsWith('INTENT'))).toEqual(['INTENT_CHAT_JSON','INTENT_COMBINED_JSON']);
      expect(JSON.stringify(calls)).not.toContain('我的半句');
    },{gate:i=>gates[i].pending});
  } finally { gates.forEach(g=>g.release()); }
});

test('用户开启后合并预生成，新思路参考当前问答，独立首问不搬运原文', async({page})=>{
  await fixture(page,async calls=>{
    await createRegion(page,'光与曝光');
    await page.getByRole('button',{name:/^设置/}).click();
    await page.getByRole('navigation',{name:'设置分类'}).getByRole('button',{name:'意图识别'}).click();
    await page.screenshot({path:artifact('settings-overview.png')});
    await page.getByText('高级设置',{exact:true}).click();
    await expect(page.getByLabel('分支首问补全')).toHaveValue('click');
    await expect(page.getByLabel('子节点方向预测')).toHaveValue('click');
    await expect(page.getByLabel('新思路名称补全')).toHaveValue('off');
    await expect(page.getByLabel('新思路首问补全')).toHaveValue('off');
    await page.getByLabel('分支首问补全').selectOption('auto');
    await page.getByLabel('子节点方向预测').selectOption('auto');
    await page.getByLabel('新思路名称补全').selectOption('click');
    await page.getByLabel('新思路首问补全').selectOption('auto');
    await page.getByLabel('虚节点数量').selectOption('2');
    await buttons(page,'关闭设置').click();
    await send(page,question,'先看物体');
    const input=composer(page);
    await expect(input).toHaveAttribute('placeholder',next);
    await branch(page).click();
    await expect(nodes(page)).toHaveCount(2);
    await expect(input).toHaveAttribute('placeholder',phrase);
    await buttons(page,'取消分支').click();
    await rootAction(page,'新思路');
    const name=page.getByRole('textbox',{name:'思路名称'});
    await expect(name).toHaveAttribute('placeholder','相机的曝光原理');
    await name.press('Enter');
    await expect(name).toHaveValue('相机的曝光原理');
    await name.fill('怎样拍日落');
    await buttons(page,'开始对话').click();
    await expect(currentTitle(page)).toHaveText('怎样拍日落');
    await expect(input).toHaveAttribute('placeholder','拍摄夜景时怎样控制曝光？');
    await expect(answers(page)).toHaveCount(0);
    const intent=calls.filter(c=>c.system.startsWith('INTENT_'));
    expect(intent.map(c=>c.system)).toEqual(['INTENT_COMBINED_JSON','INTENT_NAME_JSON','INTENT_OPENING_JSON']);
    for (const text of [question,'物体投下的影子']) {
      expect(JSON.stringify(intent[1])).toContain(text);
      expect(JSON.stringify(intent[2])).not.toContain(text);
    }
    expect(JSON.stringify(intent[2])).toContain('怎样拍日落');
  },{fromChat:true});
});

registerSelectionCases();
test.describe('安卓触控预测', registerPhoneIntent);
