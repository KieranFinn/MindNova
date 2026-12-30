import { expect, type Page } from '@playwright/test';
import { draw, forward, test } from './graphics';
import { composer, createRegion, currentTitle, send } from './helpers';

import { androidChannel } from './androidChannel';

async function android(page: Page) {
  await androidChannel(page);
  await page.goto('/');
  await createRegion(page, '海岸观测与实验条件的记录');
}

const back = (page: Page) => page.evaluate(() => window.dispatchEvent(new CustomEvent('shell', { detail: 'back' })));
test.use({ viewport: { width: 320, height: 720 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });

test('移动端返回逐层关闭路径、图谱全屏和工具抽屉，草稿原样保留', async ({ page }) => {
  await android(page);
  const input = composer(page);
  await input.fill('第一行');
  await input.press('Enter');
  const pathButton = page.getByRole('button', { name: '查看完整路径' });
  expect((await pathButton.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  const title = await pathButton.locator('span').first().boundingBox();
  const progress = await page.locator('.conversation-header .depth-label').boundingBox();
  const header = await page.locator('.conversation-header').boundingBox();
  expect(title!.y + title!.height).toBeLessThanOrEqual(progress!.y + 1);
  expect(progress!.y + progress!.height).toBeLessThan(header!.y + header!.height);
  await pathButton.tap();
  await expect(page.getByRole('dialog', { name: '完整路径' })).toBeVisible();
  await back(page);
  await expect(page.locator('dialog:modal')).toHaveCount(0);
  await page.getByRole('button', { name: '打开探索工具' }).tap();
  const graph = page.locator('.graph-section');
  await expect(graph.locator('.graph-help, .shelf-empty')).toHaveCount(0);
  await expect(graph.getByText('自由区', { exact: true })).toBeVisible();
  await graph.getByRole('button', { name: '全屏', exact: true }).tap();
  await expect(graph).toHaveClass(/graph-full/);
  await back(page);
  await expect(graph).not.toHaveClass(/graph-full/);
  await expect(page.locator('.right-sidebar')).toBeVisible();
  await back(page);
  await expect(page.locator('.right-sidebar')).toBeHidden();
  await expect(input).toHaveValue('第一行\n');
  await expect(page.locator('.message.user')).toHaveCount(0);
});

test('回放里打开跟学选择窗，按一次返回只关选择窗', async ({ page }) => {
  await android(page);
  await send(page, '怎样记录潮汐变化？');
  await page.getByRole('button', { name: '打开探索工具' }).tap();
  await page.locator('.graph-section').getByRole('button', { name: '回放' }).tap();
  const replay = page.locator('dialog.replay');
  await replay.getByRole('button', { name: '导出跟学' }).tap();
  await expect(page.locator('dialog:modal')).toHaveCount(2);
  await back(page);
  await expect(page.locator('dialog:modal')).toHaveCount(1);
  await expect(replay).toBeVisible();
  await page.setViewportSize({ width: 320, height: 285 });
  await expect(replay.getByRole('searchbox')).toBeInViewport({ ratio: 1 });
  await expect.poll(() => replay.locator('.graph-canvas').evaluate(el => el.clientHeight)).toBeGreaterThanOrEqual(144);
  await back(page);
  await expect(replay).toBeHidden();
  await expect(page.locator('.right-sidebar')).toBeVisible();
});

test.describe('外接键盘和鼠标', () => {
  test.use({ hasTouch: false });
  test('安卓即使能悬停，回车也只换行，选字不提交', async ({ page }) => {
    await android(page);
    expect(await page.evaluate(() => matchMedia('(hover:hover)').matches)).toBe(true);
    const input = composer(page);
    await input.fill('待核对');
    await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
    await expect(input).toHaveValue('待核对');
    await input.press('Enter');
    await expect(input).toHaveValue('待核对\n');
    await expect(page.locator('.message.user')).toHaveCount(0);
  });
});

test('停靠图解可单步、展开、旋转和追问，保留同一画布与未发送的文字', async ({ page }) => {
  await android(page);
  await draw(page, '观察两次标记的移动距离');
  const figure = page.locator('figure[data-figure-id]').first();
  const canvas = figure.locator('canvas[role=img]');
  const first = await canvas.elementHandle();
  const progress = figure.getByLabel('演示进度');
  const button = (name: string) => figure.getByRole('button', { name, exact: true });
  await composer(page).fill('这一步为什么变化？');
  await button('边看边聊').tap();
  const sheet = page.locator('.interaction-sheet');
  await expect(sheet).toBeVisible();
  await expect(button('全屏查看')).toBeVisible();
  await button('更多').tap();
  const controls = sheet.locator('.figure-timeline :is(button,select,input)');
  expect(await controls.count()).toBeGreaterThan(8);
  expect(await controls.evaluateAll(items => items.every(item => item.clientWidth >= 44 && item.clientHeight >= 44))).toBe(true);
  await button('下一步').tap();
  await expect(progress).toHaveValue('1000');
  await button('全屏查看').tap();
  await expect(page.locator('dialog:modal')).toHaveCount(1);
  await back(page);
  await expect(page.locator('dialog:modal')).toHaveCount(0);
  await expect(sheet).toBeVisible();
  await page.setViewportSize({ width: 800, height: 360 });
  const grip = page.locator('.interaction-divider');
  await expect(grip).toHaveAttribute('aria-valuenow', '400');
  // 手指落点偏离中心线 18px，旋转时仍以手指落点为准。取消手势后宽度不落盘。
  const finger = await page.context().newCDPSession(page);
  await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 418, y: 180 }] });
  await finger.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 448, y: 180 }] });
  await expect(grip).toHaveAttribute('aria-valuenow', '370');
  await finger.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  await expect(grip).toHaveAttribute('aria-valuenow', '400');
  await finger.detach();
  await page.setViewportSize({ width: 320, height: 720 });
  await expect(sheet).toBeVisible();
  await expect(progress).toHaveValue('1000');
  expect(await canvas.evaluate((current, original) => current === original, first)).toBe(true);
  await button('问这张图').tap();
  await expect(sheet).toBeHidden();
  await expect(composer(page)).toBeFocused();
  await expect(composer(page)).toHaveValue('这一步为什么变化？');
  await expect(page.locator('.message.user')).toHaveCount(1);
  // 原生 WebView 按键盘之上的可用区域重新测量。附图与输入行必须同时可操作。
  await page.setViewportSize({ width: 320, height: 285 });
  await expect(page.locator('.send-button')).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: '取消附带图示' })).toBeInViewport({ ratio: 1 });
  await expect(composer(page)).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: '取消附带图示' }).tap();
  await expect(composer(page)).toHaveValue('这一步为什么变化？');
});

