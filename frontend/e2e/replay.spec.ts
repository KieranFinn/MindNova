import { nodeActions } from './helpers';
import { expect, test, type Page } from '@playwright/test';
import { artifact, branchLast, changesThings, composer, createRegion, currentTitle, regionId, selectTreeNode, send, rootAction } from './helpers';

/** 图上每个节点的标题、位置和样子。 */
const drawn = (page: Page, where: string) => page.locator(`${where} .react-flow__node`).evaluateAll((nodes) => nodes.map((node) => ({
  text: node.querySelector('.graph-node')!.textContent,
  place: (node as HTMLElement).style.transform,
  virtual: node.classList.contains('virtual'),
})).sort((a, b) => String(a.text).localeCompare(String(b.text))));

/** 等节点都滑到位了再看。 */
async function settled(page: Page, where: string) {
  let before = await drawn(page, where);
  let steady = 0;
  await expect.poll(async () => {
    // 多个浏览器同时录制时，同一帧可能停留很久。跨过实际的绘制帧再比较。
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    const now = await drawn(page, where);
    steady = JSON.stringify(now) === JSON.stringify(before) ? steady + 1 : 0;
    before = now;
    return steady;
  }, { intervals: [200] }).toBeGreaterThanOrEqual(2);
  return before;
}

const replay = (page: Page) => page.getByRole('dialog', { name: '演化回放' });
const slider = (page: Page) => replay(page).getByRole('slider', { name: '时间轴' });
const steps = (page: Page) => replay(page).getByRole('list', { name: '全部步骤' }).getByRole('button');

async function openReplay(page: Page) {
  await page.getByRole('button', { name: '回放', exact: true }).click();
  await replay(page).getByRole('button', { name: '暂停' }).click();
}

test('回放：每一步都能重现，删掉的分支也会再长出来，最后的节点和状态与当前星图一致', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '梯度下降');
  await send(page, '步长怎么选');
  // 先归纳起点，再从回答开分支。已经有子节点的起点不能再次改挂。
  await rootAction(page, '向上归纳');
  await page.getByRole('button', { name: '开始归纳' }).click();
  await page.getByRole('button', { name: '采用归纳' }).click();
  await expect(currentTitle(page)).toHaveText('优化方法');
  await selectTreeNode(page, '梯度下降');
  await branchLast(page, '学习率');
  await send(page, '太大会怎样');
  await selectTreeNode(page, '梯度下降');
  await branchLast(page, '跑题');
  await send(page, '今天天气怎么样');
  await nodeActions(page, '跑题');
  await page.getByRole('button', { name: '删除节点 跑题' }).click();
  await expect(page.getByRole('alertdialog')).toContainText('演化回放里只留下标题');
  await page.getByRole('alertdialog').getByRole('button', { name: /删除/ }).last().click();
  const live = await settled(page, '.graph-section');
  expect(live).toHaveLength(5);
  const area = await page.locator('.graph-section .graph-canvas').evaluate(el => [el.clientWidth, el.clientHeight]);

  const writes: string[] = [];
  page.on('request', (request) => { if (changesThings(request)) writes.push(request.url()); });
  await openReplay(page);
  await expect(steps(page)).toHaveText([
    '建立区域「梯度下降」，从这里出发',
    '向「梯度下降」提问步长怎么选',
    '在「梯度下降」里聊了第 1 轮',
    '向上归纳，把「梯度下降」归到「优化方法」下面',
    '从「梯度下降」分出「学习率」',
    '向「学习率」提问太大会怎样',
    '在「学习率」里聊了第 1 轮',
    '从「梯度下降」分出「跑题」',
    '向「跑题」提问',
    '在「跑题」里聊了第 1 轮', // 正文跟着分支一起删掉了
    '删掉「跑题」',
  ]);

  const nodes = replay(page).locator('.react-flow__node');
  const detail = replay(page).getByRole('region', { name: '这一步' });
  await steps(page).nth(0).click();
  await expect(nodes).toHaveText([/梯度下降还没聊/]);
  await steps(page).nth(9).click();
  await expect(nodes).toHaveCount(6);
  await expect(nodes.filter({ hasText: '跑题' })).toContainText('1 轮');
  await expect(detail).toContainText('这段对话后来删掉了');
  await expect(detail.getByRole('button', { name: '去这段对话' })).toHaveCount(0);
  await page.keyboard.press('ArrowLeft');
  await expect(slider(page)).toHaveValue('8');
  await page.keyboard.press('ArrowLeft');
  await expect(detail).toContainText('从「梯度下降」分出「跑题」');
  await expect(detail).toContainText('离线回答：步长怎么选');
  await slider(page).fill('10');
  await expect(nodes.filter({ hasText: '牛顿法' })).toContainText('待探索');
  const played = await settled(page, '.replay');
  const identity = ({ text, virtual }: (typeof live)[number]) => ({ text, virtual });
  expect(played.map(identity)).toEqual(live.map(identity));
  await expect.poll(() => nodes.evaluateAll(rows => rows.every(row => {
    const view = row.closest('.graph-canvas')!.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    return box.left >= view.left - 1 && box.top >= view.top - 1
      && box.right <= view.right + 1 && box.bottom <= view.bottom + 1;
  }))).toBe(true);
  await page.screenshot({ path: artifact('replay.png') });
  // 星图是圆点，回放是卡片。核对各自的节点内容，并核对回放画布改宽后复原的每个坐标。
  const map = replay(page).locator('.replay-map');
  await map.evaluate((el, [w, h]) => Object.assign(el.style, { width: w + 'px', height: h + 'px' }), area);
  expect((await settled(page, '.replay')).map(identity)).toEqual(live.map(identity));
  await map.evaluate(el => el.removeAttribute('style'));
  await expect.poll(() => drawn(page, '.replay')).toEqual(played);
  await expect(replay(page).getByRole('button', { name: '下一步' })).toBeDisabled();

  // 点图上的节点，看它当时聊到哪里
  await slider(page).fill('4');
  await nodes.filter({ hasText: '学习率' }).click();
  const then = replay(page).getByRole('region', { name: '当时的对话' });
  await expect(then).toContainText('这里还没有聊过');
  await slider(page).fill('6');
  await nodes.filter({ hasText: '学习率' }).click();
  await expect(then).toContainText('太大会怎样');
  await then.getByRole('button', { name: '去现在的对话' }).click();
  await expect(currentTitle(page)).toHaveText('学习率');
  await page.getByRole('button', { name: '返回回放' }).click();
  await expect(slider(page)).toHaveValue('6');
  await expect(then).toContainText('太大会怎样');
  await then.getByRole('button', { name: '回到这一步' }).click();
  await detail.getByRole('button', { name: '去这段对话' }).click();
  await expect(replay(page)).toHaveCount(0);
  await expect(currentTitle(page)).toHaveText('学习率');
  await expect(page.locator('.message.highlighted')).toContainText('太大会怎样');
  expect(writes).toEqual([]);
});

