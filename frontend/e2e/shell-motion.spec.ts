import { expandRegions } from './helpers';
import { expect } from '@playwright/test';
import { draw, test } from './graphics';
import { addRoot, createRegion } from './helpers';

// 每条使用独立的合成区域和本机引擎，搜索、计数不依赖并发运行的其他用例。
test.use({ viewport: { width: 1440, height: 900 }, reducedMotion: 'no-preference' });

test('单一节点仍能开新思路，有第二个节点才提供融合', async ({ page }) => {
  const obsolete: string[] = [];
  page.on('request', request => {
    if (/\/regions\/[^/]+\/(views|groups|relations)(\/|$)/.test(new URL(request.url()).pathname)) obsolete.push(request.url());
  });
  await page.goto('/');
  await createRegion(page, '潮汐记录');
  const map = page.locator('.graph-section');
  const pair = map.getByRole('button', { name: '⋎ 融合' });
  await expect(pair).toHaveCount(0);
  await expect(map.locator('[data-hint="graph.path"]')).toHaveCount(0);
  await addRoot(page, '海风记录');
  await expect(pair).toHaveCount(1);
  await expect(map.getByRole('button', { name: '寻找联系' })).toHaveCount(0);
  await expect(map.getByRole('group', { name: '图谱视图' })).toHaveCount(0);
  await map.getByRole('button', { name: '环形星轨' }).click();
  await page.reload();
  await expect(map.getByRole('button', { name: '环形星轨' })).toHaveAttribute('aria-pressed','true');
  expect(obsolete).toEqual([]);
});

test('新建区域有反馈，取消搜索时旧区域直接归位', async ({ page }) => {
  await page.goto('/');
  for (const name of ['岛屿', '海风', '洋流', '沙滩', '海鸟', '潮汐']) await createRegion(page, name);
  const search = page.getByRole('textbox', { name: '搜索区域' });
  const entrances = await page.evaluateHandle(() => {
    const seen: string[] = [];
    document.addEventListener('animationstart', e => {
      const row = e.target as HTMLElement;
      if (e.animationName === 'slide-item' && row.matches('.region-row')) {
        seen.push(row.querySelector('.region-name')!.textContent!);
      }
    });
    return () => seen.splice(0);
  });
  await createRegion(page, '雨量');
  await expect.poll(() => entrances.evaluate(pop => pop())).toContain('雨量');
  await page.evaluate(() => Promise.all(document.getAnimations()
    .filter(a => a instanceof CSSAnimation && a.animationName === 'slide-item')
    .map(a => a.finished.catch(() => null))));
  await expandRegions(page);
  await search.fill('雨量');
  await expect(page.locator('.region-row')).toHaveCount(1);
  await search.clear();
  await expect(page.locator('.region-row')).toHaveCount(7);
  await expect(page.locator('.region-row.entering:not(.active)')).toHaveCount(0);
  expect(await entrances.evaluate(pop => pop())).toEqual([]);
});

test('全屏与侧栏只保留单行工具，缩放窗口后能退出全屏', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '海岸观测');
  const enter = page.locator('.graph-section').getByRole('button', { name: '全屏', exact: true });
  // 连线在全屏到位之前就会测量接点。过渡中的可见尺寸必须等于排版尺寸。
  const drift = await enter.evaluate(async button => {
    if (!(button instanceof HTMLButtonElement)) throw new Error('没有全屏按钮');
    const plane = button.closest<HTMLElement>('.graph-section')!;
    button.click();
    let max = 0;
    for (let i = 0; i < 4; i++) {
      await new Promise(requestAnimationFrame);
      const box = plane.getBoundingClientRect();
      max = Math.max(max, Math.abs(box.width - plane.offsetWidth), Math.abs(box.height - plane.offsetHeight));
    }
    return max;
  });
  await expect(page.locator('.graph-full')).toBeVisible();
  expect(drift).toBeLessThanOrEqual(1);
  const toolbar = page.locator('.graph-section .map-toolbar');
  await expect(toolbar.locator('.view-switch')).toHaveCount(0);
  for (const width of [1480, 1520, 1600, 1650, 1500, 1360]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  }
  await page.locator('.map-toolbar').getByRole('button', { name: '退出全屏' }).click();
  await page.locator('.graph-section').evaluate(el => Promise.all(el.getAnimations()
    .filter(a => a.id === 'travel').map(a => a.finished.catch(() => null))));
  await expect(enter).toBeVisible();
  await expect(toolbar.getByRole('button', {name:'回放'})).toBeVisible();
  await expect(toolbar.locator('.view-switch')).toHaveCount(0);
});

test('分栏在极限处不重复写入，拖动可撤回，复位和窗口缩放保持同步', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '速度变化');
  await draw(page, '观察沿曲面的下降过程');
  await page.getByRole('button', { name: '移至右侧' }).click();
  const grip = page.getByRole('separator', { name: '调整对话与右栏的宽度' });
  const width = async (pixels: number) => {
    await expect(grip).toHaveAttribute('aria-valuenow', String(pixels));
    await expect(grip).toHaveAttribute('aria-valuetext', '右栏宽度 ' + pixels + ' 像素');
    await expect.poll(async () => (await page.locator('.right-sidebar').boundingBox())?.width).toBe(pixels);
  };
  await width(720);
  await grip.press('Shift+ArrowRight');
  await width(656);
  const box = (await grip.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, 420);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 92, 420, { steps: 6 });
  await width(564);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await width(656);
  await grip.press('End');
  const max = Number(await grip.getAttribute('aria-valuemax'));
  await width(max);
  const updates = await grip.evaluateHandle(el => {
    let writes = 0;
    const observer = new MutationObserver(list => { writes += list.length; });
    observer.observe(el, { attributes: true, attributeFilter: ['aria-valuenow', 'aria-valuetext'] });
    return () => { observer.disconnect(); return writes; };
  });
  for (let i = 0; i < 8; i++) await grip.press('ArrowLeft');
  expect(await updates.evaluate(done => done())).toBe(0);
  await page.setViewportSize({ width: 720, height: 900 });
  await width(370);
  await page.setViewportSize({ width: 1440, height: 900 });
  await width(max);
  await grip.press('Enter');
  await width(720);
  await grip.press('Home');
  await width(350);
  // 分隔线中间是收起按钮，在上段双击复位。
  await grip.dblclick({position:{x:box.width/2,y:160}});
  await width(720);
  await page.setViewportSize({ width: 656, height: 850 });
  const seat = page.locator('.conversation-seat:not([hidden])');
  const panel = page.locator('.right-sidebar');
  await expect(panel).toHaveClass(/drawer-open/);
  await expect(seat).toHaveJSProperty('inert', false);
  await panel.getByRole('button', { name: '图谱', exact: true }).click();
  await expect(seat).toHaveJSProperty('inert', true);
  await panel.getByRole('button', { name: '交互', exact: true }).click();
  await expect(seat).toHaveJSProperty('inert', false);
  await seat.locator('[data-dock-toggle]:visible').first().click();
  await expect(panel).toBeHidden();
});
