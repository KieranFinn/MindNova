import { expect, test, type Page } from '@playwright/test';
import { answers, artifact, composer, createRegion, currentTitle, nodeId, nodeMenu, branchLast, selectTreeNode, openRegions, regionId, send } from './helpers';

test.describe.configure({ mode: 'default' });

const own = (name: string) => `${name}${String.fromCharCode(65 + test.info().repeatEachIndex)}`;
const fresh = (page: Page) => page.getByRole('textbox', { name: '新的灵感' });
const dialog = (page: Page, name = '参考研究区域') => page.getByRole('dialog', { name });
const pill = (page: Page, name: string) => page.locator('.capsule-row:not(.leaving)').filter({ hasText: name });
const adopt = (page: Page, region: string) => page.getByRole('button', { name: `放进「${region}」→` });
const back = async (page: Page, title: string) => {
  const button = (await nodeMenu(page, title)).getByRole('button', { name: '退回灵感胶囊' });
  await expect(button).toBeEnabled();
  return button;
};

async function note(page: Page, question: string) {
  await fresh(page).fill(question);
  await fresh(page).press('Enter');
  await expect(currentTitle(page)).toHaveText(question);
  await expect(answers(page)).toHaveCount(1);
}

async function source(page: Page, name: string) {
  await page.goto('/');
  await createRegion(page, name);
  await send(page, '梯度 这张卡有步长');
  await answers(page).last().getByRole('button', { name: '知识卡' }).click();
  await page.getByRole('button', { name: '从所选回答提取 / 刷新' }).click();
  await expect(page.locator('.knowledge-card')).toHaveCount(1);
  return regionId(page, name);
}

async function choose(page: Page, id: string, retry = false) {
  const panel = dialog(page, retry ? '重新确认本次参考' : '参考研究区域');
  const use = panel.getByRole('button', { name: retry ? '确认并重新生成' : '仅用于这一问' });
  await expect(use).toBeDisabled();
  await panel.getByRole('combobox').selectOption(id);
  await expect(panel).toContainText('这张卡有步长');
  await expect(panel).toContainText('本轮使用模板「原有设置」');
  const card = panel.getByRole('checkbox');
  await expect(card).not.toBeChecked();
  await card.check();
  await expect(panel).toContainText('会带上约');
  await expect(use).toBeEnabled();
  return use;
}

test('启动时慢到的区域列表不会挤走刚打开的胶囊', async ({ page }) => {
  const region = own('稍后到达');
  const title = own('先打开的想法');
  await page.goto('/');
  await createRegion(page, region);
  let resume!: () => void;
  const hold = new Promise<void>((resolve) => { resume = resolve; });
  await page.route('**/api/v1/regions', async (route) => {
    await hold;
    await route.continue();
  });
  await page.reload();
  try {
    await note(page, title);
  } finally {
    resume();
  }
  await expect(page.locator('.region-row').filter({ hasText: region })).toBeVisible();
  await expect(page.locator('.tree-row').filter({ hasText: region })).toBeVisible();
  await expect(currentTitle(page)).toHaveText(title);
  await expect(answers(page)).toHaveCount(1);
});

