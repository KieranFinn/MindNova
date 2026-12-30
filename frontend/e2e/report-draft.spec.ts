import { expect } from '@playwright/test';
import { compare, openBigBang, test } from './report-session';
import { addRoot, composer, createRegion, currentTitle, selectTreeNode } from './helpers';

for (const keepSource of [false, true]) {
  test('查报告出处后草稿写入明确选择的对话，关报告保持原位 · ' + (keepSource ? '选当前出处' : '默认出发对话'), async ({ page, reports }) => {
    await page.goto('/');
    await createRegion(page, '起点');
    await compare(page, reports.examples[0]);
    await openBigBang(page, reports);
    const close = page.getByRole('button', { name: '关闭 Big Bang' });
    await close.click();
    await composer(page).fill('出处原稿');
    await addRoot(page, '独立检验');
    await composer(page).fill('我的预测');
    await page.locator('.tool-tabs').getByRole('button', { name: 'Big Bang' }).click();
    const report = page.getByTestId('bigbang-report');
    await report.locator('.insight-sides .citation').first().click();
    await expect(currentTitle(page)).toHaveText('起点');
    await expect(composer(page)).toHaveValue('出处原稿');
    const destination = report.getByLabel('草稿位置');
    await expect(destination.locator('option:checked')).toContainText('独立检验');
    if (keepSource) await destination.selectOption({ index: 1 });
    const writes: string[] = [];
    page.on('request', r => { if (r.method() === 'POST' && /\/(messages|analysis\/bigbang)$/.test(r.url())) writes.push(r.url()); });
    await report.getByRole('button', { name: '放进输入框' }).click();
    const at = keepSource ? '起点' : '独立检验';
    const expected = keepSource ? /^出处原稿\s*保持其余条件不变/ : /^我的预测\s*保持其余条件不变/;
    await expect(currentTitle(page)).toHaveText(at);
    await expect(composer(page)).toHaveValue(expected);
    await expect(page.locator('.reading-return')).toHaveCount(0);
    await close.click();
    await expect(currentTitle(page)).toHaveText(at);
    await expect(composer(page)).toHaveValue(expected);
    await selectTreeNode(page, keepSource ? '独立检验' : '起点');
    await expect(composer(page)).toHaveValue(keepSource ? '我的预测' : '出处原稿');
    expect(writes).toEqual([]);
  });
}
