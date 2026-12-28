import { expect } from '@playwright/test';
import { compare, concurrentReports, offer, openBigBang, test } from './report-session';
import {
  answers, artifact, branchLast, composer, createRegion, currentTitle, selectRegion,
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
  await expect(page.locator('.analysis-section [role=status]')).toContainText('新增 1 条');
  await branchLast(page, '知识分支');
  const card = page.locator('.knowledge-card');
  await expect(card).toHaveCount(1);
  await expect(page.getByRole('button', { name: '从所选回答提取 / 刷新' })).toHaveCount(0);
  await expect(card).toContainText('仅来源节点可改');
  await expect(card.getByRole('button', { name: '管理' })).toHaveCount(0);
  await card.getByRole('button', { name: '来自「知识整理」↗' }).click();
  await expect(currentTitle(page)).toHaveText('知识整理');
  await card.getByRole('button', { name: '管理' }).click();
  await card.getByRole('button', { name: '删除', exact: true }).click();
  await expect(card).toContainText('删除这张知识卡及其版本？');
  await card.getByRole('button', { name: '确定删除' }).click();
  await expect(card).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: '知识', exact: true }).click();
  await expect(page.locator('.analysis-section .empty-panel')).toContainText('还没有知识卡');
});

test('按来源开分支，把报告的下一步放进草稿，主动发送后只更新本区域', async ({ page, reports }) => {
  await page.goto('/');
  await createRegion(page, '报告乙');
  await createRegion(page, '报告甲');
  const archive = page.locator('.tool-tabs').getByRole('button', { name: 'Big Bang' });
  await compare(page, reports.examples[0], true);
  const reads: string[] = [];
  page.on('request', req => { if (req.url().includes('/analysis/bigbang?reportId=')) reads.push(req.url()); });
  await openBigBang(page, reports);
  const report = page.getByTestId('bigbang-report');
  await expect(report).toContainText('下一次验证');
  await expect(report.locator('.insight-sides .citation')).toHaveText(['报告甲 #2 ↗', '报告甲 #4 ↗']);
  expect(reads).toHaveLength(0);
  await page.screenshot({ path: artifact('report.png') });
  await report.locator('.insight-sides .citation').last().click();
  await branchLast(page, '从第二处继续验证');
  await expect(page.locator('.source-banner')).toContainText('报告甲');
  await archive.click();
  await composer(page).fill('先写下预测。');
  await report.getByRole('button', { name: '放进输入框' }).click();
  await expect(composer(page)).toHaveValue(/^先写下预测。\s*保持其余条件不变/);
  await expect(answers(page)).toHaveCount(0);
  const refreshed = page.waitForResponse(r => r.url().includes('/analysis/bigbang?reportId='));
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await expect(answers(page)).toHaveCount(1);
  expect((await (await refreshed).json()).newRounds).toBe(1);
  await expect(report).toContainText('此后多了 1 轮');
  await selectRegion(page, '报告乙');
  await expect(archive).toHaveCount(0);
  await expect(offer(page)).toHaveCount(0);
  await expect(report).toHaveCount(0);
});

for (const ending of ['断线', '停止']) {
  test(`报告刚提交就${ending}，另一个窗口又生成了报告，仍只找回自己的那份`, async ({ page, reports }) => {
    await concurrentReports(page, reports, ending);
  });
}

test('重启后机会检查失联，仍可只读找回本区域已保存的最后一份成果', async ({ page, reports }) => {
  await page.goto('/');
  await createRegion(page, '中断后的归档');
  await compare(page, reports.examples[0]);
  await openBigBang(page, reports);
  const report = page.getByTestId('bigbang-report');
  await expect(report).toContainText(reports.examples[0][0][1]);
  await page.route('**/analysis/bigbang/opportunity*', route => route.fulfill({ status: 503 }));
  const reads: string[] = [];
  page.on('request', r => { if (r.url().endsWith('/analysis/bigbang')) reads.push(r.method()); });
  await page.reload();
  await page.locator('.tool-tabs').getByRole('button', { name: 'Big Bang' }).click();
  await expect(report).toContainText(reports.examples[0][0][1]);
  expect(reads).toEqual(['GET']);
});

