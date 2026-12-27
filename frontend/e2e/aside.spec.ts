import { expect, test, type Page } from '@playwright/test';
import { addRoot, composer, createRegion, currentTitle, nodeId, regionId, selectTreeNode, send } from './helpers';

const node = (page: Page, title: string) => page.locator('.graph-canvas .react-flow__node').filter({ has: page.getByText(title, { exact: true }) });
const area = (page: Page) => page.locator('.aside-area');
const button = (page: Page, name: string) => page.locator('.graph-section').getByRole('button', { name, exact: true });

async function within(page: Page, title: string): Promise<boolean> {
  const [box, frame] = [await node(page, title).boundingBox(), await area(page).boundingBox()];
  if (!box || !frame) return false;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  return x > frame.x && x < frame.x + frame.width && y > frame.y && y < frame.y + frame.height;
}

async function drag(page: Page, title: string, to: { x: number; y: number }) {
  const box = (await node(page, title).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 12, box.y + box.height / 2 + 6, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}

test('独立区：先放一边，照常能聊；能收起、能拖出来；刷新还在，回放里也有', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '主线');
  await send(page, '主线问题');
  await addRoot(page, '旁枝');
  await send(page, '旁枝问题');
  await expect(area(page)).toHaveCount(0);
  await button(page, '放到独立区').click();
  await expect(area(page)).toBeVisible();
  await expect.poll(() => within(page, '旁枝')).toBe(true);
  await send(page, '放在一边也能聊');
  await selectTreeNode(page, '主线');
  await expect.poll(() => within(page, '主线')).toBe(false);

  await page.reload();
  await expect(area(page)).toContainText('独立区 1');
  await area(page).getByRole('button').click(); // 收起
  await expect(area(page)).toHaveCount(0);
  await expect(node(page, '旁枝')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '独立区 1 ▸' })).toBeVisible();
  await selectTreeNode(page, '旁枝'); // 从左边点它，自己就展开了
  await expect(currentTitle(page)).toHaveText('旁枝');
  await expect(node(page, '旁枝')).toBeVisible();
  await page.waitForTimeout(500);

  await button(page, '全屏').click();
  await page.waitForTimeout(500);
  const frame = (await area(page).boundingBox())!;
  await drag(page, '旁枝', { x: frame.x + frame.width / 2, y: frame.y + frame.height - 20 }); // 还在框里：回到原位
  await page.waitForTimeout(400);
  await expect(area(page)).toBeVisible();
  await drag(page, '旁枝', { x: frame.x - 160, y: frame.y + 320 });
  await expect(area(page)).toHaveCount(0);
  await expect(node(page, '旁枝')).toBeVisible();
  const id = await regionId(page, '主线');
  const places = async () => (await (await page.request.get(`/api/v1/regions/${id}/layout`)).json() as { positions: unknown[] }).positions.length;
  await expect.poll(places).toBe(1); // 在哪放手就在哪
  await button(page, '退出全屏').click();
  await button(page, '放到独立区').click();
  await expect(area(page)).toBeVisible();
  await button(page, '回放').click();
  await page.getByRole('dialog', { name: '演化回放' }).getByRole('slider', { name: '时间轴' }).fill('5');
  await expect(page.getByRole('dialog', { name: '演化回放' })).toContainText('把「旁枝」放到独立区');
});

test('独立区：融合之后，一下把两个来源都放过去；没存成就退回来', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '甲题');
  await send(page, '步长太大会来回震荡吗');
  await addRoot(page, '乙题');
  await send(page, '样本太少梯度噪声会变大吗');
  await button(page, '⋎ 融合').click();
  await page.getByRole('radio', { name: /甲题/ }).check({ force: true });
  await page.getByRole('dialog').getByRole('button', { name: '融合', exact: true }).click();
  await page.getByRole('checkbox', { name: /步长/ }).check();
  await page.getByRole('checkbox', { name: /梯度噪声/ }).check();
  await page.getByRole('button', { name: '生成融合节点' }).click();
  const card = page.getByRole('region', { name: '融合摘要' });
  // 引擎已写入，故意扣住第一次应答。此时点回主图，后续失败只应撤销放回操作。
  const committed = Promise.withResolvers<void>();
  const acknowledge = Promise.withResolvers<void>();
  const writes: string[] = [];
  await page.route('**/placement', async route => {
    writes.push(route.request().postDataJSON().placement);
    if (writes.length === 1) {
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      committed.resolve();
      await acknowledge.promise;
      await route.fulfill({ response });
    } else {
      await route.fulfill({ status: 500, json: { detail: '写不进去' } });
    }
  });
  await card.getByRole('button', { name: '来源放到独立区' }).click();
  await expect(area(page)).toContainText('独立区 2');
  await expect.poll(() => within(page, '乙题与甲题')).toBe(false);
  await card.getByRole('button', { name: '甲题', exact: true }).click(); // 从来源标签打开它
  await expect(currentTitle(page)).toHaveText('甲题');
  await expect(composer(page)).toHaveCount(0); // 放哪都一样，消解前只能看
  await expect.poll(() => within(page, '甲题')).toBe(true);

  await committed.promise;
  try {
    await button(page, '放回图谱').click();
    await expect(area(page)).toContainText('独立区 1');
  } finally {
    acknowledge.resolve();
  }
  await expect(page.locator('.notice, [role="status"], [role="alert"]').filter({ hasText: '写不进去' })).toBeVisible();
  await expect.poll(() => within(page, '甲题')).toBe(true);
  await expect.poll(() => within(page, '乙题')).toBe(true);
  await expect(area(page)).toContainText('独立区 2');
  expect(writes).toEqual(['independent', 'main']);
  await page.reload();
  await expect(area(page)).toContainText('独立区 2');
  await expect.poll(() => within(page, '甲题')).toBe(true);
  await expect.poll(() => within(page, '乙题')).toBe(true);
});

