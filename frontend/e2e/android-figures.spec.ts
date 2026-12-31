import { expect } from '@playwright/test';
import { androidChannel } from './androidChannel';
import { forward, test } from './graphics';
import { answers, createRegion, send } from './helpers';

test.use({ viewport: { width: 360, height: 760 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });

test('安卓只请求一次 Studio 图解，重开取存档，远程配置不在回答下重复说明', async ({ page }) => {
  await androidChannel(page);
  await page.addInitScript(() => localStorage.setItem('mindnova_hints', JSON.stringify({ mode: 'always' })));
  // 只替换页面读到的地址，全部请求仍走本机合成服务。
  await page.route('**/api/v1/settings/model?*', async route => {
    const response = await forward(route);
    const model = await response.json();
    await route.fulfill({ response, json: { ...model, baseUrl: 'https://model.invalid/v1', taskModels: {} } });
  });
  const writes: string[] = [];
  page.on('request', r => {
    if (r.method() === 'POST' && r.url().includes('/illustrations')) writes.push(new URL(r.url()).pathname);
  });
  await page.goto('/');
  await createRegion(page, '安卓图解');
  await send(page, '梯度下降怎样走到最低点');
  const answer = answers(page).last();
  for (const name of ['追问建议', '图解', '生题', '复制']) {
    await expect(answer.getByRole('button', { name, exact: true })).toBeEnabled();
  }
  await expect(answer).not.toContainText(/追问将发送|图解最多|生题每批|可能收费|model\.invalid/);
  await expect(page.locator('.composer-hint:visible, .intent-disclosure:visible, [data-hint]:visible')).toHaveCount(0);
  await answer.getByRole('button', { name: '图解', exact: true }).tap();
  const diagram = answer.locator('.studio-page');
  // HTTP 测试页没有打包的源和隔离票据。设备用例在原生 WebView 里验证图形和交互。
  await expect(diagram.locator('pre')).toContainText('Studio.plot');
  await expect(diagram.locator('iframe')).toHaveCount(0);
  await expect(diagram.locator('summary')).toHaveText('生成详情');
  await expect(answer.getByText(/图解对比|补网页对比|重建动态图解/)).toHaveCount(0);
  await page.reload();
  await expect(diagram.locator('pre')).toContainText('Studio.plot');
  await answer.getByRole('button', {name: '图解', exact: true}).tap();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatch(/\/illustrations\/studio$/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