test.describe('手机阅读图解', () => {
  test.use({ example: 'solar', viewport: { width: 740, height: 348 } });
  test('横屏画布和播放键同时可见，完整讲解跳转后旋转仍对应原步骤', async ({ page }) => {
    await android(page);
    await send(page, '怎样比较两次位置的变化？');
    await page.getByRole('button', { name: '图解', exact: true }).tap();
    const board = page.locator('.figure-body').first();
    await expect(board).toHaveAttribute('data-ready', 'true');
    const stage = board.locator('.figure-stage');
    const play = board.locator('.figure-go');
    await expect(stage).toBeInViewport({ ratio: .98 });
    await expect(play).toBeInViewport({ ratio: 1 });
    await board.getByRole('button', { name: '全屏查看' }).tap();
    await board.getByRole('button', { name: '完整讲解' }).tap();
    const last = board.locator('.lesson-jump').last();
    await last.tap();
    await expect(last).toHaveAttribute('aria-current', 'step');
    await expect(board.getByLabel('演示进度')).toHaveValue('2000');
    await expect(stage).toBeInViewport({ ratio: .98 });
    await expect(play).toBeInViewport({ ratio: 1 });
    await page.setViewportSize({ width: 365, height: 715 });
    await expect(last).toBeInViewport({ ratio: 1 });
    await expect(last).toHaveAttribute('aria-current', 'step');
    await expect(play).toBeInViewport({ ratio: 1 });
    await back(page);
    await expect(page.locator('dialog:modal')).toHaveCount(0);
    await expect(board.getByLabel('演示进度')).toHaveValue('2000');
  });
});

