import { expect, test } from '@playwright/test';
import { answers, composer, createRegion } from './helpers';

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test('长回答跟随末行，手动翻阅保留位置，回读不挤动正文 · ' + reducedMotion, async ({ page }) => {
    await page.emulateMedia({ reducedMotion });
    await page.goto('/');
    await createRegion(page, '观测记录 ' + reducedMotion);
    const box = page.getByTestId('message-list');
    const gap = () => box.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
    const top = () => box.evaluate(el => el.scrollTop);
    await expect(page.locator('.context-line')).toBeVisible();
    const section = page.locator('.context-bar');
    const height = await box.evaluate(el => el.clientHeight);
    let held = false, release!: () => void;
    const ready = new Promise<void>(done => { release = done; });
    await page.route('**/nodes/*/messages', async route => {
      if (route.request().method() === 'GET') { held = true; await ready; }
      await route.continue();
    });
    const text = Array.from({ length: 64 }, (_, i) =>
      '**第 ' + (i + 1) + ' 组**\n\n- 标记观测点\n- 对比潮位与岸线\n').join('\n');
    try {
      await composer(page).fill(text);
      await composer(page).press('Enter');
      const reply = page.locator('.streaming .markdown');
      await expect(reply).toContainText('第 7 组');
      await expect.poll(() => reply.evaluate(el => el.parentElement!.getAnimations({ subtree: true })
        .filter(a => a instanceof CSSAnimation && a.animationName === 'breathe').length)).toBe(reducedMotion === 'reduce' ? 0 : 1);
      const manual = await box.evaluate(el => { el.scrollTop -= 440; return el.scrollTop; });
      await composer(page).fill('保留这句');
      await expect(reply).toContainText('第 28 组');
      expect(await top()).toBe(manual);
      await box.evaluate(el => { el.scrollTop = el.scrollHeight; });
      await expect.poll(() => held).toBe(true);
      await expect(reply).toContainText('第 64 组');
      await expect.poll(gap).toBeLessThan(2);
      await expect(section.locator('.context-line')).toBeVisible();
      expect(await box.evaluate(el => el.clientHeight)).toBe(height);
    } finally { release(); }
    await expect(answers(page)).toHaveCount(1);
    await expect.poll(gap).toBeLessThan(2);
    expect(await box.evaluate(el => el.clientHeight)).toBe(height);
    await expect(composer(page)).toHaveValue('保留这句');
  });
}
