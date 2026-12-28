import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { artifact, createRegion, nodeId, regionId, selectText, send } from './helpers';

const dialog = (page: Page) => page.getByRole('dialog', { name: '图示' });
async function open(page: Page) {
  await selectText(page, page.locator('.message.assistant .markdown p').last(), 74);
  await page.getByRole('button', { name: '画图', exact: true }).click();
  await click(page, '查看全部候选');
  await expect(dialog(page)).not.toContainText('仅查找所选文字');
}
const button = (page: Page, name: string) => dialog(page).getByRole('button', { name, exact: true });
const click = (page: Page, name: string) => button(page, name).click();
const candidate = (page: Page) => dialog(page).locator('.diagram-option').first();

async function downloadFile(page: Page, path: string) {
  const pending = page.waitForEvent('download');
  await click(page, '导出 HTML');
  const download = await pending;
  expect(download.suggestedFilename()).toMatch(/^MindNova .*\.html$/);
  await download.saveAs(path);
  return readFile(path, 'utf8');
}

test('P01 · 先确认再保存，换图和定位原文，重复导出单文件，断网禁脚本可读可打印', async ({ page, context }) => {
  await page.goto('/');
  await createRegion(page, '步长与噪声');
  const region = await regionId(page, '步长与噪声');
  const node = await nodeId(page, '步长与噪声');
  const endpoint = `/api/v1/nodes/${node}/diagrams`;
  const calls: string[] = [];
  page.on('request', (item) => {
    if (item.method() === 'POST' && item.url().endsWith(endpoint)) calls.push(item.postDataJSON().mode);
  });
  await send(page, '1. 抽样 & 记录 🌱\n2. 计算 <script>alert("x")</script>\n3. 观察损失');
  await open(page);
  await expect(candidate(page)).toContainText('流程图');
  await candidate(page).click();
  await expect(dialog(page).getByRole('region', { name: '确认范围' })).toContainText('观察损失');
  await expect(dialog(page)).toContainText('不调用模型');
  await click(page, '取消');
  await expect(candidate(page)).toBeVisible();
  expect(calls).toEqual([]);
  expect(await (await page.request.get(endpoint)).json()).toEqual([]);
  await candidate(page).click();
  await click(page, '确认生成');
  await expect(dialog(page).getByRole('img')).toBeVisible();
  await expect(dialog(page).locator('svg rect')).toHaveCount(3);
  await expect(dialog(page).locator('script')).toHaveCount(0);
  await click(page, '放大图示');
  await expect(button(page, '还原图示')).toHaveText('120%');
  await click(page, '还原图示');
  await dialog(page).getByText('文字版').click();
  await expect(dialog(page).locator('li').first()).toContainText('🌱');
  await expect(dialog(page)).toHaveCSS('opacity', '1');
  await page.screenshot({ path: artifact('流程图和文字说明.png') });
  const path = artifact('步长与噪声.html');
  const html = await downloadFile(page, path);
  expect(html).toMatch(/&lt;script&gt;alert/);
  expect(html).toContain('🌱');
  for (const excluded of [node, region, '<script', '<iframe', 'https:', 'http:', 'javascript:']) expect(html).not.toContain(excluded);
  expect(await downloadFile(page, artifact('再次导出.html'))).toEqual(html);
  await click(page, '另选图种');
  await dialog(page).getByRole('combobox', { name: '图种' }).selectOption('hierarchy');
  await click(page, '确认生成');
  await expect(dialog(page).locator('svg rect')).toHaveCount(4);
  await dialog(page).getByRole('button', { name: /定位第 .* 条提问/ }).click();
  await expect(page.locator('.message.user .highlight-flash')).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
  await page.reload();
  await open(page);
  await dialog(page).getByRole('button', { name: '已保存 · 2' }).click();
  await expect(dialog(page).locator('.diagram-option')).toHaveCount(2);
  await candidate(page).click();
  await expect(dialog(page).locator('.diagram-name')).toContainText('层级图');
  await click(page, '另选图种');
  await expect(dialog(page).getByRole('combobox', { name: '图种' })).toHaveValue('hierarchy');
  await expect(dialog(page).locator('.diagram-material')).toContainText('🌱');
  await click(page, '取消');
  await expect(dialog(page).locator('.diagram-name')).toContainText('层级图');
  await click(page, '关闭图示');
  await page.getByRole('button', { name: '回放', exact: true }).click();
  await page.getByRole('list', { name: '全部步骤' }).getByRole('button', { name: /保存流程图/ }).click();
  await expect(page.locator('.replay .diagram-reader svg rect')).toHaveCount(3);
  expect(calls).toEqual(['local', 'local']);

  await context.setOffline(true);
  const requests: string[] = [];
  page.on('request', (request) => { if (/^https?:/.test(request.url())) requests.push(request.url()); });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setScriptExecutionDisabled', { value: true });
  await page.goto(pathToFileURL(path).toString());
  await expect(page.locator('h1')).toContainText('步长与噪声');
  await expect(page.locator('figure svg text').filter({ hasText: '🌱' })).toBeVisible();
  await expect(page.locator('script,iframe,object,img,a,link')).toHaveCount(0);
  await expect(page.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveAttribute('content', /default-src 'none'/);
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('li').last()).toContainText('观察损失');
  await page.screenshot({ path: artifact('离线打开图示.png'), fullPage: true });
  expect(requests).toEqual([]);
});

