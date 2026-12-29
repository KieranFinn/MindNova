import { expandRegions } from './helpers';
import { expect } from '@playwright/test';
import { draw, test } from './graphics';
import { addRoot, createRegion } from './helpers';

// 每条使用独立的合成区域和本机引擎，搜索、计数不依赖并发运行的其他用例。
test.use({ viewport: { width: 1440, height: 900 }, reducedMotion: 'no-preference' });

test('单一节点仍能开新思路，有第二个节点才提供融合与联系', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '潮汐记录');
  const map = page.locator('.graph-section');
  const pair = map.getByRole('button', { name: /^(⋎ 融合|寻找联系)$/ });
  await expect(pair).toHaveCount(0);
  await expect(map.locator('[data-hint="graph.path"]')).toHaveCount(0);
  await addRoot(page, '海风记录');
  await expect(pair).toHaveCount(2);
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

test('全屏选项切换时底色滑动，改变窗口尺寸时始终贴合按钮', async ({ page }) => {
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
  const rail = page.getByRole('group', { name: '图谱视图' });
  await rail.getByText('关系网').click();
  await expect(rail).toHaveAttribute('data-aligned', 'move');
  const track = await rail.evaluateHandle(el => {
    const selected = el.querySelector<HTMLElement>('[aria-pressed=true]')!;
    const errors: number[] = [];
    const initial = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (initial === el.clientWidth) return;
      const surface = getComputedStyle(el, '::before');
      const x = new DOMMatrix(surface.transform).m41;
      errors.push(Math.abs(x - selected.offsetLeft), Math.abs(parseFloat(surface.width) - selected.offsetWidth));
    });
    observer.observe(el);
    return () => { observer.disconnect(); return errors; };
  });
  for (const width of [1480, 1520, 1600, 1650, 1500, 1360]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  }
  const errors = await track.evaluate(done => done());
  expect(errors.length).toBeGreaterThan(2);
  expect(Math.max(...errors)).toBeLessThanOrEqual(1);
  // 全屏和侧栏复用同一套视图按钮。每个选项、回放与全屏在切换时都留在同一位置。
  await page.locator('.map-toolbar').getByRole('button', { name: '退出全屏' }).click();
  await page.locator('.graph-section').evaluate(el => Promise.all(el.getAnimations()
    .filter(a => a.id === 'travel').map(a => a.finished.catch(() => null))));
  const positions = () => page.locator('.map-toolbar :is(.map-window, .view-switch) button')
    .evaluateAll(buttons => buttons.map(button => {
      const { left, top, width, height } = button.getBoundingClientRect();
      return [left, top, width, height];
    }));
  const before = await positions();
  for (const label of ['思维星图', '知识层级', '关系网']) {
    await rail.getByText(label).dblclick();
    await expect(rail.getByText(label)).toHaveAttribute('aria-pressed', 'true');
    expect(await positions()).toEqual(before);
  }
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
  // 分隔线中点是收起按钮，双击它上方的可拖动部分。
  await grip.dblclick({position:{x:box.width/2,y:box.height/4}});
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