test.describe('手机做题', () => {
  test.use({ example: 'practice', viewport: { width: 752, height: 350 } });
  test('生题停在题干，答后并排看解析和新题，旋转不重复作答', async ({ page }) => {
    await android(page);
    await send(page, '怎样求再增加两个后的数量？');
    await page.getByRole('button', { name: '生题', exact: true }).tap();
    const card = page.locator('.practice-card');
    const question = card.locator('.practice-question');
    const choices = card.locator('.practice-option');
    await expect(question).toContainText('开始有 0 个');
    await expect(question).toBeInViewport({ ratio: 1 });
    await expect(choices.last()).toBeInViewport({ ratio: 1 });
    const version = Number(await card.getAttribute('data-revision'));
    await choices.filter({ has: page.getByText('1', { exact: true }) }).tap();
    await expect(card).toHaveAttribute('data-revision', String(version+1));
    await expect(card.locator('.practice-feedback-number')).toHaveText('第 1 题');
    await expect(card.locator('.practice-result')).toBeInViewport({ ratio: 1 });
    await expect(question).toBeInViewport({ ratio: 1 });
    const left = await card.locator('.practice-feedback').boundingBox();
    expect((await question.boundingBox())!.x).toBeGreaterThan(left!.x+left!.width);
    await page.setViewportSize({ width: 320, height: 638 });
    await expect(card.locator('.practice-track')).toContainText('第 2 题');
    await expect(card).toHaveAttribute('data-revision', String(version+1));
    expect(await choices.evaluateAll(all => all.every(item => item.clientHeight >= 44))).toBe(true);
  });
});

test('横屏收回常驻栏，键盘压缩后能读两行输入，折返保留草稿', async ({ page }) => {
  await android(page);
  const input = composer(page);
  const draft = '第一行对照\n第二行条件';
  await input.fill(draft);
  await page.setViewportSize({ width: 840, height: 380 });
  await expect(page.locator('.left-sidebar')).toBeHidden();
  await page.getByRole('button', { name: '打开区域栏' }).tap();
  const drawer = page.locator('.left-sidebar');
  await expect(drawer).toBeVisible();
  const regions = drawer.locator('.region-section'), tree = drawer.locator('.tree-section');
  const menu = drawer.locator('.settings-button');
  await expect(menu).toBeInViewport({ ratio:1 });
  await expect(tree.locator('.shelf-heading')).toBeInViewport({ ratio:1 });
  const box = (await regions.boundingBox())!;
  expect((await tree.boundingBox())!.x).toBeGreaterThanOrEqual(box.x + box.width - 1);
  await drawer.getByRole('button', { name:'＋ 新建' }).tap();
  await expect(drawer.locator('.create-region-form input')).toBeInViewport({ ratio:1 });
  await drawer.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect(tree.locator('.tree-row.active')).toBeInViewport({ ratio:1 });
  await back(page);
  await input.tap();
  await page.setViewportSize({ width: 780, height: 218 });
  await expect(input).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.send-button')).toBeInViewport({ ratio: 1 });
  await expect.poll(() => input.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 360, height: 720 });
  await expect(input).toHaveValue(draft);
  await expect(page.locator('.message.user')).toHaveCount(0);
});