test('分析任务显示各自远程收件方、材料和一次调用上限，停止后逐笔核对', async ({ page, reports }) => {
  reports.remoteLabels = true;
  await page.goto('/');
  await createRegion(page, '任务边界');
  await compare(page, reports.examples[0]);
  const sent: string[] = [], cancelled: string[] = [], checked: string[] = [];
  await page.route(/\/(follow-ups|knowledge|analysis\/bigbang)$/, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON();
    expect(body.modelVersion).toEqual(expect.any(Number));
    if (route.request().url().endsWith('/analysis/bigbang')) {
      expect(body).toEqual({ requestId: expect.any(String), modelVersion: expect.any(Number),
        opportunity: expect.stringMatching(/^[0-9a-f]{32}$/), includeStudy: false });
    }
    sent.push(body.requestId);
  });
  await page.route(/\/operations\/[^/]+(\/cancel)?$/, async (route) => {
    const parts = route.request().url().split('/');
    if (parts.at(-1) === 'cancel') cancelled.push(parts.at(-2)!);
    else checked.push(parts.at(-1)!);
    await route.fulfill({ json: { state: 'cancelled' } });
  });
  const last = answers(page).last();
  const follow = last.getByRole('button', { name: '追问建议', exact: true });
  await expect(follow).toHaveAccessibleDescription(/本轮问答和路径标题.*研究模板.*follow\.invalid.*最多 1 次.*可停止.*收费/);
  await expect(last.locator('.analysis-access')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.left-sidebar')).toBeHidden();
  await expect(page.locator('.right-sidebar')).toBeHidden();
  await follow.scrollIntoViewIfNeeded();
  expect(await last.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
  await page.screenshot({ path: artifact('外发范围-追问窄屏.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 1440, height: 960 });
  expect(sent).toHaveLength(0);
  await follow.click();
  await expect.poll(() => sent.length).toBe(1);
  await last.getByRole('button', { name: '停止追问' }).click();
  await expect(last.getByRole('status')).toContainText('已停止生成追问建议');

  await last.getByRole('button', { name: '知识卡', exact: true }).click();
  const knowledge = page.getByRole('button', { name: '从所选回答提取 / 刷新', exact: true });
  await expect(knowledge).toHaveAccessibleDescription(/所选问答和回答编号.*研究模板.*cards\.invalid.*最多 1 次.*可停止.*收费/);
  await expect(page.locator('.analysis-section .analysis-access')).toBeVisible();
  await expect(knowledge).toBeEnabled();
  await page.screenshot({ path: artifact('外发范围-知识提取.png'), animations: 'disabled' });
  await knowledge.click();
  await expect.poll(() => sent.length).toBe(2);
  await page.getByRole('button', { name: '停止提取' }).click();
  await expect(page.locator('.analysis-section [role=status]')).toContainText('已停止提取知识');
  await expect(knowledge).toBeEnabled();

  await page.locator('.tool-tabs').getByRole('button', { name: '图谱' }).click();
  await expect(offer(page)).toHaveAccessibleDescription(/本区域的思路名称与问答节选.*研究模板.*report\.invalid.*1 次.*可停止.*收费/);
  await page.getByText('查看发送内容', { exact: true }).click();
  const rows = page.locator('.insight-material');
  for (const [i, [question, answer]] of reports.examples[0].entries()) {
    await expect(rows.nth(i)).toContainText(question);
    await expect(rows.nth(i)).toContainText(answer);
  }
  await page.screenshot({ path: artifact('外发范围-区域报告.png'), animations: 'disabled' });
  expect(sent).toHaveLength(2);
  await offer(page).click();
  await expect.poll(() => sent.length).toBe(3);
  await page.getByRole('button', { name: '停止生成', exact: true }).click();
  await expect(page.locator('.report-section [role=status]')).toContainText('已停止这次分析');
  expect(new Set(sent).size).toBe(3);
  expect(cancelled).toEqual(sent);
  expect(checked).toEqual(sent);
});

test('追问和知识在停止前已经保存，按原请求只读找回且不重复收费', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '停止时已保存');
  await send(page, '模拟一次停止和提交相撞');
  await expect(page.locator('.analysis-access')).toHaveCount(0);
  const committed: string[] = [];
  await page.route(/\/(follow-ups|knowledge)$/, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    expect(response.ok()).toBeTruthy();
    committed.push(route.request().postDataJSON().requestId);
  });
  await page.getByRole('button', { name: '追问建议', exact: true }).click();
  await expect.poll(() => committed.length).toBe(1);
  const recall = page.waitForResponse((res) => res.url().includes('/follow-ups?') && res.request().method() === 'GET');
  await page.getByRole('button', { name: '停止追问' }).click();
  expect(new URL((await recall).url()).searchParams.get('requestId')).toBe(committed[0]);
  await expect(page.locator('.suggestion-list > button').first()).toBeVisible();
  await answers(page).last().getByRole('button', { name: '知识卡', exact: true }).click();
  await page.getByRole('button', { name: '从所选回答提取 / 刷新', exact: true }).click();
  await expect.poll(() => committed.length).toBe(2);
  await page.getByRole('button', { name: '停止提取' }).click();
  await expect(page.locator('.knowledge-card')).toHaveCount(1);
  await expect(page.getByText(/已停止提取知识|已停止生成追问建议/)).toHaveCount(0);
  expect(committed).toHaveLength(2);
});

test('停止结果未知时不给成功提示，也不自动重发分析', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '未知的收费状态');
  await send(page, '这是一段合成对话');
  let sent = 0;
  await page.route('**/follow-ups', () => { sent++; });
  await page.route('**/operations/**', (route) => route.fulfill({ json: { state: 'unknown' } }));
  await page.getByRole('button', { name: '追问建议', exact: true }).click();
  await expect.poll(() => sent).toBe(1);
  await page.getByRole('button', { name: '停止追问' }).click();
  await expect(page.locator('.suggestion-list [role=alert]')).toContainText('无法确认停止结果');
  await expect(page.getByText('已停止生成追问建议。')).toHaveCount(0);
  const toggle = page.getByRole('button', { name: '追问建议', exact: true });
  await toggle.click();
  await toggle.click();
  await expect(page.locator('.suggestion-list [role=alert]')).toContainText('无法确认停止结果');
  await expect(page.locator('.suggestion-list').getByRole('button', { name: '重试' })).toBeEnabled();
  expect(sent).toBe(1);
});