test('P01 · 窄屏选择原文，材料不足时不生成，指定消息可调成表格和关系图', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '绘图原文');
  await send(page, '噪声');
  await open(page);
  await expect(dialog(page)).toContainText('材料还不够');
  await expect(button(page, '确认生成')).toHaveCount(0);
  await click(page, '关闭图示');
  await page.setViewportSize({ width: 390, height: 844 });
  await send(page, '样本影响梯度，梯度影响步长，最后再讨论不选这段');
  await page.locator('.message.user .markdown p').last().hover({ trial: true });
  await selectText(page, page.locator('.message.user .markdown p').last(), 186);
  await page.getByRole('button', { name: '画图', exact: true }).click();
  await expect(dialog(page)).toContainText('仅查找所选文字');
  await candidate(page).click();
  const source = dialog(page).locator('.diagram-material');
  await expect(source).toContainText('样本影响梯度');
  await expect(source).not.toContainText('不选这段');
  await click(page, '确认生成');
  await dialog(page).getByRole('button', { name: /定位第 .* 条提问/ }).click();
  await expect.poll(() => page.evaluate(() => CSS.highlights?.get('evidence')?.size)).toBe(1);
  await open(page);
  await click(page, '选择消息');
  const checks = dialog(page).getByRole('checkbox');
  await expect(checks).toHaveCount(4);
  await checks.nth(0).check();
  await checks.nth(2).check();
  await click(page, '在选中消息中查找');
  await candidate(page).click();
  await expect(dialog(page)).toContainText('用下面 2 段原文');
  await dialog(page).getByRole('combobox', { name: '图种' }).selectOption('comparison');
  await click(page, '确认生成');
  await expect(dialog(page).getByRole('table')).toContainText('噪声');
  await click(page, '另选图种');
  await dialog(page).getByRole('combobox', { name: '图种' }).selectOption('relation');
  await click(page, '确认生成');
  await expect(dialog(page).getByRole('img')).toBeVisible();
  await expect(dialog(page).locator('path[marker-end]')).toHaveCount(0);
  await expect(dialog(page)).toHaveCSS('opacity', '1');
  const fits = await dialog(page).evaluate((body) => body.scrollWidth <= body.clientWidth + 1);
  expect(fits).toBe(true);
  await page.screenshot({ path: artifact('窄屏图示.png') });
});

