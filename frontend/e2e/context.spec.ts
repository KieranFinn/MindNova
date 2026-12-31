import { expect, test, type Page } from '@playwright/test';
import { composer, createRegion, currentTitle, selectTreeNode, send } from './helpers';

const line = (page: Page) => page.locator('.context-line');
const rows = (page: Page) => page.locator('.node-input article');
const meter = (page: Page) => line(page).getByRole('progressbar');

/** 记下发过的估算请求，和有没有调过模型。 */
function watch(page: Page) {
  const asked: string[] = [];
  page.on('request', (request) => { if (request.url().endsWith('/context/estimate')) asked.push((request.postDataJSON() as { question: string }).question); });
  return asked;
}

test('监督条：发之前就看得到会带什么，打字停下来才算，点来源能跳过去', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '监督条');
  await expect(meter(page)).toHaveText('0 / 16,000');
  await expect(meter(page)).toHaveAttribute('aria-valuenow','0');
  await expect(line(page)).toBeEnabled();
  await line(page).click();
  await expect(page.locator('.node-empty')).toContainText('本次没有带入历史问答');
  await line(page).click();
  await send(page, '步长怎么选');
  await expect(meter(page)).toHaveText(/^[1-9][\d,]* \/ 16,000$/);
  await expect(line(page).locator('i')).toBeVisible();
  // 只留一个整轮用时，首字和模型请求的细分在展开后看。
  await expect(line(page).locator('.context-timing')).toHaveText(/^本次回答 [\d.]+ 秒$/);
  await expect(line(page)).not.toContainText('首字');
  await line(page).click();
  await expect(page.locator('.node-runs .run-row').first()).toContainText('对话回答');
  await expect(page.locator('.node-runs .run-row').first()).toContainText('模型请求');
  await line(page).click();
  await page.getByRole('button', { name: '从这里分支' }).last().click();
  await page.getByRole('textbox', { name: '分支标题' }).fill('学习率');
  await page.getByRole('button', { name: '创建分支' }).click();
  await expect(currentTitle(page)).toHaveText('学习率');

  // 明确换题应排除旧内容。恢复原话题才应显示可追溯的来源。
  await composer(page).fill('换个话题，为什么天空是蓝的？');
  await expect(line(page)).toContainText('这一问不带上文');
  await line(page).click();
  await expect(page.locator('.node-input')).toContainText('换个话题，为什么天空是蓝的？');
  await expect(rows(page)).toHaveCount(0);
  await expect(page.locator('.node-preview')).not.toContainText('步长怎么选');
  await line(page).click();
  await expect(rows(page)).toHaveCount(0);
  await composer(page).clear();

  const asked = watch(page);
  const continuation = '接着刚才的步长，怎么衰减比较好';
  await composer(page).pressSequentially(continuation, { delay: 30 });
  await line(page).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText('步长怎么选');
  await expect(page.locator('.node-input')).toContainText(continuation);
  await expect.poll(() => asked[asked.length - 1]).toBe(continuation);
  expect(asked.length).toBeLessThan(4); // 不是每个字都去算一次

  await page.locator('.node-input > summary').click();
  await rows(page).getByRole('button', { name: /来源 · 监督条 #2/ }).click();
  await expect(currentTitle(page)).toHaveText('监督条');
  await expect(page.locator('.message.highlighted')).toContainText('步长怎么选');

  await selectTreeNode(page, '学习率');
  await expect(composer(page)).toHaveValue(continuation);
  await line(page).click();
  await expect(rows(page)).toHaveCount(1);
  const promised = (await meter(page).innerText()).split(' / ')[0];
  await line(page).click();
  await page.getByRole('button', { name: '发送', exact: true }).click();
  const receipt = page.locator('.receipt').last();
  await expect(receipt).toHaveText('依据：来源路径 2 条消息');
  await receipt.locator(':scope > summary').click();
  await expect(receipt.locator('.audit-source > summary').filter({hasText:'本次提问'})).toBeVisible();
  await expect(receipt.locator('.audit-quote')).toHaveCount(0);
  const group = receipt.locator('.audit-source').filter({ hasText: '监督条' });
  await group.locator(':scope > summary').click();
  await expect(group.locator('.audit-item')).toHaveCount(2);
  await expect(group.locator('.audit-quote')).toHaveCount(0);
  await group.locator('.audit-item > summary').filter({hasText:'提问'}).press('Enter');
  const source = group.locator('.audit-quote');
  await expect(source).toContainText('步长怎么选');
  await expect(receipt.locator('.audit-cost')).not.toBeVisible();
  await receipt.getByText('诊断', {exact: true}).click();
  await expect(receipt.locator('.audit-diagnostics')).toContainText(`输入估算 ${promised} / 16,000 token`);
  await composer(page).fill('继续写我的草稿');
  await source.click();
  await expect(currentTitle(page)).toHaveText('监督条');
  await expect(page.locator('.message.user.highlighted')).toContainText('步长怎么选');
  await selectTreeNode(page, '学习率');
  await expect(composer(page)).toHaveValue('继续写我的草稿');
});

