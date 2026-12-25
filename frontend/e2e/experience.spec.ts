import { expect, test } from '@playwright/test';
import {
  answers, artifact, branchLast, composer, createRegion, currentTitle, openRegions, regionId, selectRegion,
  selectText, selectTreeNode, send,
} from './helpers';

test('输入法选字时按回车不会发送，Shift+回车换行，回车才发送', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '输入法');
  await composer(page).fill('guanghe');
  for (const init of [{ key: 'Enter', isComposing: true }, { key: 'Enter', keyCode: 229 }]) {
    await composer(page).evaluate((box, event) => {
      box.dispatchEvent(new KeyboardEvent('keydown', { ...event, bubbles: true, cancelable: true }));
    }, init);
  }
  await expect(composer(page)).toHaveValue('guanghe');
  await expect(page.locator('.message')).toHaveCount(0);
  await composer(page).press('Shift+Enter');
  await expect(composer(page)).toHaveValue('guanghe\n');
  await composer(page).press('Enter');
  await expect(answers(page)).toHaveCount(1);
  await expect(composer(page)).toBeFocused();
});

test('生成中可以写下一句，Esc 停止后半截还在，刷新后仍能重新生成且不重复提问', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '停止与重试');
  await composer(page).fill(`很长的问题${'，再补充一点背景'.repeat(300)}`);
  await composer(page).press('Enter');
  await expect(page.locator('.streaming .markdown')).toContainText('离线回答');
  await composer(page).pressSequentially('下一句草稿');
  await composer(page).press('Enter');
  await expect(composer(page)).toHaveValue('下一句草稿');
  await composer(page).press('Escape');
  await expect(page.getByRole('alert')).toContainText('已停止生成');
  await expect(page.locator('.message.assistant[data-status="interrupted"]')).toContainText('离线回答');

  await page.reload();
  await expect(page.locator('.message.assistant')).toContainText('未完成');
  await page.getByRole('button', { name: '重新生成' }).click();
  await expect(answers(page)).toHaveCount(1);
  await expect(page.locator('.message.user')).toHaveCount(1);
  await expect(page.locator('.message.assistant')).toHaveCount(1);
  await expect(composer(page)).toHaveValue('下一句草稿');
});

test('刚按停止就点重新生成：后端还没收尾，也不会白点', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '停止后马上重试');
  await composer(page).fill(`很长的问题${'，再补充一点背景'.repeat(300)}`);
  await composer(page).press('Enter');
  await expect(page.locator('.streaming .markdown')).toContainText('离线回答');
  let busy = 3;
  await page.route('**/messages?stream=v2', (route) => {
    busy -= 1;
    return busy >= 0 ? route.fulfill({ status: 409, json: { detail: '这个节点正在生成回答，请等它完成' } }) : route.continue();
  });
  await composer(page).press('Escape');
  await page.getByRole('button', { name: '重新生成' }).click();
  await expect(answers(page)).toHaveCount(1);
  await expect(page.locator('.message.user')).toHaveCount(1);
  await expect(composer(page)).toHaveValue('');
});

test('后端没收下的问题退回输入框，不会凭空消失', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '被拒绝的问题');
  await page.route('**/messages?stream=v2', (route) => route.fulfill({ status: 422, json: { detail: '这条消息太长，请拆开再发' } }));
  await composer(page).fill('一个太长的问题');
  await composer(page).press('Enter');
  await expect(page.getByRole('alert')).toContainText('请拆开再发');
  await expect(composer(page)).toHaveValue('一个太长的问题');
  await expect(page.locator('.message')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '重试原请求' })).toHaveCount(0);
  await page.unroute('**/messages?stream=v2');
  await composer(page).press('Enter');
  await expect(answers(page)).toHaveCount(1);
});

test('公式和代码能正确显示，模型给的图片不会自动加载', async ({ page }) => {
  const outside: string[] = [];
  page.on('request', (request) => { if (!request.url().startsWith('http://127.0.0.1')) outside.push(request.url()); });
  await page.goto('/');
  await createRegion(page, '公式与代码');
  await send(page, '\\(E=mc^2\\)\n\n```python\ndef f(x):\n    return x\n```\n\n![偷看](https://example.invalid/leak.png?q=secret)');
  const answer = answers(page).last();
  await expect(answer.locator('.katex')).toHaveCount(1);
  await expect(answer.locator('.hljs-keyword').first()).toHaveText('def');
  await expect(answer.locator('img')).toHaveCount(0);
  await expect(answer.getByRole('link', { name: /图片：偷看/ })).toHaveAttribute('href', /example\.invalid/);
  expect(outside).toEqual([]);
});

