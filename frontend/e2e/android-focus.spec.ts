import { expect, test, type Page } from '@playwright/test';
import { androidChannel } from './androidChannel';
import { createRegion, currentTitle, regionId } from './helpers';

const graph = (page: Page) => page.locator('.graph-section');
const board = (page: Page) => graph(page).locator('.graph-canvas');
const click = (page: Page, name: string) => graph(page).getByRole('button', { name, exact: true }).click();

async function openMany(page: Page, title: string, waitForCanvas = false, count = 64) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  const ready = page.waitForResponse(item => item.request().method() === 'POST' && item.url().endsWith('/regions'));
  await createRegion(page, title);
  expect((await ready).ok()).toBeTruthy();
  const id = await regionId(page, title);
  const url = '/api/v1/regions/' + id + '/nodes';
  const [root] = await (await page.request.get(url)).json();
  const nodes = [root, ...Array.from({ length: count }, (_, i) => ({
    ...root, title: '样方' + i, id: 'item-' + i, parentId: root.id,
  }))];
  const release = Promise.withResolvers<void>();
  await page.route('**' + url, async route => {
    if (waitForCanvas) await release.promise;
    await route.fulfill({ json: nodes });
  });
  try {
    await page.reload();
    if (waitForCanvas) {
      await expect(board(page)).toHaveAttribute('data-node-count', '0');
      await board(page).evaluate(() => new Promise<void>(ok => requestAnimationFrame(() => requestAnimationFrame(() => ok()))));
    }
  } finally {
    release.resolve();
  }
  await expect(currentTitle(page)).toHaveText(title);
}

test('Android · 窄栏首次打开大区域，即使先绘制了空画布，也仍从聚焦开始', async ({ page }) => {
  await androidChannel(page);
  await openMany(page, '等清单再显示', true);
  await expect(graph(page).getByRole('button', { name: '看全部', exact: true })).toBeVisible();
  const count = Number(await board(page).getAttribute('data-node-count'));
  expect(count).toBeGreaterThan(0);
  expect(count).toBeLessThan(65);
  await click(page, '看全部');
  await expect(board(page)).toHaveAttribute('data-node-count', '65');
});

test('Android · 全图和聚焦分别保留缩放，来回切换不覆盖另一边的镜头', async ({ page }) => {
  await androidChannel(page);
  await openMany(page, '分别查看两种范围');
  const view = () => board(page).locator('.react-flow__viewport').evaluate(el => getComputedStyle(el).transform);
  await click(page, '看全部');
  await expect(board(page)).toHaveAttribute('data-node-count', '65');
  const initial = await view();
  await click(page, '放大');
  await expect.poll(view).not.toEqual(initial);
  const full = await view();
  await click(page, '聚焦当前');
  await expect(board(page)).not.toHaveAttribute('data-node-count', '65');
  const local = await view();
  await click(page, '缩小');
  await expect.poll(view).not.toEqual(local);
  const compact = await view();
  await click(page, '看全部');
  await expect.poll(view).toEqual(full);
  await click(page, '聚焦当前');
  await expect.poll(view).toEqual(compact);
});

test.describe('手机图谱', () => {
  test.use({ viewport: { width: 320, height: 680 }, hasTouch: true, isMobile: true });

  test('小屏直接跳组，切换范围与旋转后导航和缩放键都不会挡住卡片', async ({ page }) => {
    await androidChannel(page);
    await openMany(page, '步道的海拔记录');
    await page.getByRole('button', { name: '打开探索工具' }).tap();
    const panel = graph(page);
    const picker = panel.getByRole('combobox', { name: '分组' });
    await picker.selectOption('1');
    await expect(picker).toHaveValue('1');
    const check = async () => {
      await expect.poll(() => panel.evaluate(el => {
        const visible = [...el.querySelectorAll<HTMLElement>('.map-window button, .map-actions button, .map-scope button, .map-scope select')];
        return visible.length > 5 && visible.every(button => {
          const { x, y, width, height } = button.getBoundingClientRect();
          return width >= 44 && height >= 44 && x >= 0 && y >= 0 &&
            x + width <= innerWidth + 1 && y + height <= innerHeight + 1 &&
            button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
        });
      })).toBeTruthy();
      const canvas = await panel.locator('.scope-canvas').boundingBox();
      const zoom = await panel.getByRole('button', { name: '适应画布' }).boundingBox();
      expect(zoom!.y).toBeGreaterThanOrEqual(canvas!.y + canvas!.height - 1);
    };
    await check();
    await click(page, '看全部');
    await expect(board(page)).toHaveAttribute('data-node-count', '65');
    await check();
    await page.setViewportSize({ width: 805, height: 358 });
    await check();
    await click(page, '全屏');
    await check();
  });

  test('大区按需挂载图谱，合上重开保留镜头，常驻栏也能首次展开', async ({ page }) => {
    await androidChannel(page);
    await page.setViewportSize({ width: 390, height: 796 });
    await openMany(page, '河道样方', false, 200);
    await expect(graph(page)).toHaveCount(0);
    const open = page.getByRole('button', { name: '打开探索工具' });
    await open.tap();
    const view = () => board(page).locator('.react-flow__viewport').evaluate(el => getComputedStyle(el).transform);
    await expect(board(page)).toBeVisible();
    const count = Number(await board(page).getAttribute('data-node-count'));
    expect(count).toBeGreaterThan(1);
    expect(count).toBeLessThan(201);
    const initial = await view();
    await click(page, '放大');
    await expect.poll(view).not.toEqual(initial);
    const zoomed = await view();
    await page.locator('.right-sidebar .drawer-close').tap();
    await open.tap();
    await expect.poll(view).toEqual(zoomed);
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.getByRole('button', { name: '收起探索工具' }).tap();
    await page.reload();
    await expect(currentTitle(page)).toHaveText('河道样方');
    await expect(graph(page)).toHaveCount(0);
    await open.tap();
    await expect(board(page)).toBeVisible();
  });

  test('长清单跳到末尾仍可操作，来回滚动不重复绘制全部节点', async ({ page }) => {
    await androidChannel(page);
    await openMany(page, '海岸样方', false, 200);
    await page.getByRole('button', { name: '打开区域栏' }).tap();
    const list = page.locator('.node-tree').first();
    const row = (i: number) => list.locator('[aria-posinset="' + i + '"]');
    await expect(row(1)).toBeInViewport();
    await expect(row(1)).toHaveAttribute('aria-setsize', '201');
    await expect(list.locator('button[tabindex="0"]')).toHaveCount(1);
    await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await expect(row(200)).toBeInViewport();
    await row(200).locator('.tree-action').tap();
    await expect(page.locator('.space-menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await row(200).locator('.tree-select').press('Home');
    await expect(row(1).locator('.tree-select')).toBeFocused();
    await expect(row(1)).toBeInViewport();
    await expect(row(200)).toHaveCount(0);
    await expect(list.locator('button[tabindex="0"]')).toHaveCount(1);
  });
});