for (const late of ['空结果', '旧报告']) {
  test(`回看时的${late}迟到，不会盖掉刚完成的报告`, async ({ page, reports }) => {
    if (late === '空结果') await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await createRegion(page, '旧读晚到');
    await compare(page, reports.examples[0]);
    await openBigBang(page, reports);
    const report = page.getByTestId('bigbang-report');
    await expect(report).toContainText(reports.examples[0][0][1]);
    await page.getByRole('button', { name: '关闭 Big Bang' }).click();
    await compare(page, reports.examples[1]);
    const held = Promise.withResolvers<() => Promise<void>>();
    await page.route('**/analysis/bigbang?reportId=*', async route => {
      const response = await reports.reply(route.request());
      expect(response.body).toContain(reports.examples[0][0][1]);
      held.resolve(() => route.fulfill(late === '空结果' ? { body: 'null', contentType: 'application/json' } : response));
    }, { times: 1 });
    await page.locator('.tool-tabs').getByRole('button', { name: 'Big Bang' }).click();
    const release = await held.promise;
    await offer(page).click();
    await expect(report).toContainText(reports.examples[1][0][1]);
    if (late === '空结果') await expect(page.locator('.bigbang.done, .report-content.arriving')).toHaveCount(0);
    const read = page.waitForResponse(res => res.url().includes('/analysis/bigbang?reportId='));
    await release();
    await (await read).finished();
    await expect(page.getByLabel('回看历次 Big Bang').locator('option')).toHaveCount(2);
    await expect(report).toContainText(reports.examples[1][0][1]);
    await expect(report.locator('.citation').first()).toBeVisible();
  });
}

test('检查原有知识卡时停止，尚未发起的模型请求和取消操作都不发送', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '提取前停止');
  await send(page, '一条新问题');
  await answers(page).last().getByRole('button', { name: '知识卡', exact: true }).click();
  const extract = page.getByRole('button', { name: '从所选回答提取 / 刷新', exact: true });
  await expect(extract).toBeEnabled();
  const writes: string[] = [];
  page.on('request', (req) => {
    if (req.method() === 'POST' && /\/(knowledge|cancel)$/.test(req.url())) writes.push(req.url());
  });
  let reading = false;
  await page.route('**/knowledge', (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    reading = true;
  });
  await extract.click();
  await expect.poll(() => reading).toBeTruthy();
  await page.getByRole('button', { name: '停止提取' }).click();
  await expect(page.locator('.analysis-section [role=status]')).toContainText('已停止提取知识');
  await expect(extract).toBeEnabled();
  expect(writes).toEqual([]);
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
