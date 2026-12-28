import { expect, test, type Page } from '@playwright/test';
import { addRoot, artifact, branchLast, changesThings, createRegion, currentTitle, regionId, selectTreeNode, send } from './helpers';

const panel = (page: Page) => page.getByRole('region', { name: '寻找联系' });
const find = (page: Page) => page.locator('.graph-section').getByRole('button', { name: '寻找联系', exact: true });
const viewport = (page: Page) => page.locator('.react-flow__viewport').evaluate((element) => (element as HTMLElement).style.transform);

/** 区域里会被改动的一切。 */
async function saved(page: Page, name: string) {
  const id = await regionId(page, name);
  const nodes = await (await page.request.get(`/api/v1/regions/${id}/nodes`)).json() as Array<{ id: string }>;
  const read = async (path: string) => (await page.request.get(`/api/v1${path}`)).text();
  const { regions } = await (await page.request.get('/api/v1/regions')).json() as { regions: Array<{ id: string }> };
  return Promise.all([
    JSON.stringify(regions.find((region) => region.id === id)), read(`/regions/${id}/nodes`), read(`/regions/${id}/layout`), read(`/regions/${id}/timeline`),
    read(`/regions/${id}/analysis/bigbang`), ...nodes.map((node) => read(`/nodes/${node.id}/messages`)),
  ]);
}

async function threeTopics(page: Page, name: string) {
  await page.goto('/');
  await createRegion(page, name);
  await send(page, '先随便聊聊');
  await branchLast(page, '学习率');
  await send(page, '步长太大，损失曲线为什么来回震荡？');
  await send(page, '换个话题聊聊别的');
  await addRoot(page, '小批量');
  await send(page, '样本太少，损失曲线也会跟着震荡吗？');
  await addRoot(page, '录播客');
  await send(page, '先买动圈话筒还是耳机？');
}

test('寻找联系：点下去就列出双方原话，跳过去再关掉，一切都和原来一样', async ({ page }) => {
  await threeTopics(page, '找联系');
  await selectTreeNode(page, '学习率');
  // 路径提示读完后，下次回来会少一行文字。画布变高仍要回到刚才的位置。
  await expect.poll(() => page.evaluate(() =>
    JSON.parse(localStorage.getItem('mindnova_hints') ?? '{}').seen?.['graph.path'])).toBeTruthy();
  let previous = '';
  await expect.poll(async () => {
    const next = await viewport(page);
    const still = previous === next;
    previous = next;
    return still;
  }, { intervals: [150] }).toBe(true);
  const before = await saved(page, '找联系');
  const seat = await viewport(page);
  const sent: string[] = [];
  page.on('request', (request) => { if (changesThings(request)) sent.push(new URL(request.url()).pathname); });

  await find(page).click();
  await expect(panel(page).getByRole('heading', { level: 4 })).toHaveText(['小批量']);
  await expect(panel(page)).toContainText('两边都说到「损失曲线」、「震荡」');
  await expect(panel(page)).toContainText('看过 4 个聊过的节点。有 1 个本来就和它连着，没有再列。全在本机比对，没有用到模型。');
  await expect(panel(page).locator('mark')).toHaveText(['损失曲线', '震荡', '损失曲线', '震荡']);
  await expect(panel(page)).not.toContainText('%');
  await expect(panel(page).getByRole('button', { name: /保留/ })).toHaveCount(0);
  await page.screenshot({ path: artifact('寻找联系.png') });

  await panel(page).getByRole('button', { name: /^小批量 #1/ }).click();
  await expect(currentTitle(page)).toHaveText('小批量');
  await expect.poll(() => page.evaluate(() => [...(CSS.highlights.get('evidence') ?? [])].map(String)))
    .toEqual(['样本太少，损失曲线也会跟着震荡吗']);
  await expect(page.locator('.highlight-flash')).toHaveCount(0);

  await panel(page).getByRole('button', { name: '关闭寻找联系' }).click();
  await expect(currentTitle(page)).toHaveText('学习率');
  await expect(panel(page)).toHaveCount(0);
  await expect.poll(() => viewport(page)).toBe(seat);
  expect(await saved(page, '找联系')).toEqual(before);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatch(/\/relations\/preview$/);
});

test('寻找联系：没有线索就直说，聊了新的提醒重找，换区域就收起', async ({ page }) => {
  await threeTopics(page, '没线索');
  await find(page).click();
  await expect(panel(page)).toContainText('没有找到可靠的线索');
  await panel(page).getByRole('button', { name: '看整个区域' }).click();
  await expect(panel(page).getByRole('heading', { level: 4 })).toHaveCount(1);

  await addRoot(page, '还没聊');
  await find(page).click();
  await expect(panel(page)).toContainText('这个节点还没有完整的问答，没有原话可以比。');
  await expect(panel(page)).toContainText('1 个还没有完整的问答');
  await send(page, '损失曲线震荡是坏事吗？');
  await panel(page).getByRole('button', { name: '重新找' }).click();
  await expect(panel(page).getByRole('heading', { level: 4 })).toHaveCount(2);
  await expect(panel(page).getByRole('button', { name: '重新找' })).toHaveCount(0);

  await createRegion(page, '另一个区域');
  await expect(panel(page)).toHaveCount(0);
});

test('寻找联系：手机上看完原话，能回到清单', async ({ page }) => {
  await threeTopics(page, '手机上找');
  await selectTreeNode(page, '学习率');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '打开探索工具' }).click();
  await find(page).click();
  await panel(page).getByRole('button', { name: /^小批量 #1/ }).click();
  await expect(currentTitle(page)).toHaveText('小批量');
  await page.getByRole('button', { name: '回到比较' }).click();
  await expect(panel(page).getByRole('heading', { level: 4 })).toHaveText(['小批量']);
  await expect(page.getByRole('button', { name: '回到比较' })).toHaveCount(0);
});

test('答完即找，迟到的节点清单不让新预览过期，此后再聊才提醒重找', async ({ page }) => {
  await page.goto('/');
  const name = '轮次同步';
  await createRegion(page, name);
  await send(page, '机器学习中的优化方法如何控制损失曲线震荡？');
  await addRoot(page, '梯度下降');
  const id = await regionId(page, name);
  const path = '**/regions/' + id + '/nodes';
  let allow!: () => void;
  const gate = new Promise<void>(done => { allow = done; });
  let held = 0;
  await page.route(path, async route => {
    held++;
    await gate;
    await route.continue();
  });
  await send(page, '梯度下降的损失曲线为什么震荡？');
  const mark = panel(page).getByRole('button', { name: '标注联系', exact: true });
  try {
    await expect.poll(() => held).toBeGreaterThan(0);
    await find(page).click();
    await expect(mark).toBeEnabled();
  } finally {
    allow();
  }
  await expect(page.locator('.node-tree').getByTitle('1 轮对话')).toHaveCount(2);
  await expect(mark).toBeEnabled();
  await expect(panel(page)).not.toContainText('之后又聊了新内容');
  await send(page, '如果降低学习率会怎样？');
  await expect(mark).toBeDisabled();
  await expect(panel(page)).toContainText('之后又聊了新内容');
});