/** 图上实际显示的画布坐标，缩放和页面位置不会影响它。 */
const drawnAt = (page: Page, title: string) => node(page, title).evaluate(el => {
  const point = new DOMMatrixReadOnly(getComputedStyle(el).transform);
  return [Math.round(point.e), Math.round(point.f)];
});

test('拖出独立区时切到另一区域，旧区域失败不能抹掉已打开的布局', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await createRegion(page, '保留坐标');
  const next = await regionId(page, '保留坐标');
  const keep = { nodeId: await nodeId(page, '保留坐标'), x: 187, y: 229 };
  const layout = `/api/v1/regions/${next}/layout`;
  expect((await page.request.put(layout, { data: { positions: [keep] } })).ok()).toBe(true);

  await createRegion(page, '待放回');
  const old = await regionId(page, '待放回');
  const placed = page.waitForResponse(response => response.url().endsWith('/placement'));
  await button(page, '放到独立区').click();
  expect((await placed).ok()).toBe(true);
  await button(page, '全屏').click();
  await expect.poll(() => within(page, '待放回')).toBe(true);
  const requested = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route('**/placement', async route => {
    const body = route.request().postDataJSON();
    expect(body).toMatchObject({ regionId: old, placement: 'main', at: { x: expect.any(Number), y: expect.any(Number) } });
    requested.resolve();
    await release.promise;
    await route.fulfill({ status: 500, json: { detail: '拖动写入失败' } });
  });
  try {
    const frame = (await area(page).boundingBox())!;
    await drag(page, '待放回', { x: frame.x - 115, y: frame.y + 220 });
    await expect(area(page)).toHaveCount(0);
    await requested.promise;
    await button(page, '退出全屏').click();
    await page.getByTestId(`region-${next}`).locator('.region-select').click();
    await expect(currentTitle(page)).toHaveText('保留坐标');
    await expect.poll(() => drawnAt(page, '保留坐标')).toEqual([keep.x, keep.y]);
  } finally {
    release.resolve();
  }
  await expect(page.getByRole('alert').filter({ hasText: '拖动写入失败' })).toBeVisible();
  await expect.poll(() => drawnAt(page, '保留坐标')).toEqual([keep.x, keep.y]);
  expect(await (await page.request.get(layout)).json()).toEqual({ positions: [keep] });
  await page.getByTestId(`region-${old}`).locator('.region-select').click();
  await expect.poll(() => within(page, '待放回')).toBe(true);
  expect(await (await page.request.get(`/api/v1/regions/${old}/layout`)).json()).toEqual({ positions: [] });
});

