import { expect, test, type Page, type Route } from '@playwright/test';
import { answers, artifact, createRegion, currentTitle, selectText, send } from './helpers';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

/** 走完整的选文、取材与确认流程。这里要验证的是本地图示保存与找回。 */
async function confirmDiagram(page: Page, expected: string) {
  await selectText(page, answers(page).last().locator('.markdown p').last(), 74);
  await button(page, '画图').click();
  const dialog = page.getByRole('dialog', { name: '图示' });
  await expect(dialog).toContainText('仅查找所选文字');
  await dialog.getByRole('button', { name: '查看全部候选' }).click();
  await expect(dialog).not.toContainText('仅查找所选文字');
  await dialog.locator('.diagram-option').first().click();
  await expect(dialog.getByRole('region', { name: '确认范围' })).toContainText(expected);
  await expect(dialog.getByLabel('绘制方式')).toHaveValue('local');
  await expect(dialog).toContainText('不调用模型');
  await button(page, '确认生成').click();
}

/** 在引擎登记前按住第一份请求，浏览器停止后才放行。记录、取消和找回都走本机测试引擎。 */
async function holdFirst(page: Page, region: string) {
  await page.goto('/');
  await createRegion(page, region);
  await send(page, '一条用于追问的回答');
  const held = Promise.withResolvers<Route>();
  const sent: string[] = [];
  await page.route('**/follow-ups', route => {
    sent.push(route.request().postDataJSON().requestId);
    if (sent.length === 1) return held.resolve(route);
    return route.continue();
  });
  const bounds = await button(page, '追问建议').boundingBox();
  await button(page, '追问建议').click();
  const original = await held.promise;
  await expect(button(page, '追问建议')).toHaveCount(0);
  const stop = await button(page, '停止追问').boundingBox();
  expect(stop?.width).toBe(bounds?.width);
  expect(stop?.x).toBe(bounds?.x);
  const status = '/api/v1/operations/' + sent[0];
  const stopped = page.waitForResponse(response => response.url().endsWith(status + '/cancel'));
  const verified = page.waitForResponse(response => response.url().endsWith(status));
  async function finish() {
    const [stop, check] = await Promise.all([stopped, verified]);
    expect(stop.request().postDataJSON()).toEqual({ preventStart: true });
    expect([stop.status(), check.status()]).toEqual([200, 200]);
    const record = await stop.json();
    expect(record).toMatchObject({
      requestId: sent[0], state: 'cancelled', errorCode: 'cancelled_before_start', resultId: null,
    });
    expect(await check.json()).toEqual(record);
    // 只投递被按住的那一份，模拟请求已离开浏览器、比取消慢到达引擎。
    const late = await original.fetch();
    expect(late.status()).toBe(409);
    expect((await late.json()).detail.code).toBe('operation_cancelled');
    expect(await (await page.request.get(status)).json()).toEqual(record);
  }
  return { sent, finish };
}

test('快速自写分支追问，先到的停止拦住迟到的建议，原问题仍只发一次', async ({ page }) => {
  const errors: string[] = [];
  page.on('response', res => { if (res.status() >= 400) errors.push(res.url()); });
  const { sent, finish } = await holdFirst(page, '自写问题先行');
  const follow: string[] = [];
  page.on('request', item => {
    if (item.method() === 'POST' && item.url().includes('/messages?stream=v2')) follow.push(item.postDataJSON().content);
  });
  await page.getByRole('textbox', { name: '自己写一个追问' }).fill('我自己接着问');
  await button(page, '分支追问').click();
  await expect(currentTitle(page)).toHaveText('我自己接着问');
  await finish();
  await expect(answers(page)).toHaveCount(1);
  expect(follow).toEqual(['我自己接着问']);
  expect(sent).toHaveLength(1);
  expect(errors).toEqual([]);
  await page.screenshot({ path: artifact('追问建议迟到-自写分支已完成.png'), animations: 'disabled' });
});

test('明确停止后按重试换新编号，旧请求更晚到达也不会取代新结果', async ({ page }) => {
  const { sent, finish } = await holdFirst(page, '重试生成追问');
  await button(page, '停止追问').click();
  const list = page.locator('.suggestion-list');
  await expect(list.getByRole('status')).toContainText('已停止生成追问建议');
  await list.getByRole('button', { name: '重试' }).click();
  await expect(list.locator(':scope > button').first()).toBeVisible();
  await finish();
  expect(sent).toHaveLength(2);
  expect(new Set(sent).size).toBe(2);
  await expect(list.getByRole('alert')).toHaveCount(0);
  await expect(list.locator(':scope > button').first()).toBeVisible();
});

test('绘制请求尚未登记时确认停止，迟到的原请求不能保存图示', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '停止未登记的图示');
  await send(page, '1. 找出差异\n2. 核实出处');
  const first = Promise.withResolvers<Route>();
  const writes: string[] = [];
  await page.route('**/diagrams', route => {
    if (route.request().method() !== 'POST') return route.continue();
    writes.push(route.request().postDataJSON().requestId);
    first.resolve(route);
  });
  await confirmDiagram(page, '核实出处');
  const held = await first.promise;
  await button(page, '停止绘制').click();
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveText('已停止绘制');
  const late = await held.fetch();
  expect(late.status()).toBe(409);
  expect((await late.json()).detail.code).toBe('operation_cancelled');
  expect(await (await page.request.get(held.request().url())).json()).toEqual([]);
  expect(writes).toHaveLength(1);
});