test('上下文收起即停止交互，途中反向展开保留位置，减少动态时立即收起', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/');
  await createRegion(page, '展开范围');
  await send(page, '一条可核对的材料');
  await page.setViewportSize({ width: 650, height: 480 });
  const trigger = line(page);
  await trigger.click();
  await page.locator('.node-permissions > summary').click();
  const details = page.locator('.context-parts .audit-panel > details');
  await details.locator(':scope > summary').click();
  await expect(details.getByRole('button', {name:'排除来源', exact:true})).toBeVisible();
  await expect.poll(() => page.locator('.context-parts').evaluate(el => el.scrollHeight - el.clientHeight))
    .toBeGreaterThan(32);
  const before = await trigger.evaluate(async element => {
    const button = element as HTMLButtonElement;
    const parts = button.closest('.context-bar')!.querySelector<HTMLElement>('.context-parts')!;
    const fold = parts.closest<HTMLElement>('.fold')!;
    parts.scrollTop = 32;
    const offset = parts.scrollTop;
    button.click();
    await Promise.resolve();
    const blocked = fold.inert && fold.getAttribute('aria-hidden') === 'true';
    button.click();
    await Promise.resolve();
    return { blocked, active: !fold.inert, same: parts.isConnected, retained: offset === 32 && parts.scrollTop === offset };
  });
  expect(before).toEqual({ blocked: true, active: true, same: true, retained: true });
  await expect(details).toHaveAttribute('open');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await trigger.press('Enter');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  expect(await rows(page).count()).toBe(0);
  await trigger.press('Enter');
  await expect(rows(page)).not.toHaveCount(0);
  await expect(details).not.toHaveAttribute('open');
});

test('依据按节点收纳同一对话的六条历史消息，按需查看一条原文', async ({page}) => {
  await page.goto('/');
  await createRegion(page, '四轮齿比');
  for (const question of ['什么是齿比？', '前盘齿数增加会怎样？', '后轮转几圈？', '前后都是32齿呢？']) {
    await send(page, question);
  }
  const receipt = page.locator('.audit-receipt').last();
  await receipt.locator(':scope > summary').click();
  const sources = receipt.locator('.audit-source > summary');
  await expect(sources).toHaveText(['本次提问', '本节点 · 6 条']);
  await expect(receipt.locator('.audit-quote')).toHaveCount(0);
  await sources.first().click();
  await expect(receipt.locator('.audit-quote')).toContainText('前后都是32齿呢？');
  await sources.first().click();
  await sources.last().click();
  await expect(receipt.locator('.audit-item')).toHaveCount(6);
  await expect(receipt.locator('.audit-quote')).toHaveCount(0);
  await receipt.locator('.audit-item > summary').filter({hasText:'提问 · #3'}).click();
  await expect(receipt.locator('.audit-quote')).toContainText('前盘齿数增加会怎样？');
  await receipt.locator('.audit-quote').click();
  await expect(page.locator('.message.user.highlighted')).toContainText('前盘齿数增加会怎样？');
});

test('依据回执折返复用正文，收完释放，后续重开不遗留禁用状态', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/');
  await createRegion(page, '潮位记录');
  await send(page, '潮差是怎样量出来的？');
  const receipt = page.locator('.audit-receipt').last();
  const title = receipt.locator(':scope > summary');
  await title.press('Enter');
  await expect(receipt.locator('.audit-panel')).toBeVisible();
  const switched = await receipt.evaluate(async el => {
    const details = el as HTMLDetailsElement;
    const content = details.querySelector<HTMLElement>('.audit-panel')!;
    const toggle = (to: boolean) => new Promise<void>(resolve => {
      details.addEventListener('toggle', () => requestAnimationFrame(() => resolve()), { once: true });
      details.open = to;
    });
    await toggle(false);
    const inert = content.inert;
    await toggle(true);
    return [inert, content.isConnected, content.inert];
  });
  expect(switched).toEqual([true, true, false]);
  await title.press('Enter');
  await expect(receipt.locator('.audit-panel')).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await title.press('Enter');
  await expect(receipt.locator('.audit-panel')).toHaveJSProperty('inert', false);
  expect(await receipt.evaluate(el => el.getAnimations().length)).toBe(0);
});