test('回放：打开就自己播放，能暂停、换速度，放完停在最后，Esc 退出', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '自动播放');
  await composer(page).fill('退出后还在的草稿');
  const region = await regionId(page, '自动播放');
  for (const title of ['甲', '乙', '丙']) {
    await expect(await page.request.post(`/api/v1/regions/${region}/roots`, { data: { title } })).toBeOK();
  }
  await page.getByRole('button', { name: '回放', exact: true }).click();
  await expect(slider(page)).toHaveAttribute('aria-valuetext', /第 1 步，共 4 步/);
  await expect(slider(page)).toHaveAttribute('aria-valuetext', /第 2 步，共 4 步：开启新思路「甲」/);
  await replay(page).getByRole('button', { name: '暂停' }).click();
  await page.waitForTimeout(2000);
  await expect(slider(page)).toHaveValue('1');
  await replay(page).getByRole('button', { name: /播放速度 1 倍/ }).click();
  await replay(page).getByRole('button', { name: '播放', exact: true }).click();
  await expect(replay(page).getByRole('button', { name: '重新播放' })).toBeVisible();
  await expect(slider(page)).toHaveValue('3');
  await expect(replay(page).locator('.react-flow__node')).toHaveCount(4);
  await replay(page).getByRole('button', { name: '重新播放' }).click();
  await expect(slider(page)).not.toHaveValue('3');
  await page.keyboard.press('Escape');
  await expect(replay(page)).toHaveCount(0);
  await expect(composer(page)).toHaveValue('退出后还在的草稿');
});

