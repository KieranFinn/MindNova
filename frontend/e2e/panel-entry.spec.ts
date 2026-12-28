import { expect, test, type Page } from '@playwright/test';
import { createRegion, currentTitle } from './helpers';

const command = (page: Page, detail: string) =>
  page.evaluate(name => window.dispatchEvent(new CustomEvent('shell', { detail: name })), detail);

test('抽屉打开后键盘留在可见的栏内，正常与减动关闭时都回到入口', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '步行路线');
  await page.setViewportSize({ width: 648, height: 768 });
  const seat = page.locator('.conversation-seat:not([hidden])');
  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    await page.emulateMedia({ reducedMotion });
    for (const button of ['.regions-button', '.tools-button']) {
      const opener = page.locator(button);
      await opener.press('Enter');
      const panel = page.locator('aside.drawer-open');
      await expect(panel.locator('.drawer-close')).toBeFocused();
      await expect(seat).toHaveJSProperty('inert', true);
      await page.keyboard.press('Tab');
      await expect(panel.locator(':focus')).toHaveCount(1);
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Escape');
      await expect(opener).toBeFocused();
      await expect(seat).toHaveJSProperty('inert', false);
    }
  }
});

test('换栏数不滑过正文，主动关抽屉的第一帧就不再截住操作', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 1300, height: 790 });
  await page.goto('/');
  await createRegion(page, '晨雾');
  const left = page.locator('.left-sidebar');
  const right = page.locator('.right-sidebar');
  for (const [side, width] of [[right, 930], [left, 680]] as const) {
    await page.setViewportSize({ width, height: 790 });
    expect(await side.evaluate(el => getComputedStyle(el).visibility)).toBe('hidden');
    expect(await side.evaluate(el => el.getAnimations().length)).toBe(0);
  }
  for (const [open, side] of [['.regions-button', left], ['.tools-button', right]] as const) {
    await page.locator(open).click();
    await expect(side).toBeInViewport({ ratio: .98 });
    const active = await side.evaluate(async el => {
      el.querySelector<HTMLButtonElement>('.drawer-close')!.click();
      await new Promise(requestAnimationFrame);
      return (el as HTMLElement).inert || getComputedStyle(el).visibility === 'hidden';
    });
    expect(active).toBe(true);
    await expect(side).toBeHidden();
  }
});

test('切回窗口过场就位，关闭后马上反向打开仍能操作', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 850, height: 730 });
  await page.goto('/');
  await createRegion(page, '风速');
  const graph = page.locator('.right-sidebar');
  await page.locator('.tools-button').click();
  await expect(graph).toHaveClass(/drawer-open/);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  expect(await graph.evaluate(el => el.getAnimations().filter(x => x.playState === 'running').length)).toBe(0);
  await graph.locator('.drawer-close').click();
  await command(page, 'panel-graph');
  await expect(graph).toBeInViewport({ ratio: .98 });
  await graph.locator('.drawer-close').focus();
  await expect(graph.locator('.drawer-close')).toBeFocused();
});

test('常驻侧栏不盖遮罩，缩放窗口不会自动重开之前的抽屉', async ({ page }) => {
  await page.setViewportSize({ width: 930, height: 780 });
  await page.goto('/');
  await createRegion(page, '观测录入');
  await command(page, 'new-region');
  const scrim = page.getByRole('button', { name: '关闭抽屉' });
  const name = page.getByRole('textbox', { name: '区域名称' });
  await expect(scrim).toHaveCount(0);
  await name.click();
  await name.fill('潮汐时间');
  await name.press('Escape');
  await expect(name).toHaveCount(0);
  const graph = page.getByRole('complementary', { name: '探索工具' });
  await command(page, 'panel-graph');
  await expect(graph).toBeInViewport({ ratio: .98 });
  await expect(scrim).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  // CSS 会先隐藏遮罩。等应用也切回常驻栏，避免两次改宽合并在同一帧里。
  await expect(graph).not.toHaveClass(/drawer-(open|closing)/);
  await expect(graph).toBeInViewport({ ratio: .98 });
  await expect(scrim).toHaveCount(0);
  await page.setViewportSize({ width: 930, height: 780 });
  await expect(graph).toBeHidden();
  await page.getByRole('button', { name: '打开探索工具' }).click();
  const full = graph.getByRole('button', { name: '全屏', exact: true });
  await full.click();
  await page.keyboard.press('Escape');
  await expect(full).toBeVisible();
  await expect(scrim).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(graph).toBeHidden();
  await expect(currentTitle(page)).toHaveText('观测录入');
});

test('预读回放不取历史，加载中按 Esc 后即使代码到达也不会弹回', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const reads: string[] = [];
  page.on('request', r => { if (new URL(r.url()).pathname.endsWith('/timeline')) reads.push(r.url()); });
  await page.route('**/features/replay/Replay.tsx*', async route => { await gate; await route.continue(); });
  try {
    await page.goto('/');
    await createRegion(page, '风速记录');
    const open = page.getByRole('button', { name: '回放', exact: true });
    const pending = page.waitForRequest('**/features/replay/Replay.tsx*');
    await open.focus();
    await pending;
    expect(reads).toHaveLength(0);
    await open.press('Enter');
    await expect(page.locator('.deferred-dialog:modal')).toBeVisible();
    await page.keyboard.press('Escape');
    const ready = page.waitForResponse('**/features/replay/Replay.tsx*');
    release();
    await ready;
    await expect(open).toBeFocused();
    await expect(page.locator('dialog:modal')).toHaveCount(0);
    expect(reads).toHaveLength(0);
    await open.press('Enter');
    await expect(page.locator('.replay:modal .replay-steps')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(open).toBeFocused();
  } finally {
    release();
  }
});
