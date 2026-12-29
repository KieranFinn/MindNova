import { expect, test, type Page } from '@playwright/test';
import { androidChannel } from './androidChannel';
import { createRegion, currentTitle, regionId } from './helpers';

const graph = (page: Page) => page.locator('.graph-section');
const board = (page: Page) => graph(page).locator('.graph-canvas');
const click = (page: Page, name: string) => graph(page).getByRole('button', { name, exact: true }).click();

async function openMany(page: Page, title: string, waitForCanvas = false) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  const ready = page.waitForResponse(item => item.request().method() === 'POST' && item.url().endsWith('/regions'));
  await createRegion(page, title);
  expect((await ready).ok()).toBeTruthy();
  const id = await regionId(page, title);
  const url = '/api/v1/regions/' + id + '/nodes';
  const [root] = await (await page.request.get(url)).json();
  const nodes = [root, ...Array.from({ length: 64 }, (_, i) => ({ ...root, title: '样方' + i, id: 'item-' + i }))];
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