test('选中一句话可以引用，也可以只针对它开分支', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '划词');
  await send(page, '第一问');
  const sentence = answers(page).last().locator('.markdown p').last();
  await selectText(page, sentence, 180);
  await page.getByRole('button', { name: '引用', exact: true }).click();
  await expect(composer(page)).toHaveValue(/^> 这是离线演示/);
  await expect(composer(page)).toBeFocused();

  await selectText(page, sentence, 180);
  await page.getByRole('button', { name: '就这句分支' }).click();
  await expect(page.locator('.source-banner')).toContainText('划词');
  await expect(currentTitle(page)).toContainText('这是离线演示');
  await expect(composer(page)).toHaveValue(/^> 这是离线演示/);
  await selectTreeNode(page, '划词');
  await expect(composer(page)).toHaveValue(/^> 这是离线演示/);
});

test('小票写明模型看到了什么，兄弟分支互不可见', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '小票');
  await send(page, '根问题');
  await expect(answers(page).last().locator('.receipt')).toContainText('只有这个问题本身');
  await branchLast(page, '甲');
  await send(page, '甲的问题');
  await expect(answers(page).last().locator('.receipt')).toContainText('来源路径 2 条消息');
  await selectTreeNode(page, '小票');
  await send(page, '分叉之后的新问题');
  await branchLast(page, '乙');
  await send(page, '乙的问题');
  await expect(answers(page).last().locator('.receipt')).toContainText('来源路径 4 条消息');
});

test('知识卡可以删除，切换节点后不会带着别处的提取按钮', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '知识整理');
  await send(page, '根问题');
  await answers(page).last().getByRole('button', { name: '知识卡' }).click();
  await page.getByRole('button', { name: '从所选回答提取 / 刷新' }).click();
  await expect(page.locator('.knowledge-card')).toHaveCount(1);
  await expect(page.getByRole('status')).toContainText('新增 1 条');
  await branchLast(page, '知识分支');
  await expect(page.locator('.knowledge-card')).toHaveCount(1);
  await expect(page.getByRole('button', { name: '从所选回答提取 / 刷新' })).toHaveCount(0);
  await page.locator('.knowledge-card').getByRole('button', { name: '删除' }).click();
  await page.getByRole('button', { name: '确定删除？' }).click();
  await expect(page.locator('.knowledge-card')).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: '知识', exact: true }).click();
  await expect(page.locator('.empty-panel')).toContainText('还没有知识卡');
});

test('报告的下一步能直接开分支，之后提示新增轮次，切到别的区域不会串', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '报告乙');
  await createRegion(page, '报告甲');
  await send(page, '甲的问题');
  await page.getByRole('button', { name: '✦ 生成 BigBang 区域报告' }).click();
  await expect(page.getByRole('button', { name: '生成区域报告', exact: true })).toBeDisabled();
  await expect(page.locator('.report-section .empty-panel')).toContainText('还差 2 轮');
  await send(page, '第二问');
  await send(page, '第三问');
  await page.getByRole('button', { name: '生成区域报告', exact: true }).click();
  const report = page.getByTestId('bigbang-report');
  await expect(report).toContainText('下一步可以问');
  await expect(report.locator('.citation').first()).toContainText('报告甲 #1');
  await page.screenshot({ path: artifact('report.png') });

  await report.getByRole('button', { name: '从来源分支追问' }).last().click();
  await expect(page.locator('.source-banner')).toContainText('报告甲');
  await expect(answers(page)).toHaveCount(1);
  await expect(page.locator('.notice-banner')).toContainText('多了 1 轮');

  await selectRegion(page, '报告乙');
  await expect(page.locator('.report-section .empty-panel')).toContainText('还差 3 轮');
  await expect(report).toHaveCount(0);
});

test('区域可以导出成 Markdown，主题刷新后保留', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '导出 与 主题');
  await send(page, '要导出的问题');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出区域 导出 与 主题' }).click();
  expect((await download).suggestedFilename()).toBe('导出 与 主题.md');

  await page.getByRole('button', { name: /^设置/ }).click();
  await page.getByText('工坊').click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'workshop');
  await expect(answers(page)).toHaveCount(1);
});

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