test('停止图示时已经提交，按结果编号只读找回，无第二次生成请求', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '图示提交优先');
  await send(page, '1. 抽取候选\n2. 挑选材料\n3. 确认绘制');
  const posts: string[] = [];
  let saved = '';
  await page.route('**/diagrams', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    posts.push(route.request().postDataJSON().requestId);
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    saved = (await response.json()).id;
  });
  await confirmDiagram(page, '确认绘制');
  await expect.poll(() => saved).toBeTruthy();
  const read = page.waitForResponse(res => res.url().endsWith('/diagrams/' + saved));
  await button(page, '停止绘制').click();
  expect((await read).request().method()).toBe('GET');
  await expect(page.getByRole('dialog').getByRole('img')).toBeVisible();
  await expect(page.getByText('已停止绘制')).toHaveCount(0);
  expect(posts).toHaveLength(1);
});

test('停止回执尚在运行、核对结果未知，图示不给已停提示且不重复绘制', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '核对停止未完成');
  await send(page, '1. 核对\n2. 汇总');
  let calls = 0;
  await page.route('**/diagrams', route => {
    if (route.request().method() !== 'POST') return route.continue();
    calls++;
  });
  await page.route('**/operations/**', route =>
    route.fulfill({ json: { state: route.request().method() === 'POST' ? 'running' : 'unknown' } }));
  await confirmDiagram(page, '汇总');
  await expect.poll(() => calls).toBe(1);
  await button(page, '停止绘制').click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('无法确认停止结果');
  await expect(page.getByText('已停止绘制')).toHaveCount(0);
  expect(calls).toBe(1);
  await page.screenshot({ path: artifact('未知结果-没有误报停止.png'), animations: 'disabled' });
});

test('连接和模板测试核对真实结局，回执丢失或已经完成都不误报停止、不重发', async ({ page }) => {
  // 只在当前页面展示一份合成模板，拦住测试请求。不会保存设置或访问供应商。
  const calls: string[] = [];
  await page.route('**/settings/model-profiles', async route => {
    const response = await route.fetch();
    const data = await response.json();
    data.profiles.push({
      ...data.profiles[0], id: 'preview-only', name: '本机合成模板', provider: 'openai',
      baseUrl: 'http://127.0.0.1:1/v1', ready: true, capabilities: ['chat'], verified: [],
    });
    await route.fulfill({ response, json: data });
  });
  await page.route(/\/settings\/model(?:-profiles\/preview-only)?\/test$/, route => {
    calls.push(route.request().postDataJSON().requestId);
  });
  await page.route('**/operations/**', route => calls.length === 1
    ? route.fulfill({ status: 404, json: { detail: '尚未查到请求' } })
    : route.fulfill({ json: { state: 'committed' } }));
  await page.goto('/');
  await createRegion(page, '测试取消未确认');
  await page.getByRole('button', { name: /^设置/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('接入真正的模型', { exact: true }).click();
  await dialog.getByLabel('接口地址').fill('http://127.0.0.1:1/v1');
  await button(page, '测试连接').click();
  await expect.poll(() => calls.length).toBe(1);
  await button(page, '停止测试').click();
  await expect(dialog.getByRole('status')).toContainText('无法确认停止结果');
  await button(page, '模型模板').click();
  await button(page, '测试能力').click();
  await button(page, '测试对话').click();
  await expect.poll(() => calls.length).toBe(2);
  await button(page, '停止测试').click();
  await expect(dialog.locator('.profile-test [role=status]')).toContainText('任务已经完成');
  await expect(dialog.getByText('已停止测试')).toHaveCount(0);
  expect(calls).toHaveLength(2);
  expect(new Set(calls).size).toBe(2);
});

test('Mac 本机引擎失联，图示已提交就按原编号读回，普通服务错误不擅自重试', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '本机连接回执');
  await send(page, '1. 整理样本\n2. 重新分类\n3. 核对分组');
  const writes: string[] = [], lookups: string[] = [], reads: string[] = [];
  let id = '';
  const interrupted = { status: 503, json: { detail: { code: 'engine_unreachable', message: '本机引擎暂时无法应答' } } };
  await page.route('**/diagrams', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    writes.push(route.request().postDataJSON().requestId);
    if (writes.length === 1) return route.fulfill({ status: 503, json: { detail: '暂不支持这次绘制' } });
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    id = (await response.json()).id;
    await route.fulfill(interrupted);
  });
  await page.route('**/api/v1/operations/*', async route => {
    expect(route.request().method()).toBe('GET');
    lookups.push(route.request().url().split('/').at(-1)!);
    if (lookups.length === 1) return route.fulfill(interrupted);
    await route.continue();
  });
  page.on('request', req => {
    if (id && req.url().endsWith('/diagrams/' + id)) reads.push(req.method());
  });
  await confirmDiagram(page, '核对分组');
  await expect(page.getByText('暂不支持这次绘制')).toBeVisible({ timeout: 3000 });
  expect(lookups).toEqual([]);
  expect(writes).toHaveLength(1);
  await button(page, '确认生成').click();
  await expect(page.getByRole('dialog').getByRole('img')).toBeVisible({ timeout: 4000 });
  expect(writes).toHaveLength(2);
  expect(lookups).toEqual([writes[1], writes[1]]);
  expect(reads).toEqual(['GET']);
});
