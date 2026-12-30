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

  test('平板三栏的图谱按所在栏聚焦，缩放键留在图外，展开全部仍能切回', async ({ page }) => {
    await androidChannel(page);
    await page.setViewportSize({ width:1024, height:768 });
    await openMany(page,'潮间带分布',false,21);
    const panel = graph(page);
    const local = panel.locator('.react-flow__node .graph-node');
    await expect(panel.getByRole('button', { name:'看全部' })).toBeVisible();
    await expect.poll(() => local.count()).toBeGreaterThan(1);
    expect(await local.count()).toBeLessThan(22);
    const canvas = (await panel.locator('.scope-canvas').boundingBox())!;
    expect(canvas.width).toBeLessThan(320);
    await expect.poll(() => local.evaluateAll(items => Math.min(...items.map(el => el.getBoundingClientRect().height)))).toBeGreaterThanOrEqual(44);
    const zoom = (await panel.getByRole('button', { name:'适应画布' }).boundingBox())!;
    expect(zoom.y).toBeGreaterThanOrEqual(canvas.y + canvas.height - 1);
    await click(page,'看全部');
    await expect(board(page)).toHaveAttribute('data-node-count','22');
    await click(page,'聚焦当前');
    await expect(board(page)).not.toHaveAttribute('data-node-count','22');
    await expect(currentTitle(page)).toHaveText('潮间带分布');
  });

  test('放大字号后能筛选关系、查找长标题，横屏输入组名也能看见已选项和保存键', async ({ page }) => {
    await androidChannel(page);
    await page.addInitScript(() => localStorage.setItem('mindnova.textSizes.v1', JSON.stringify({ right:150 })));
    await openMany(page, '潮汐、风向与沿海水位变化的长期观测记录', false, 22);
    await page.getByRole('button', { name:'打开探索工具' }).tap();
    const dialog = page.locator('dialog:modal');
    const tiny = { width:844, height:118 };
    const wide = { width:702, height:342 };
    await page.setViewportSize(wide);
    const tabs = graph(page).locator('.map-toolbar .view-switch button');
    await expect(tabs).toHaveCount(3);
    expect(await tabs.evaluateAll(items => items.every(el => el.scrollWidth <= el.clientWidth + 1))).toBe(true);
    await click(page, '关系网');
    await page.setViewportSize({ width:320, height:672 });
    await click(page, '筛选');
    const filters = dialog.locator('select');
    await expect(filters).toHaveCount(3);
    await expect.poll(() => filters.evaluateAll(items => items.every(el => {
      const r = el.getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth && r.height >= 44;
    }))).toBe(true);
    await dialog.getByRole('button', { name:'关闭筛选关系网' }).tap();
    await click(page, '定位');
    await dialog.getByLabel('按标题查找').fill('样方19');
    await page.setViewportSize(tiny);
    await expect(dialog.getByRole('button', { name:'样方19' })).toBeInViewport({ ratio:.95 });
    await dialog.getByRole('button', { name:'关闭定位节点' }).tap();
    await page.setViewportSize(wide);
    await click(page, '知识层级');
    await click(page, '管理分组');
    const name = dialog.getByLabel('主题名称');
    await expect(name).toBeVisible();
    await expect(name).not.toBeFocused();
    await dialog.locator('label.view-member').nth(1).tap();
    await dialog.locator('label.view-member').nth(2).tap();
    await name.tap();
    await page.setViewportSize(tiny);
    await name.fill('近期样方');
    await expect(name).toBeInViewport({ ratio:.95 });
    await expect(dialog.getByText(/已选 2 项/)).toBeInViewport({ ratio:.95 });
    await expect(dialog.getByRole('button', { name:'保存分组' })).toBeInViewport({ ratio:.95 });
  });

  test('横屏查回放时能读到命中的步骤，跟学核对页从头显示且章节不盖住范围说明', async ({ page }) => {
    await androidChannel(page);
    await page.goto('/');
    await createRegion(page, '海岸观测与实验条件的记录');
    const id = await regionId(page, '海岸观测与实验条件的记录');
    const [root] = await (await page.request.get('/api/v1/regions/' + id + '/nodes')).json();
    for (let i = 1; i <= 9; i++) {
      const added = await page.request.post('/api/v1/nodes/' + root.id + '/children', { data:{ title:'潮间带样方' + i } });
      expect(added.ok()).toBe(true);
    }
    await page.reload();
    await page.getByRole('button', { name:'打开探索工具' }).tap();
    await page.locator('.graph-section').getByRole('button', { name:'回放' }).tap();
    const replay = page.locator('dialog.replay');
    const lookup = replay.getByRole('searchbox');
    await lookup.fill('潮间带样方');
    await page.setViewportSize({ width:844, height:118 });
    const next = replay.getByRole('button', { name:'下一个结果' });
    await expect(next).toBeInViewport({ ratio:1 });
    expect((await next.boundingBox())!.width).toBeGreaterThanOrEqual(44);
    await next.tap();
    const heading = replay.locator('.replay-detail h3').first();
    await expect(heading).toContainText('潮间带样方');
    await expect(heading).toBeInViewport({ ratio:.95 });
    await page.setViewportSize({ width:320, height:630 });
    await replay.getByRole('button', { name:'导出跟学' }).tap();
    const panel = replay.locator('.share-panel');
    await panel.getByRole('button', { name:'全程' }).tap();
    await expect(panel.getByRole('checkbox').first()).not.toBeChecked();
    await panel.evaluate(el => el.scrollTop = el.scrollHeight);
    await panel.getByRole('button', { name:'预览公开材料' }).tap();
    await expect(panel.locator('.share-chapter')).toHaveCount(10);
    await expect(panel.locator('p').first()).toBeInViewport({ ratio:1 });
    await expect(panel.getByRole('button', { name:'重新选择' })).toBeInViewport({ ratio:1 });
    expect(await panel.locator('.share-list.preview').evaluate(el =>
      el.lastElementChild!.getBoundingClientRect().bottom <= el.nextElementSibling!.getBoundingClientRect().top)).toBe(true);
  });

  test('抽屉合上后连续新建思路，键盘不会挤掉图谱两侧节点', async ({ page }) => {
    await androidChannel(page);
    const portrait = { width: 390, height: 796 };
    await page.setViewportSize(portrait);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await createRegion(page, '月球观测');
    const id = await regionId(page, '月球观测');
    const [root] = await (await page.request.get('/api/v1/regions/' + id + '/nodes')).json();
    expect((await page.request.post('/api/v1/nodes/' + root.id + '/children', { data: { title: '月相变化' } })).ok()).toBe(true);
    await page.reload();
    const open = page.getByRole('button', { name: '打开探索工具' });
    await open.tap();
    const cards = board(page).locator('.react-flow__node .graph-node');
    await expect(cards).toHaveCount(2);
    await page.getByRole('button', { name: '关闭探索工具' }).tap();
    for (let i = 1; i <= 4; i++) {
      await page.locator('.regions-button').tap();
      await page.locator('.left-sidebar').getByRole('button', { name: '新思路', exact: true }).tap();
      await page.setViewportSize({ ...portrait, height: 517 });
      const name = '观测记录 ' + i;
      await page.locator('.add-root-form input').fill(name);
      await page.getByRole('button', { name: '开始对话' }).tap();
      await expect(currentTitle(page)).toHaveText(name);
      await page.setViewportSize(portrait);
    }
    await open.tap();
    await expect(cards).toHaveCount(6);
    await expect.poll(() => board(page).evaluate(canvas => {
      const r = canvas.getBoundingClientRect();
      return [...canvas.querySelectorAll('.graph-node')].filter(node => {
        const a = node.getBoundingClientRect();
        return a.left >= r.left - 1 && a.right <= r.right + 1 && a.top >= r.top - 1 && a.bottom <= r.bottom + 1;
      }).length;
    })).toBe(6);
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

test('Android · 启动时先打开区域栏，迟到的节点清单不会收起它', async ({ page }) => {
  await androidChannel(page);
  await page.goto('/');
  const title = '恢复期间打开区域栏';
  await createRegion(page, title);
  const id = await regionId(page, title);
  const loading = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  await page.route('**/regions/' + id + '/nodes', async route => {
    loading.resolve();
    await resume.promise;
    await route.continue();
  });
  await page.setViewportSize({ width: 360, height: 720 });
  const drawer = page.locator('.left-sidebar');
  try {
    await page.reload();
    await loading.promise;
    await page.getByRole('button', { name: '打开区域栏' }).click();
    await expect(drawer).toHaveClass(/drawer-open/);
  } finally {
    resume.resolve();
  }
  await expect(currentTitle(page)).toHaveText(title);
  await expect(drawer).toHaveClass(/drawer-open/);
  await page.getByRole('button', { name: '＋ 新建' }).click();
  await expect(page.getByRole('textbox', { name: '区域名称' })).toBeVisible();
});
