import { expect, test, type Page } from '@playwright/test';
import { addRoot, composer, createRegion, currentTitle, regionId, selectTreeNode, send } from './helpers';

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
  await card.getByRole('button', { name: '来源放到独立区' }).click();
  await expect(area(page)).toContainText('独立区 2');
  await expect.poll(() => within(page, '乙题与甲题')).toBe(false);
  await card.getByRole('button', { name: '甲题', exact: true }).click(); // 从来源标签打开它
  await expect(currentTitle(page)).toHaveText('甲题');
  await expect(composer(page)).toHaveCount(0); // 放哪都一样，消解前只能看
  await expect.poll(() => within(page, '甲题')).toBe(true);

  await page.route('**/placement', (route) => route.fulfill({ status: 500, json: { detail: '写不进去' } }));
  await button(page, '放回图谱').click();
  await expect(page.locator('.notice, [role="status"], [role="alert"]').filter({ hasText: '写不进去' })).toBeVisible();
  await expect.poll(() => within(page, '甲题')).toBe(true);
});