test('P01 · 模型和保存失败保留原结果，不重试、不离开页面', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '绘图失败恢复');
  await send(page, '1. 取样\n2. 记录差异');
  await page.route('**/diagrams/preview', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: {
      ...await response.json(), model: { name: '演示专用', model: 'test', remote: true, available: true, maxCalls: 1 },
    } });
  });
  let failed = 0;
  await page.route('**/diagrams', async (route) => {
    const request = route.request();
    if (request.method() === 'POST' && request.postDataJSON().mode === 'model') {
      failed++;
      await route.fulfill({ status: 502, json: { detail: '模型返回的图示未通过检查' } });
    } else await route.continue();
  });
  await open(page);
  await candidate(page).click();
  await click(page, '确认生成');
  await expect(dialog(page).locator('.diagram-reader')).toBeVisible();
  await page.route('**/diagrams/*/export', async (route) => {
    await route.fulfill({ status: 404, json: { detail: '图示不存在' } });
  });
  await click(page, '导出 HTML');
  await expect(dialog(page).getByRole('alert')).toContainText('图示不存在');
  await click(page, '另选图种');
  await dialog(page).getByRole('combobox', { name: '绘制方式' }).selectOption('model');
  await expect(dialog(page)).toContainText('演示专用 · test');
  await expect(dialog(page)).toContainText('最多调用 1 次');
  await expect(dialog(page)).toContainText('可能产生费用');
  expect(failed).toBe(0);
  await click(page, '确认生成');
  await expect(dialog(page).getByRole('alert')).toContainText('未通过检查');
  await expect(dialog(page).locator('.diagram-material')).toContainText('取样');
  await click(page, '取消');
  await expect(candidate(page)).toBeVisible();
  await click(page, '已保存 · 1');
  await candidate(page).click();
  await expect(dialog(page).locator('.diagram-reader')).toContainText('记录差异');
  expect(failed).toBe(1);
});

test('P01 · 多分叉层级、宽字母和截取提示，小屏直接展开文字版', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '结构总览');
  const labels = ['WM'.repeat(32), '👩🏽‍🔬'.repeat(10), ...Array.from({ length: 9 }, (_, i) => '部件' + (i + 1))];
  await send(page, '装置包括' + labels.join('、') + '补充'.repeat(2400) + '未被选中的部分');
  await open(page);
  await candidate(page).click();
  await expect(dialog(page)).toContainText('长消息仅使用上面列出的文字');
  await expect(dialog(page)).not.toContainText('未被选中的部分');
  await click(page, '确认生成');
  const reader = dialog(page).locator('.diagram-reader');
  const drawing = reader.getByRole('img');
  await expect(drawing.locator('rect')).toHaveCount(12);
  await expect(drawing.locator('path[marker-end]')).toHaveCount(11);
  const overflow = await drawing.locator('g text').evaluateAll((items) => items.some((text) =>
    (text as SVGTextElement).getComputedTextLength() > 208));
  expect(overflow).toBe(false);
  await expect(dialog(page)).toHaveCSS('opacity', '1');
  await page.screenshot({ path: artifact('多分叉图示.png') });
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(reader.locator('details')).toHaveAttribute('open', '');
  await expect(reader.locator('li')).toHaveCount(11);
  await expect(reader.locator('li').first()).toContainText(labels[0]);
  await expect.poll(() => dialog(page).evaluate((body) => body.scrollWidth <= body.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: artifact('多分叉窄屏.png') });
  await reader.getByText('文字版').click();
  await expect(reader.locator('li').first()).toBeHidden();
});

test('P01 · 停止模型绘制后保留确认范围，可立即换回本地生成', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '暂停图示');
  await send(page, '1. 配置模型\n2. 准备输出');
  await page.route('**/diagrams/preview', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: {
      ...await response.json(), model: { name: '停止测试', model: 'test', remote: true, available: true, maxCalls: 1 },
    } });
  });
  let calls = 0;
  let cancelled = 0;
  let id: string | undefined;
  await page.route('**/diagrams', async (route) => {
    const request = route.request();
    if (request.method() === 'POST' && request.postDataJSON().mode === 'model') {
      calls++;
      id = request.postDataJSON().requestId;
      return;
    }
    await route.continue();
  });
  await page.route('**/operations/*/cancel', async (route) => {
    if (route.request().url().endsWith('/' + id + '/cancel')) cancelled++;
    await route.fulfill({ json: { state: 'cancelled' } });
  });
  await open(page);
  await candidate(page).click();
  const mode = dialog(page).getByRole('combobox', { name: '绘制方式' });
  await mode.selectOption('model');
  await click(page, '确认生成');
  await expect.poll(() => calls).toBe(1);
  await click(page, '停止绘制');
  await expect(dialog(page).getByRole('alert')).toHaveText('已停止绘制');
  await expect(dialog(page).locator('.diagram-material')).toContainText('准备输出');
  expect(cancelled).toBe(1);
  await mode.selectOption('local');
  await click(page, '确认生成');
  await expect(dialog(page).getByRole('img')).toBeVisible();
  expect(calls).toBe(1);
});
