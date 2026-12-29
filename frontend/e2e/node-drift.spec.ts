import { expect, test } from '@playwright/test';
import { answers, composer, send } from './helpers';
import { open } from './embeddedIntent';

test('第一次偏移只变灯，第二次确认后才分出两轮，并能原位撤销', async ({ page }) => {
  test.skip(!process.env.MINDNOVA_RECORD_DIR || !process.env.E2E_ENGINE_PORT, '需要隔离浏览器测试库');
  const { execFileSync } = await import('node:child_process');
  const seen = new Set<string>();
  await page.route(/\/nodes\/[^/]+\/drift\?message=/, async route => {
    const url = new URL(route.request().url());
    const answer = url.searchParams.get('message')!;
    if (!seen.has(answer) && seen.size < 3) {
      seen.add(answer);
      execFileSync('.venv/bin/python',['-B','-m','tests.drift_browser',url.pathname.split('/').at(-2)!,answer,String(seen.size)],
        {cwd:'../backend'});
    }
    await route.continue();
  });
  await open(page,true);
  await send(page,'如何理解神经网络？');
  await expect.poll(() => seen.size).toBe(1);
  await send(page,'自行车换挡为什么更省力？');
  await expect(page.locator('.drift-light')).toHaveAttribute('data-stage','1');
  await expect(page.locator('.drift-offer')).toHaveCount(0);
  await send(page,'我想看齿轮之间的传动关系');
  await expect(page.locator('.drift-light')).toHaveAttribute('data-stage','2');
  await expect(page.locator('.drift-candidate')).toContainText('机械传动');
  await expect(page.locator('.drift-offer')).toContainText('第 2、3 轮');
  await expect(answers(page)).toHaveCount(3);
  await composer(page).fill('留在原节点的草稿');
  await page.locator('.drift-offer').getByText('移至自由区').click();
  await expect(page.locator('.breadcrumbs button.current')).toHaveText('机械传动');
  await expect(answers(page)).toHaveCount(2);
  await expect(answers(page).first()).toContainText('自行车换挡');
  await expect(composer(page)).toHaveValue('');
  await page.getByRole('button', { name:'回放', exact:true }).click();
  const replay = page.getByRole('dialog', { name:'演化回放' });
  await replay.getByRole('button', { name:'暂停' }).click();
  await replay.getByRole('list', { name:'全部步骤' }).getByRole('button').filter({hasText:'里聊了第 2 轮'}).click();
  await expect(replay.locator('.replay-answer')).toContainText('自行车换挡');
  await page.keyboard.press('Escape');
  await expect(replay).toHaveCount(0);
  await composer(page).fill('自由区内没发出去的提问');
  await page.locator('.drift-offer').getByText('撤销').click();
  await expect(page.locator('.breadcrumbs button.current')).toHaveText('本机控制');
  await expect(answers(page)).toHaveCount(3);
  await expect(answers(page).first()).toContainText('神经网络');
  await expect(composer(page)).toHaveValue('留在原节点的草稿');
  await expect(page.locator('.drift-offer')).toHaveCount(0);
  await page.locator('button.unsent-link:not(.task-launcher)').click();
  await expect(page.locator('.unsent-item')).toContainText('自由区内没发出去的提问');
});
