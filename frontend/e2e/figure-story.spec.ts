import { expect } from '@playwright/test';
import { test } from './graphics';
import { answers, artifact, createRegion, send } from './helpers';

test.use({ example: 'story', reducedMotion: 'reduce' });

test('图先出来可以操作，讲解写坏也不丢图，点一下能补写', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '先出图');
  await send(page, '梯度下降怎样走到最低点');
  const answer = answers(page).last();
  await answer.getByRole('button', { name: '图解', exact: true }).click();
  const figure = answer.locator('figure[data-figure-id]');
  await expect(answer.getByText('图已画好，正在写讲解…')).toBeVisible();
  await expect(figure.locator('.figure-body')).toHaveAttribute('data-ready', 'true');
  await expect(figure.locator('.figure-body')).toHaveAttribute('data-walk', 'false');
  // 讲解还在写，不提示补写，图已经能用。
  await expect(answer.locator('.figure-story-missing')).toHaveCount(0);
  await expect(answer.getByRole('button', { name: '停止图解' })).toBeEnabled();
  const canvas = await figure.locator('canvas[role=img]').elementHandle();
  await page.screenshot({ path: artifact('图解-01-图先出来.png') });

  const missing = answer.getByRole('button', { name: '讲解没写好，点此补写' });
  await expect(missing).toBeVisible();
  await expect(answer.locator('.answer-scene-error')).toHaveCount(0);
  await page.screenshot({ path: artifact('图解-02-讲解没写好.png') });
  await missing.click();
  await expect(figure.locator('.figure-body')).toHaveAttribute('data-walk', 'true');
  await expect(missing).toHaveCount(0);
  await expect(figure.getByLabel('跳到讲解步骤').locator('option')).toHaveCount(3);
  // 只补了讲解，画布还是原来那一块。
  expect(await figure.locator('canvas[role=img]').evaluate((el, first) => el === first, canvas)).toBe(true);
  await page.screenshot({ path: artifact('图解-03-补写之后.png') });
  await page.reload();
  await expect(answers(page).last().locator('figure .figure-body')).toHaveAttribute('data-walk', 'true');
});
