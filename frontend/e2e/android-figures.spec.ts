import { expect } from '@playwright/test';
import { androidChannel } from './androidChannel';
import { forward, test } from './graphics';
import { answers, createRegion, send } from './helpers';

test.use({ example: 'story', viewport: { width: 360, height: 760 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });

test('安卓先出图，讲解断开后重开只补讲解，远程配置不在回答下重复说明', async ({ page }) => {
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
    if (r.method() === 'POST' && /\/(illustrations|lesson)(\?|$)/.test(r.url())) writes.push(r.url().split('/').pop()!);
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
  const figure = answer.locator('figure[data-figure-id]');
  const body = figure.locator('.figure-body');
  await expect(answer.getByText('图已画好，正在写讲解…')).toBeVisible();
  await expect(body).toHaveAttribute('data-ready', 'true');
  await expect(body).toHaveAttribute('data-walk', 'false');
  const id = await figure.getAttribute('data-figure-id');
  const repair = answer.getByRole('button', { name: '讲解没写好，点此补写' });
  await expect(repair).toBeVisible();
  await page.reload();
  await expect(figure).toHaveAttribute('data-figure-id', id!);
  await expect(repair).toBeEnabled();
  await repair.tap();
  await expect(body).toHaveAttribute('data-walk', 'true');
  await expect(figure).toHaveAttribute('data-figure-id', id!);
  await expect(repair).toHaveCount(0);
  await expect(figure.getByLabel('跳到讲解步骤').locator('option')).toHaveCount(3);
  expect(writes).toEqual(['illustrations', 'lesson?part=story']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