test('整理失败只还原原位，等待时又拖动过的节点保留最新落点', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await createRegion(page, '手动摆放');
  const region = await regionId(page, '手动摆放');
  const layout = `/api/v1/regions/${region}/layout`;
  const first = { nodeId: await nodeId(page, '手动摆放'), x: 8, y: 144 };
  const created = page.waitForResponse(response => response.url().endsWith('/roots'));
  await addRoot(page, '不动');
  expect((await created).ok()).toBe(true);
  const kept = { nodeId: await nodeId(page, '不动'), x: 280, y: 24 };
  expect((await page.request.put(layout, { data: { positions: [first, kept] } })).ok()).toBe(true);
  await page.reload();
  await button(page, '全屏').click();
  await expect.poll(() => drawnAt(page, '手动摆放')).toEqual([first.x, first.y]);
  const release = Promise.withResolvers<void>();
  const requests: string[] = [];
  await page.route('**/layout', async route => {
    const method = route.request().method();
    requests.push(method);
    if (method !== 'DELETE') return route.continue();
    await release.promise;
    await route.fulfill({ status: 500, json: { detail: '整理写入失败' } });
  });
  const saved = page.waitForResponse(r => r.url().endsWith(layout) && r.request().method() === 'PUT');
  try {
    await button(page, '重新整理').click();
    await expect.poll(() => drawnAt(page, '手动摆放')).toEqual([0, 0]);
    await expect.poll(() => requests).toEqual(['DELETE']);
    const box = (await node(page, '手动摆放').boundingBox())!;
    await drag(page, '手动摆放', { x: box.x + box.width / 2 + 55, y: box.y + box.height / 2 + 100 });
    await expect.poll(async () => (await drawnAt(page, '手动摆放'))[0]).toBeGreaterThan(30);
    expect(requests).toEqual(['DELETE']);
  } finally {
    release.resolve();
  }
  await expect(page.getByRole('alert').filter({ hasText: '整理写入失败' })).toBeVisible();
  const response = await saved;
  expect(response.ok()).toBe(true);
  const { positions } = response.request().postDataJSON();
  expect(positions).toEqual([{ nodeId: first.nodeId, x: expect.any(Number), y: expect.any(Number) }]);
  const moved = [Math.round(positions[0].x), Math.round(positions[0].y)];
  expect(moved[0]).toBeGreaterThan(30);
  expect(moved[1]).toBeGreaterThan(60);
  expect(requests).toEqual(['DELETE', 'PUT']);
  await expect.poll(() => drawnAt(page, '不动')).toEqual([kept.x, kept.y]);
  await expect.poll(() => drawnAt(page, '手动摆放')).toEqual(moved);
  await page.reload();
  await expect.poll(() => drawnAt(page, '不动')).toEqual([kept.x, kept.y]);
  await expect.poll(() => drawnAt(page, '手动摆放')).toEqual(moved);
});

// 首轮回答落库和重读图谱之间允许打开选择框。精确控制旧快照到达的顺序。
test('融合窗口已打开时收到轮次，立即允许选择和确认', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '先聊的主题');
  await send(page, '步长问题');
  await expect(node(page, '先聊的主题')).toContainText('1 轮');
  await addRoot(page, '稍后回答');
  const gate = Promise.withResolvers<void>();
  await page.route('**/regions/*/nodes', async route => {
    await gate.promise;
    await route.continue();
  });
  try {
    await send(page, '样本问题');
    await button(page, '⋎ 融合').click();
    await expect(page.getByRole('dialog')).toContainText('稍后回答');
  } finally {
    gate.resolve();
  }
  await expect(node(page, '稍后回答')).toContainText('1 轮');
  const radio = page.getByRole('radio', { name: /先聊的主题/ });
  await expect(radio).toBeEnabled({ timeout: 3500 });
  await radio.check({ force: true });
  await expect(page.getByRole('dialog').getByRole('button', { name: '融合', exact: true })).toBeEnabled();
});

test('旧的区域和胶囊清单后到，不能盖住新一轮结果', async ({ page }) => {
  await page.route('**/api/v1/capsules', route => route.fulfill({ json: [] }));
  await page.goto('/');
  await createRegion(page, '顺序不一');
  const gate = Promise.withResolvers<void>();
  const stale = Promise.withResolvers<void>();
  const original = Promise.withResolvers<void>();
  let capsules = 0;
  const delivered: Promise<void>[] = [];
  const hold = async (route: import('@playwright/test').Route, response: import('@playwright/test').APIResponse) => {
    await gate.promise;
    await route.fulfill({ response });
  };
  await page.route('**/regions/*/nodes', async route => {
    const response = await route.fetch();
    if ((await response.json()).some((row: { rounds: number }) => row.rounds === 1)) {
      stale.resolve();
      const pending = hold(route, response);
      delivered.push(pending);
      return pending;
    }
    await route.fulfill({ response });
  });
  await page.route('**/api/v1/capsules', async route => {
    const title = ++capsules === 1 ? '旧灵感' : '新灵感';
    if (capsules === 1) {
      original.resolve();
      await gate.promise;
    }
    const response = route.fulfill({ json: [{ id: 'one', title, createdAt: new Date().toISOString() }] });
    delivered.push(response);
    await response;
  });
  try {
    await send(page, '第一轮');
    await Promise.all([stale.promise, original.promise]);
    await send(page, '第二轮');
    await expect(node(page, '顺序不一')).toContainText('2 轮');
    await expect(page.locator('.capsule-title')).toHaveText('新灵感');
  } finally {
    gate.resolve();
  }
  await Promise.all(delivered);
  await page.waitForTimeout(350); // 让最后的两份旧响应有机会提交到界面
  await expect.soft(node(page, '顺序不一')).toContainText('2 轮', { timeout: 1500 });
  await expect(page.locator('.capsule-title')).toHaveText('新灵感', { timeout: 1500 });
});