test('回放：手机上也放得下，读不到记录时能重试', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await page.goto('/');
  await createRegion(page, '手机回放');
  await send(page, '手机上的问题');
  await page.getByRole('button', { name: '打开探索工具' }).click();
  let broken = true;
  await page.route('**/timeline', (route) => (broken ? route.fulfill({ status: 500, body: '{}' }) : route.continue()));
  await page.getByRole('button', { name: '回放', exact: true }).click();
  await expect(replay(page).getByRole('alert')).toContainText('请求失败');
  broken = false;
  await replay(page).getByRole('button', { name: '重试' }).click();
  await slider(page).fill('1');
  await expect(replay(page).getByRole('region', { name: '这一步' })).toContainText('手机上的问题');
  for (const part of ['.graph-canvas', '.replay-detail', '.timeline']) {
    await expect(replay(page).locator(part)).toBeInViewport();
  }
  expect(await replay(page).evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: artifact('replay-phone.png') });
});

for (const phone of [false, true]) {
  test('全屏图谱查证原文后能返回原回放步骤和草稿 · ' + (phone ? '窄屏' : '桌面'), async ({ page }) => {
    await page.goto('/');
    await createRegion(page, '时间状语');
    await send(page, '原来的时间状语');
    await branchLast(page, '过去完成时');
    await send(page, '另一段对话');
    await composer(page).fill('还没发出的追问');
    if (phone) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole('button', { name: '打开探索工具' }).click();
    }
    const writes: string[] = [];
    page.on('request', req => { if (changesThings(req)) writes.push(req.url()); });
    const graph = page.locator('.graph-section');
    const back = page.getByRole('button', { name: '返回回放' });
    await graph.getByRole('button', { name: '全屏', exact: true }).click();
    await openReplay(page);
    await slider(page).fill('2');
    await replay(page).getByRole('button', { name: '去这段对话' }).click();
    await expect(replay(page)).toHaveCount(0);
    await expect(graph).not.toHaveClass(/graph-full/);
    await expect(page.locator('.drawer-open')).toHaveCount(0);
    await expect(currentTitle(page)).toHaveText('时间状语');
    const original = page.locator('.message.highlighted');
    await expect(original).toContainText('原来的时间状语');
    await expect(original).toBeInViewport();
    await expect.poll(() => original.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    })).toBe(true);
    await back.click();
    await expect(slider(page)).toHaveValue('2');
    await expect(replay(page).getByRole('button', { name: '播放', exact: true })).toBeVisible();
    await replay(page).getByRole('button', { name: '退出回放' }).click();
    await expect(replay(page)).toHaveCount(0);
    await expect(graph).toHaveClass(/graph-full/);
    if (phone) await expect(page.locator('.right-sidebar.drawer-open')).toBeVisible();
    await expect(currentTitle(page)).toHaveText('过去完成时');
    await expect(composer(page)).toHaveValue('还没发出的追问');
    await expect(page.locator('.reading-return')).toHaveCount(0);
    await graph.getByRole('button', { name: '回放', exact: true }).click();
    await expect(slider(page)).toHaveValue('0');
    await expect(replay(page).getByRole('button', { name: '暂停' })).toBeVisible();
    expect(writes).toEqual([]);
  });
}

test('同一节点查证能恢复阅读行，手动转到其他节点清除返回入口', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await createRegion(page, '原来读到的地方');
  await send(page, '开头的问题');
  await send(page, '后面的段落。\n\n'.repeat(35));
  const list = page.getByTestId('message-list');
  const top = () => list.evaluate(el => el.scrollTop);
  await list.evaluate(el => { el.scrollTop = 760; });
  await expect.poll(top).toBe(760);
  const readFirst = async () => {
    await page.getByRole('button', { name: '回放', exact: true }).click();
    await slider(page).fill('2');
    await replay(page).getByRole('button', { name: '去这段对话' }).click();
    await expect(page.locator('.message.highlighted')).toContainText('开头的问题');
    await expect.poll(top).toBeLessThan(200);
  };
  await readFirst();
  await page.getByRole('button', { name: '返回回放' }).click();
  await expect(slider(page)).toHaveValue('2');
  await page.keyboard.press('Escape');
  await expect(replay(page)).toHaveCount(0);
  await expect.poll(top).toBe(760);
  await expect(page.locator('.message.highlighted')).toHaveCount(0);
  await branchLast(page, '追问');
  await send(page, '换到另一处阅读。\n\n'.repeat(28));
  await list.evaluate(el => { el.scrollTop = 310; });
  await page.getByRole('button', { name: '回到来源回答' }).click();
  await expect(currentTitle(page)).toHaveText('原来读到的地方');
  await page.getByRole('button', { name: '返回刚才的位置' }).click();
  await expect(currentTitle(page)).toHaveText('追问');
  await expect.poll(top).toBe(310);
  await readFirst();
  await selectTreeNode(page, '追问');
  await expect(page.locator('.reading-return')).toHaveCount(0);
});
