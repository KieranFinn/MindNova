import { expect, test, type Page } from '@playwright/test';
import { answers, artifact, composer, createRegion, currentTitle, nodeId, nodeMenu, branchLast, selectTreeNode, openRegions, regionId, send } from './helpers';

test.describe.configure({ mode: 'default' });

const own = (name: string) => `${name}${String.fromCharCode(65 + test.info().repeatEachIndex)}`;
const fresh = (page: Page) => page.getByRole('textbox', { name: '新的灵感' });
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name });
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
  await expect(cancel).toHaveAttribute('title', /保留对话和草稿，已有胶囊也会保留/);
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

test('C01 收纳后新增分支时保留起点和依赖，禁止退回或整枝暂存', async ({ page }) => {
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
  await expect(page.getByRole('button', { name: '退回胶囊', exact: true })).toBeDisabled();
  const menu = await nodeMenu(page, title);
  await expect(menu).toContainText('请先处理子节点');
  await expect(menu.getByRole('button', { name: '退回灵感胶囊' })).toBeDisabled();
  await expect(menu.getByRole('button', { name: '暂存到自由区' })).toBeDisabled();
  await expect(menu.getByRole('button', { name: /撤销上一步移动/ })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('list', { name: '思维脉络' })).toContainText('依赖这个来源');
  await expect(pill(page, title)).toHaveCount(0);
  await expect(answers(page)).toHaveCount(2);
  const r = await regionId(page, region);
  await expect.poll(async () => {
    const nodes = await (await page.request.get(`/api/v1/regions/${r}/nodes`)).json();
    return nodes.find((n: { title: string }) => n.title === title)?.placement;
  }).toBe('main');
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