test('设置在手机逐层返回，软键盘不挡输入，换字号再打开仍生效', async ({ page }) => {
  await android(page);
  const open = async () => {
    await page.getByRole('button', { name: '打开区域栏' }).tap();
    await page.locator('.settings-button').tap();
  };
  await open();
  const modal = page.getByRole('dialog', { name: '设置', exact: true });
  const section = (key: string) => modal.locator('button[data-page="' + key + '"]').tap();
  await section('model');
  await modal.locator('label.choice').filter({ hasText: '接入真正的模型' }).tap();
  const field = modal.locator('.settings-panel input[placeholder]:visible').last();
  await field.fill('mobile-model');
  await page.setViewportSize({ width: 320, height: 332 });
  await expect(field).toBeInViewport({ ratio: .99 });
  await page.setViewportSize({ width: 320, height: 720 });
  await back(page);
  await expect(modal.getByRole('navigation')).toBeVisible();
  await section('model');
  await expect(field).toHaveValue('mobile-model');
  await modal.getByRole('button', { name: '返回设置' }).tap();
  await section('appearance');
  await expect(modal.locator('.size-row')).toHaveCount(4);
  for (const picker of await modal.locator('.size-row select').all()) await picker.selectOption('150');
  await back(page);
  await expect(modal.getByRole('navigation')).toBeVisible();
  await back(page);
  await expect(modal).toBeHidden();
  await page.reload();
  await expect(page.locator('body')).toHaveAttribute('data-large-map-text', '');
  await page.getByRole('button', { name: '打开探索工具' }).tap();
  const tabs = page.locator('.star-switch > button');
  await expect(tabs).toHaveCount(3);
  await expect(page.getByLabel('图谱视图')).toHaveCount(0);
  await expect.poll(() => tabs.evaluateAll(items => items.every(item => item.scrollWidth <= item.clientWidth + 1))).toBe(true);
  await back(page);
  await open();
  await section('appearance');
  await expect(modal.locator('.size-row select').first()).toHaveValue('150');
  await modal.getByRole('button', { name: '重置字号' }).tap();
  await expect(page.locator('body')).not.toHaveAttribute('data-large-map-text', '');
});

test('窄屏宽表、公式和代码各自横滑，选句分支不复用整篇回答', async ({ page }) => {
  await android(page);
  await send(page, '潮汐观测要怎样记录？');
  const phrase = '测量时保留水位基准。';
  const text = [
    '**' + phrase + '** 并记下采样位置。', '',
    '| 站点 | 潮时 | 水位 | 风向 | 能见度 | 采样员 |', '|---|---|---|---|---|---|',
    '| 北侧 | 07:25 | 3.15 | 北 | 2.5 km | 甲 |', '',
    '```javascript', 'const samples = observations.map(row => row.height - baseline);', '```', '',
    '$$', '1 + 2 + 3 + 4 + 5 + 6 + 7 + 8 + 9 + 10 + 11 + 12 + 13 + 14', '$$',
  ].join('\n');
  await page.route(/\/nodes\/[^/]+\/messages(?:\?|$)/, async route => {
    const response = await forward(route);
    const rows = await response.json();
    for (const row of rows) if (row.role === 'assistant') row.content = text;
    await route.fulfill({ response, json: rows });
  });
  await page.reload();
  const message = page.locator('.message.assistant .markdown');
  for (const selector of ['table', 'pre', '.katex-display']) {
    const block = message.locator(selector);
    await expect(block).toBeVisible();
    await expect.poll(() => block.evaluate(el => { el.scrollLeft = 100; return el.scrollLeft; })).toBeGreaterThan(0);
  }
  await expect(message.locator('.code-block')).toHaveAttribute('data-language', 'javascript');
  const selected = message.locator('strong').first();
  await selected.scrollIntoViewIfNeeded();
  await selected.evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
  });
  const split = page.getByRole('button', { name: '就这句分支' });
  await expect(split).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.message-scroll .selection-toolbar')).toHaveCount(0);
  await split.tap();
  await expect(page.locator('.intent-source')).toHaveText(phrase);
  await expect(page.locator('.message.user')).toHaveCount(1);
});

