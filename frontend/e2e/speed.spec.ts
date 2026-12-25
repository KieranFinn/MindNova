import { expect, test } from '@playwright/test';
import { createRegion, openRegions, regionId, send } from './helpers';

test('200 个节点的区域打开和切换都不卡', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '两百个节点');
  await send(page, '根问题');
  const rid = await regionId(page, '两百个节点');
  const [root] = await (await page.request.get(`/api/v1/regions/${rid}/nodes`)).json();
  const [, answer] = await (await page.request.get(`/api/v1/nodes/${root.id}/messages`)).json();
  for (let batch = 0; batch < 10; batch += 1) {
    await Promise.all(Array.from({ length: 20 }, (_, index) => page.request.post(`/api/v1/nodes/${root.id}/children`, {
      data: { title: `节点 ${batch * 20 + index}`, fork_message_id: answer.id },
    })));
  }
  await page.reload();
  await expect(page.locator('.react-flow__node')).toHaveCount(201);
  await openRegions(page);
  // 从点击到标题变化、画面更新完，在页面里计时，不算自动化工具的来回
  const elapsed = await page.evaluate(async () => {
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('.tree-select')].slice(20, 40);
    const times: number[] = [];
    for (const button of buttons) {
      const started = performance.now();
      button.click();
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
      if (document.querySelector('.breadcrumbs .current')?.textContent !== button.textContent) throw new Error('没有切换');
      times.push(performance.now() - started);
    }
    return times.sort((a, b) => a - b)[Math.floor(times.length / 2)];
  });
  console.log(`200 个节点切换耗时中位数：${elapsed.toFixed(0)} ms`);
  expect(elapsed).toBeLessThan(100);
});