test('C01 拖入后撤回，原对话与草稿跟着走，原区域回放不再读取消息', async ({ page }) => {
  const region = own('撤回练习');
  const title = own('迁徙方向');
  await page.goto('/');
  await createRegion(page, region);
  await note(page, title);
  await send(page, '撤回后不应出现在该区域的标记');
  await composer(page).fill('跟着胶囊的草稿');
  const row = pill(page, title);
  await expect(async () => {
    await row.locator('.capsule').hover();
    await page.mouse.down();
    const from = (await row.boundingBox())!;
    await page.mouse.move(from.x + 70, from.y - 6, { steps: 4 });
    await expect(page.locator('.capsule-ghost')).toBeVisible({ timeout: 800 });
  }).toPass();
  const canvas = (await page.locator('.graph-section .graph-canvas').boundingBox())!;
  await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height * 0.65, { steps: 12 });
  await expect(page.locator('.capsule-ghost.as-node')).toBeVisible();
  await page.mouse.up();
  const id = await nodeId(page, title);
  const writes: string[] = [];
  page.on('request', request => { if (request.url().endsWith('/return-to-capsules')) writes.push(request.method()); });
  const cancel = await back(page, title);
  await expect(cancel).toHaveAttribute('title', /临时保存，队列已满时不会移除已有胶囊/);
  await page.keyboard.press('Escape');
  await expect(cancel).toHaveCount(0);
  await expect(row).toHaveCount(0);
  expect(writes).toEqual([]);
  const confirm = await back(page, title);
  await page.screenshot({ path: artifact('C01-return.png'), animations: 'disabled' });
  const returned = page.waitForResponse('**/return-to-capsules');
  await confirm.click();
  expect((await returned).ok()).toBe(true);
  expect(writes).toEqual(['POST']);
  await expect(page.locator('.depth-label')).toContainText('灵感胶囊');
  await expect(row.locator('.capsule')).toHaveCSS('opacity', '1');
  await expect(answers(page)).toHaveCount(2);
  await expect(composer(page)).toHaveValue('跟着胶囊的草稿');
  await expect(page.locator('.graph-section .react-flow__node')).toHaveCount(1);
  const leaks: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes(`/nodes/${id}/messages`)) leaks.push(request.url());
  });
  await page.getByRole('button', { name: '回放', exact: true }).click();
  const replay = dialog(page, '演化回放');
  const steps = replay.getByRole('list', { name: '全部步骤' }).getByRole('button');
  await expect(steps).toHaveCount(3);
  await steps.nth(1).click();
  await expect(replay).toContainText('原区域只保留标题');
  await expect(replay).not.toContainText('不应出现在该区域');
  await replay.locator('.react-flow__node').filter({ hasText: title }).click();
  await expect(replay.getByRole('region', { name: '当时的对话' })).toContainText('原区域只保留标题');
  await steps.nth(2).click();
  await expect(replay.locator('.react-flow__node')).toHaveCount(1);
  expect(leaks).toEqual([]);
});

test('C01 收纳后新增分支时保留起点和依赖，提供自由区', async ({ page }) => {
  const region = own('独立存放');
  const title = own('迎风的种子');
  await page.goto('/');
  await createRegion(page, region);
  await note(page, title);
  await adopt(page, region).click();
  await expect(currentTitle(page)).toHaveText(title);
  await send(page, '收纳后的新问题');
  await branchLast(page, '依赖这个来源');
  await selectTreeNode(page, title);
  await (await back(page, title)).click();
  const blocked = dialog(page, '暂时无法退回灵感胶囊');
  await expect(blocked).toContainText('分支或来源依赖这段对话');
  await expect(blocked).toContainText('自由区');
  await blocked.getByRole('button', { name: '暂存到自由区' }).click();
  await expect(page.locator('.free-shelf .count-badge')).toHaveText('2');
  await expect(page.locator('.tree-shelf')).toContainText('依赖这个来源');
  await expect(pill(page, title)).toHaveCount(0);
  await expect(answers(page)).toHaveCount(2);
  const r = await regionId(page, region);
  await expect.poll(async () => {
    const nodes = await (await page.request.get(`/api/v1/regions/${r}/nodes`)).json();
    return nodes.find((n: { title: string }) => n.title === title)?.placement;
  }).toBe('independent');
});