test('窄屏查找和新建区域能在软键盘上方操作，不会覆盖对话草稿', async ({ page }) => {
  await android(page);
  await send(page,'什么时候可以观察到满月？');
  await composer(page).fill('未发送的问题');
  const button = (name:string) => page.getByRole('button',{ name, exact:true });
  await button('搜索全部对话').tap();
  const input = page.getByRole('combobox', { name:'查找正文' });
  await input.fill('满月');
  const results = page.getByRole('option');
  for (const [width, height] of [[333,328],[766,179],[844,118]]) {
    await page.setViewportSize({ width,height });
    await expect(input).toBeInViewport({ ratio:1 });
    await expect(results.first()).toBeInViewport({ ratio:1 });
    await expect(button('当前对话')).toBeInViewport({ ratio:1 });
    await expect(button('关闭查找对话')).toBeInViewport({ ratio:1 });
  }
  await button('清空查找内容').tap();
  await expect(input).toBeFocused();
  await expect(results).toHaveCount(0);
  await button('当前对话').tap();
  await input.fill('满月');
  await results.filter({ hasText:'你 #1' }).tap();
  await page.setViewportSize({ width:320, height:672 });
  await expect(page.locator('.message.user.highlighted')).toContainText('满月');
  await expect(composer(page)).toHaveValue('未发送的问题');
  await page.locator('.regions-button').first().tap();
  await button('＋ 新建').tap();
  await page.locator('.create-region-form input').fill('海岛观测');
  await page.setViewportSize({ width:740, height:164 });
  await expect(button('创建区域')).toBeInViewport({ ratio:1 });
  await button('创建区域').tap();
  await page.setViewportSize({ width:320, height:672 });
  await expect(currentTitle(page)).toHaveText('海岛观测');
});

test('横屏键盘上方保留首个命中和翻页，长摘要也能看到关键词', async ({ page }) => {
  await android(page);
  await page.route('**/search/messages', route => {
    const { query, offset, limit } = route.request().postDataJSON();
    const items = Array.from({ length: limit }, (_, i) => ({
      messageId:'hit-' + (i + offset), seq:i + offset + 1, role:'assistant',
      title:'海水的变化', before:'选择一个固定位置，观察不同季节每天早晚海面的变化趋势，比较',
      match:query, after:'时刻与月相的关联，如何通过长期记录比较两处观测点的数据？',
    }));
    return route.fulfill({ json:{ items, more:offset === 0 } });
  });
  await page.getByRole('button',{ name:'搜索全部对话' }).tap();
  await page.getByRole('combobox',{ name:'查找正文' }).fill('涨潮');
  await page.setViewportSize({ width:844, height:118 });
  const hit = page.getByRole('option').first();
  await expect(hit).toBeInViewport({ ratio:1 });
  await expect(hit.locator('mark')).toBeInViewport({ ratio:1 });
  await page.getByRole('button',{ name:'下一页' }).tap();
  await expect(hit).toContainText('#25');
  await expect(hit.locator('mark')).toBeInViewport({ ratio:1 });
  await page.getByRole('button',{ name:'上一页' }).tap();
  await expect(hit).toContainText('#1');
});

test('对话工具细排但好点，展开节点仍能逐层看问答，收回保留草稿', async ({page})=>{
  await android(page);
  await send(page, '为什么影子有时很长，有时很短？');
  const input = composer(page);
  await input.fill('打算追问高度');
  const branch = page.locator('.message-actions > .branch-button').last();
  await expect(branch).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
  for (const control of [branch, page.locator('.composer-row .send-button')]) {
    const rect = await control.boundingBox();
    expect(Math.min(rect!.height,rect!.width)).toBeGreaterThanOrEqual(44);
  }
  const line=page.locator('.context-line');
  expect((await line.boundingBox())!.height).toBeLessThanOrEqual(36);
  const calls:string[]=[];
  page.on('request', r=>{ if(r.method()==='POST' && /\/(intent|messages|practices)(\?|$)/.test(r.url())) calls.push(r.url()); });
  const receipt = page.locator('.audit-receipt');
  await expect(receipt.locator('summary .message-meta')).toContainText('MindNova');
  await receipt.getByText('依据', { exact:true }).tap();
  await expect(receipt.locator('.audit-panel')).toContainText('只有这个问题本身');
  await receipt.locator(':scope > summary').tap();
  await line.tap();
  const menu=page.locator('.context-parts');
  await expect(menu.locator('.node-section[open]')).toHaveCount(0);
  await menu.locator('.node-overview > summary').tap();
  const pair=menu.locator('.node-overview .node-pair');
  await expect(pair.locator('summary > span')).toHaveCount(2);
  await pair.locator('summary').tap();
  await expect(pair).toHaveAttribute('open','');
  await menu.locator('.node-input > summary').tap();
  await expect(menu.locator('.node-input')).toContainText('打算追问高度');
  expect(await menu.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  await line.tap();
  await expect(input).toHaveValue('打算追问高度');
  expect(calls).toEqual([]);
});
