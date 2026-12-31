import { expect, test, type Page } from '@playwright/test';
import { artifact, currentTitle, expandRegions, openRegions } from './helpers';

/** 不依赖其他并发测试积累了多少区域。真实建一条深路径，另外两份滚动清单只填充标题。 */
async function busySide(page: Page, count: number) {
  const made = await page.request.post('/api/v1/regions', { data: { name: '学习率与目标函数的关系' } });
  await expect(made).toBeOK();
  const root = await made.json();
  let id = root.rootNodeId, title = '';
  for (let n = 1; n <= 13; n++) {
    title = `第${n}组训练损失与验证集误差的变化`;
    const child = await page.request.post(`/api/v1/nodes/${id}/children`, { data: { title } });
    await expect(child).toBeOK();
    id = (await child.json()).id;
  }
  const earlier = Array.from({ length: 9 }, (_, i) => ({
    ...root, id: 'old-' + i, rootNodeId: 'old-root-' + i, name: '参考区域' + i, createdAt: '2023-01-01T00:00:00Z',
  }));
  await page.route('**/api/v1/regions', route => route.fulfill({ json: { regions: [root, ...earlier] } }));
  await page.route('**/api/v1/capsules', route => route.fulfill({ json: Array.from({ length: count }, (_, i) => ({
    id: 'idea-' + i, title: '灵感记录' + i, createdAt: root.createdAt,
  })) }));
  await page.goto('/');
  await openRegions(page);
  await page.getByRole('button', { name: '展开灵感胶囊' }).click();
  await expect(page.locator('.capsule-row')).toHaveCount(count);
  const item = page.getByTestId('tree-node-' + id).locator('.tree-select');
  await item.press('Enter');
  await expect(currentTitle(page)).toHaveText(title);
  await openRegions(page);
  await expandRegions(page);
  return item;
}

test('区域和胶囊同时占满时，桌面和窄窗完整显示深路径、设置和当前标题', async ({ page }) => {
  const item = await busySide(page, 5);
  const side = page.locator('.left-sidebar');
  for (const [width, height] of [[1440, 790], [1024, 720], [1240, 620], [1180, 448], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate((native) => {
      if (native) document.documentElement.dataset.shell = 'window';
      else delete document.documentElement.dataset.shell;
    }, width === 1024);
    await expect(item).toBeInViewport({ ratio: .99, timeout: 3000 });
    if (height >= 720) {
      await expect(side.locator('.settings-button')).toBeInViewport({ ratio: .99 });
      await expect(side.locator('.chat-picker-toggle')).toBeInViewport({ ratio: .99 });
      expect(await side.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    }
    await page.screenshot({ path: artifact('侧栏-路径-' + height + '.png') });
  }
  // 用户主动向上翻时，不强行把他拉回末尾。
  await side.locator('.node-tree').evaluate(el => { el.scrollTop = 0; });
  await expect(side.locator('.tree-select').first()).toBeInViewport({ ratio: .99 });
});

test.describe('触屏路径列表', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test('显示最近 20 条时缩短抽屉，所选标题可见，搜索和软键盘不会把焦点拉走', async ({ page }) => {
    const item = await busySide(page, 20);
    const side = page.locator('.left-sidebar');
    for (const height of [790, 695, 428, 812]) {
      await page.setViewportSize({ width: 390, height });
      await expect(item).toBeInViewport({ ratio: .99, timeout: 3000 });
      await expect(side.getByText('最近 20 条')).toBeVisible();
      await page.screenshot({ path: artifact('侧栏-满队列-' + height + '.png') });
    }
    await expandRegions(page);
    const search = side.getByRole('textbox', { name: '搜索区域' });
    await search.fill('参考');
    await page.setViewportSize({ width: 390, height: 365 });
    await expect(search).toBeFocused();
    await expect(search).toBeInViewport({ ratio: .99 });
    await expect(search).toHaveValue('参考');
    await page.screenshot({ path: artifact('侧栏-短屏搜索.png') });
  });
});
