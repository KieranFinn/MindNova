import { expect } from '@playwright/test';
import { test } from './graphics';
import { answers, createRegion, send } from './helpers';

test('单版图解只生成一次，重开定位已有结果', async ({page}) => {
  const sent:string[]=[];
  page.on('request',r=>{
    if (r.method()==='POST' && r.url().includes('/illustrations')) sent.push(new URL(r.url()).pathname);
  });
  await page.goto('/');
  await createRegion(page,'Studio');
  await send(page,'请演示梯度下降与学习率变化');
  const answer=answers(page).last();
  const button=answer.getByRole('button',{name:'图解',exact:true});
  await expect(answer.getByText('图解对比')).toHaveCount(0);
  await button.click();
  const diagram=answer.locator('.studio-page');
  await expect(diagram.locator('pre')).toContainText('Studio.plot');
  await expect(diagram.locator('summary')).toHaveText('生成详情');
  await button.click();
  await page.reload();
  await expect(diagram.locator('pre')).toContainText('Studio.plot');
  await button.click();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatch(/\/illustrations\/studio$/);
});
