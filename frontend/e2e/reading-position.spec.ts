import { expect, test } from '@playwright/test';
import { addRoot, answers, composer, createRegion, send } from './helpers';
import { compare, test as reportTest } from './report-session';

for (const mode of ['no-preference', 'reduce', '窄屏多行接收方'] as const) {
  test('长回答跟随末行，手动翻阅保留位置，回读不挤动正文 · ' + mode, async ({ page }) => {
    const narrow = mode === '窄屏多行接收方';
    const reducedMotion = narrow ? 'reduce' : mode;
    await page.emulateMedia({ reducedMotion });
    if (narrow) {
      // 只模拟收件方标签。引擎没有连接外部提供方，测试也不会请求追问。
      await page.route('**/settings/model?includeVersion=true', async route => {
        const settings = await (await route.fetch()).json();
        await route.fulfill({ json: { ...settings, taskModels: { followUps: {
          provider: 'openai', model: 'synthetic', profileName: '合成测试模板', baseUrl: 'https://mock.invalid/v1',
        } } } });
      });
    }
    await page.goto('/');
    await createRegion(page, '观测记录 ' + mode);
    if (narrow) {
      await send(page, '前一轮');
      await page.setViewportSize({ width: 346, height: 860 });
      await expect(page.locator('.message-actions .analysis-access')).toBeVisible();
    }
    const box = page.getByTestId('message-list');
    const gap = () => box.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
    const top = () => box.evaluate(el => el.scrollTop);
    await expect(page.locator('.context-line')).toBeVisible();
    const section = page.locator('.context-bar');
    // 在相同输入内容、同一屏宽下比较，避开刚切为窄屏时输入框的自动调高。
    if (narrow) await composer(page).fill('保留这句');
    const height = await box.evaluate(el => el.clientHeight);
    let held = false, release!: () => void, lastLine = 0;
    const ready = new Promise<void>(done => { release = done; });
    await page.route(/\/nodes\/[^/]+\/messages(?:\?regionId=[^&]+)?$/, async route => {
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
      lastLine = await reply.last().evaluate(el => el.getBoundingClientRect().bottom);
    } finally { release(); }
    await expect(answers(page)).toHaveCount(narrow ? 2 : 1);
    await expect.poll(gap).toBeLessThan(2);
    const ended = await answers(page).last().locator('.markdown').last().evaluate(el => el.getBoundingClientRect().bottom);
    expect(Math.abs(ended - lastLine)).toBeLessThan(3);
    expect(await box.evaluate(el => el.clientHeight)).toBe(height);
    await expect(composer(page)).toHaveValue('保留这句');
  });
}

reportTest('对照提示出现、展开和关闭时保留星图的节点位置和缩放', async ({ page, reports }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await createRegion(page, '阅读位置');
  for (let i = 1; i < 9; i++) await addRoot(page, '观察方向 ' + i);
  const board = page.locator('.graph-section .graph-canvas');
  await expect(board).toHaveAttribute('data-node-count', '9');
  const height = () => board.evaluate(el => el.clientHeight);
  const positions = () => board.evaluate(async el => {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const viewport = el.querySelector('.react-flow__viewport')!;
    const nodes = Array.from(el.querySelectorAll('.react-flow__node:not(.leaving)'));
    return { camera: getComputedStyle(viewport).transform,
      cards: Object.fromEntries(nodes.map(n => [n.getAttribute('data-id'), getComputedStyle(n).transform])) };
  });
  const original = await height();
  const initial = await positions();
  await page.locator('.graph-section').getByRole('button', { name:'缩小', exact:true }).click();
  await expect.poll(async () => (await positions()).camera).not.toEqual(initial.camera);
  const before = await positions();
  expect(Object.keys(before.cards)).toHaveLength(9);
  await compare(page, reports.examples[0]);
  await expect.poll(height).toBeLessThan(original);
  expect(await positions()).toEqual(before);
  await page.locator('.insight-offer summary').click();
  await expect(page.locator('.insight-material').first()).toBeVisible();
  expect(await positions()).toEqual(before);
  await page.getByRole('button', { name:'忽略这组对照' }).click();
  await expect.poll(height).toEqual(original);
  expect(await positions()).toEqual(before);
});