test('监督条：放不下就说差多少；换节点马上换成那个节点的；算不出来不碍事', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '放不下');
  await composer(page).fill('长'.repeat(13_000));
  await expect(meter(page)).toHaveText(/13,\d{3} \/ 16,000/);
  await expect(line(page).locator('i')).toBeVisible();
  await composer(page).fill('长'.repeat(17_000));
  await expect(line(page)).toContainText(/超出约 1,\d{3} token，无法发送/);
  await expect(meter(page)).toHaveAttribute('aria-valuenow', '16000');
  await expect(page.locator('.context-bar')).toHaveClass(/over/);
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('太长');
  await expect(composer(page)).toHaveValue('长'.repeat(17_000)); // 字还在

  await composer(page).fill('');
  await expect(meter(page)).toHaveText('0 / 16,000');
  await page.route('**/context/estimate', (route) => route.fulfill({ status: 500, json: { detail: '算不出来' } }));
  await composer(page).fill('照样能问');
  await expect(line(page)).toHaveCount(0);
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await expect(page.locator('.message.assistant')).toContainText('照样能问');
});

test('展开显示整理进度、学习反馈与按来源计时，更新不重发模型请求', async ({page}) => {
  await page.goto('/');
  await createRegion(page,'光照与投影');
  await send(page,'影子长度怎样测量？');
  let finished = false, models = 0;
  page.on('request',r=>{
    if (r.method() === 'POST' && /\/(intent|messages|practices)(\?|$)/.test(r.url())) models++;
  });
  await page.route('**/context/estimate',async route=>{
    const req = route.request().postDataJSON();
    const response = await route.fetch();
    const json = await response.json();
    if (req.includePreview && json.preview) {
      Object.assign(json.preview, {
        progress:{seq:2,initial:'影子长度怎样测量？',question:'影子长度怎样测量？',
          answer:'### 观察步骤\n1. **保持光源不动**，测量影长。\n2. [改变角度](https://example.invalid) ![图](https://example.invalid/a.png)',
          goal:'弄清影响影长的因素',shift:'距离、角度',known:'固定光源后记录影长',open:'倾斜时怎么办？',
          topics:[{text:'如何只改变一个条件？',merges:2}]},
        feedback:[{concept:'相似三角形',observation:'独立验证',change:'已纠正'}],
        runs:[
          {seq:2,label:'节点整理 · 对话补全',kind:'local',model:'Qwen3.5-2B-Q4_K_M',status:'completed',
            elapsedMs:1570,firstMs:305,inferenceMs:1320},
          {seq:2,label:'图解与讲解',kind:'api',model:'示例模型',status:finished?'completed':'running',
            elapsedMs:finished?5117:730,firstMs:408,inferenceMs:null},
        ],
      });
    }
    await route.fulfill({response,json});
  });
  await line(page).click();
  const preview = page.locator('.node-preview');
  await expect(preview).toContainText('整理至 #2');
  await expect(page.locator('.context-parts .node-section > summary')).toHaveCount(4);
  await expect(page.locator('.node-section[open]')).toHaveCount(0);
  await expect(line(page).locator('i')).toHaveCSS('height','1px');
  await expect(line(page).locator('.context-meter')).toHaveCSS('box-shadow','none');
  await preview.locator('.node-overview > summary').press('Enter');
  await expect(preview.locator('.node-recent dl')).toBeHidden();
  await preview.locator('.node-progress > summary').click();
  await expect(preview).toContainText('距离 → 角度');
  await preview.locator('.node-recent > summary').click();
  await expect(preview.locator('.node-summary strong')).toHaveText('保持光源不动');
  await expect(preview.locator('.node-summary :is(img, a)')).toHaveCount(0);
  await preview.locator('.node-topics > summary').click();
  await expect(preview).toContainText('合并 2 次');
  await preview.locator('.node-feedback > summary').click();
  await expect(preview).toContainText('独立验证 · 已纠正');
  await preview.locator('.node-runs > summary').click();
  const stages = preview.locator('.run-row');
  await expect(stages).toHaveCount(3);
  await expect(stages.nth(1)).toContainText('首词 305 ms · 引擎 1.32 秒');
  await expect(stages.last()).toContainText('进行中');
  finished = true;
  await expect(stages.last()).toContainText('5.12 秒');
  await expect(stages.last()).not.toContainText('进行中');
  await expect(preview.locator('.node-runs')).toHaveAttribute('open');
  await expect(preview.locator('.node-progress')).toHaveAttribute('open');
  await expect(preview.locator('.node-input')).toContainText('影子长度怎样测量？');
  await expect(preview).not.toContainText('诊断');
  expect(models).toBe(0);
  await page.setViewportSize({width:346,height:860});
  await preview.locator('.node-input > summary').click();
  const pair = rows(page).first().locator('.node-pair');
  await expect(pair.locator('summary > span')).toHaveCount(2);
  await expect(pair.locator('summary > span > span').last()).toHaveCSS('white-space','nowrap');
  await pair.locator('summary').click();
  await expect(pair.locator('summary > span > span').last()).toHaveCSS('white-space','pre-wrap');
  await expect(line(page)).toContainText('本次回答');
  for (const item of [line(page),preview]) {
    await expect.poll(()=>item.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  }
});