test('C02 首问选卡只发一次，回答期间不可收纳，收纳前说明引用记录', async ({ page }) => {
  const region = own('首问参考');
  const question = own('梯度怎么选');
  const id = await source(page, region);
  await fresh(page).fill(question);
  await page.getByRole('button', { name: '新胶囊参考研究区域' }).click();
  const use = await choose(page, id);
  await expect(dialog(page)).toContainText('本机处理');
  await page.screenshot({ path: artifact('C02-choose.png'), animations: 'disabled' });
  await use.click();
  await expect(pill(page, question)).toHaveCount(0);
  let resume!: () => void;
  const hold = new Promise<void>((resolve) => { resume = resolve; });
  await page.route('**/messages?stream=v2', async (route) => {
    await hold;
    await route.continue();
  }, { times: 1 });
  await fresh(page).press('Enter');
  try {
    await expect(page.locator('.source-banner')).toContainText('答完可收纳');
    await expect(adopt(page, region)).toHaveCount(0);
  } finally {
    resume();
  }
  await expect(answers(page)).toContainText('1 张手动参考卡');
  await expect(page.getByRole('button', { name: '取消本次参考' })).toHaveCount(0);
  await send(page, '梯度第二问');
  await expect(answers(page).last()).not.toContainText('手动参考卡');
  await adopt(page, region).click();
  const transfer = dialog(page, '确认收纳灵感胶囊');
  await expect(transfer).toContainText('参考权限不会带过去');
  await transfer.getByRole('button', { name: '取消' }).click();
  await expect(pill(page, question)).toHaveCount(1);
  await adopt(page, region).click();
  await transfer.getByRole('button', { name: '确认放入' }).click();
  await expect(await back(page, question)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(answers(page)).toHaveCount(2);
  await expect(page.getByRole('button', { name: '参考研究区域', exact: true })).toHaveCount(0);
});

test('C02 已有胶囊改题需重新确认，预算含来源，中断后重新授权', async ({ page }) => {
  const region = own('继续参考');
  const id = await source(page, region);
  await note(page, own('先记一笔'));
  await composer(page).fill('梯度大小');
  await page.getByRole('button', { name: '参考研究区域', exact: true }).click();
  await (await choose(page, id)).click();
  const bar = page.getByRole('region', { name: '这一问会带上什么' });
  await bar.getByRole('button').first().click();
  await expect(bar).toContainText(`本轮参考「${region}」的 1 张知识卡`);
  await composer(page).fill('[模拟中断] 梯度步长');
  await expect(page.getByRole('button', { name: '重新选择参考资料' })).toHaveText('重新选卡');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await expect(dialog(page)).toContainText('[模拟中断]');
  await (await choose(page, id)).click();
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: '模拟回答中途断开' })).toBeVisible();
  await page.reload();
  await pill(page, own('先记一笔')).locator('.capsule').click();
  await page.getByRole('button', { name: '重新生成', exact: true }).click();
  const again = await choose(page, id, true);
  await expect(again).toBeEnabled();
  await page.screenshot({ path: artifact('C02-retry.png'), animations: 'disabled' });
  await again.click();
  await expect(page.getByRole('alert').filter({ hasText: '模拟回答中途断开' })).toBeVisible();
  await expect(page.locator('.message.user')).toHaveCount(2);
});

test('C02 手机首问在窄屏查看和取消参考，不创建空胶囊', async ({ page }) => {
  const question = own('梯度多大合适');
  await page.setViewportSize({ width: 390, height: 780 });
  const id = await source(page, own('移动端参考'));
  await page.getByRole('button', { name: '关闭探索工具' }).click();
  await openRegions(page);
  await fresh(page).fill(question);
  await page.getByRole('button', { name: '新胶囊参考研究区域' }).click();
  const use = await choose(page, id);
  await expect(use).toBeInViewport();
  await expect(dialog(page)).toBeInViewport();
  await page.screenshot({ path: artifact('C02-mobile.png'), animations: 'disabled' });
  await dialog(page).getByRole('button', { name: '取消' }).click();
  await expect(fresh(page)).toHaveValue(question);
  await expect(pill(page, question)).toHaveCount(0);
});

test('C01 收纳后只续聊本节点可退回，撤销退回仍是同一份对话和未发草稿', async ({ page }) => {
  const region = own('本节点续聊');
  const title = own('未引用区域资料的灵感');
  await page.goto('/');
  await createRegion(page, region);
  await note(page, title);
  await adopt(page, region).click();
  await send(page, '第二轮独立提问');
  await composer(page).fill('未提交的续聊草稿');
  const id = await nodeId(page, title);
  await (await back(page, title)).click();
  await expect(pill(page, title)).toHaveCount(1);
  await expect(answers(page)).toHaveCount(2);
  await expect(composer(page)).toHaveValue('未提交的续聊草稿');
  await page.locator('.move-receipt').getByRole('button', { name: '撤销', exact: true }).click();
  await expect(pill(page, title)).toHaveCount(0);
  expect(await nodeId(page, title)).toBe(id);
  await expect(answers(page)).toHaveCount(2);
  await expect(composer(page)).toHaveValue('未提交的续聊草稿');
});
