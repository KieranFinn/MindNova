import { expect, test } from '@playwright/test';
import {
  rootAction, artifact, branchLast, createRegion, nodeId, openRegions, regionId, selectRegion, selectTreeNode, send,
} from './helpers';
import { compare, openBigBang, test as reportTest } from './report-session';

test('T4 切换区域后迟到片段仍隔离，失败不显示完成', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '延迟 A');
  await page.getByRole('textbox', { name: '输入消息' }).fill('A_FLOW_MARKER');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await createRegion(page, '延迟 B');
  await send(page, 'B_FLOW_MARKER');
  await selectRegion(page, '延迟 A');
  await expect(page.locator('.message.assistant[data-status="completed"]').last()).toContainText('A_FLOW_MARKER');
  await expect(page.locator('.message.assistant[data-status="completed"]').last()).not.toContainText('B_FLOW_MARKER');

  await send(page, '[模拟中断] 中断测试');
  await expect(page.getByRole('alert').filter({ hasText: '模拟回答中途断开' })).toBeVisible();
  await expect(page.locator('.message.assistant[data-status="completed"]')).toHaveCount(1);
  await page.reload();
  await expect(page.locator('.message.assistant[data-status="interrupted"]')).toContainText('未完成');
  await send(page, '中断后聊天仍可用');
  await expect(page.locator('.message.assistant[data-status="completed"]').last()).toContainText('中断后聊天仍可用');
});

test('T5 390px 窄屏抽屉、刷新与草稿', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await createRegion(page, '移动研究');
  await send(page, '移动端根问题');
  await branchLast(page, '移动子分支');
  await page.getByRole('textbox', { name: '输入消息' }).fill('移动端保留草稿');
  await page.reload();
  await expect(page.locator('.breadcrumbs button.current')).toHaveText('移动子分支');
  await expect(page.getByRole('textbox', { name: '输入消息' })).toHaveValue('移动端保留草稿');
  await expect(page.locator('.left-sidebar')).not.toBeInViewport();
  await page.getByRole('button', { name: '打开探索工具' }).click();
  await expect(page.locator('.right-sidebar')).toBeInViewport();
  await page.getByRole('button', { name: '关闭探索工具' }).click();
  await expect(page.locator('.right-sidebar')).not.toBeInViewport();
  await page.screenshot({ path: artifact('T5-mobile-390.png'), fullPage: true });
});

test('T6 图谱联动、祖先高亮、拖拽持久化、整理与删除', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '图谱区域');
  await send(page, '根回答');
  await branchLast(page, '图谱 B');
  await send(page, 'B 的回答');
  await branchLast(page, '图谱 C');
  await selectTreeNode(page, '图谱区域');
  await page.locator('.message.assistant[data-status="completed"]').last().getByRole('button', { name: '从这里分支' }).click();
  await page.getByRole('textbox', { name: '分支标题' }).fill('图谱 D');
  await page.getByRole('button', { name: '创建分支', exact: true }).click();

  const rootId = await nodeId(page, '图谱区域');
  const bId = await nodeId(page, '图谱 B');
  const cId = await nodeId(page, '图谱 C');
  const dId = await nodeId(page, '图谱 D');
  await page.locator(`.react-flow__node[data-id="${dId}"]`).click();
  await expect(page.locator('.breadcrumbs button.current')).toHaveText('图谱 D');
  await page.locator(`.react-flow__node[data-id="${bId}"]`).click();
  await expect(page.locator(`.react-flow__node[data-id="${rootId}"]`)).toHaveClass(/active-path/);
  await expect(page.locator(`.react-flow__node[data-id="${bId}"]`)).toHaveClass(/active-path/);
  await expect(page.locator(`.react-flow__node[data-id="${dId}"]`)).not.toHaveClass(/active-path/);
  await expect(page.locator(`[data-testid="tree-node-${bId}"]`)).toHaveAttribute('data-selected', 'true');

  const rid = await regionId(page, '图谱区域');
  const initialLayout = await (await page.request.get(`/api/v1/regions/${rid}/layout`)).json();
  const before = initialLayout.positions.find((item: { nodeId: string }) => item.nodeId === cId) ?? { x: 500, y: 0 };
  const box = await page.locator(`.react-flow__node[data-id="${cId}"]`).boundingBox();
  expect(box).not.toBeNull();
  const saved = page.waitForResponse((item) => item.url().endsWith(`/nodes/${cId}/space`) && item.request().method() === 'PUT');
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width / 2 + 90, box!.y + box!.height / 2 + 60, { steps: 12 });
  await page.mouse.up();
  expect((await saved).status()).toBe(200);
  await expect.poll(async () => {
    const layout = await (await page.request.get(`/api/v1/regions/${rid}/layout`)).json();
    const point = layout.positions.find((item: { nodeId: string }) => item.nodeId === cId);
    return point ? Math.abs(point.x - before.x) + Math.abs(point.y - before.y) : 0;
  }).toBeGreaterThan(40);
  const persisted = await (await page.request.get(`/api/v1/regions/${rid}/layout`)).json();
  const savedPoint = persisted.positions.find((item: { nodeId: string }) => item.nodeId === cId);
  await page.reload();
  const refreshed = await (await page.request.get(`/api/v1/regions/${rid}/layout`)).json();
  expect(refreshed.positions.find((item: { nodeId: string }) => item.nodeId === cId)).toEqual(savedPoint);

  const beforeNodes = await (await page.request.get(`/api/v1/regions/${rid}/nodes`)).json();
  const reorganized = page.waitForResponse((item) => item.url().endsWith(`/regions/${rid}/layout`) && item.request().method() === 'DELETE');
  await page.getByRole('button', { name: '重新整理' }).click();
  expect((await reorganized).status()).toBe(200);
  const afterNodes = await (await page.request.get(`/api/v1/regions/${rid}/nodes`)).json();
  expect(afterNodes.map((node: { id: string; parentId: string }) => [node.id, node.parentId])).toEqual(
    beforeNodes.map((node: { id: string; parentId: string }) => [node.id, node.parentId]),
  );
  await selectTreeNode(page, '图谱 C');
  await page.getByRole('button', { name: '删除节点 图谱 C' }).click();
  await page.getByRole('button', { name: '确认删除' }).click();
  await page.reload();
  await expect(page.locator(`.react-flow__node[data-id="${cId}"]`)).toHaveCount(0);
  await expect(page.locator(`.react-flow__node[data-id="${dId}"]`)).toHaveCount(1);
  await page.screenshot({ path: artifact('T6-graph.png'), fullPage: true });
});

test('多个同级起点一起抽象，保留旧路径和草稿，新起点仍能向下分支', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '梯度下降');
  await send(page, '步长如何选择');
  await branchLast(page, '学习率');
  const input = page.getByRole('textbox', { name: '输入消息' });
  await input.fill('原来的草稿');
  const tree = page.locator('.tree-section');
  await tree.getByRole('button', { name: '新思路', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '思路名称' })).toBeFocused();
  await page.getByRole('textbox', { name: '思路名称' }).fill('牛顿法');
  await page.getByRole('button', { name: '开始对话' }).click();
  await expect(page.locator('.breadcrumbs button')).toHaveText(['牛顿法']);
  await tree.getByRole('button', { name: '向上归纳', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('梯度下降');
  await expect(dialog).toContainText('牛顿法');
  await dialog.getByRole('button', { name: '开始归纳' }).click();
  await expect(dialog).toContainText('优化方法');
  await expect(page.locator('.react-flow__node')).toHaveCount(3);
  await dialog.getByRole('button', { name: '采用归纳' }).click();
  await expect(page.locator('.breadcrumbs button')).toHaveText(['优化方法']);
  await page.reload();
  await expect(page.locator('.breadcrumbs button')).toHaveText(['优化方法']);
  await expect(page.locator('.react-flow__node')).toHaveCount(4);
  await expect(page.locator('.react-flow__node.virtual')).toHaveCount(0);
  await selectTreeNode(page, '学习率');
  await expect(page.locator('.breadcrumbs button')).toHaveText(['优化方法', '梯度下降', '学习率']);
  await expect(page.locator('.depth-label')).toContainText('第 2 层');
  await expect(input).toHaveValue('原来的草稿');
  await page.getByRole('button', { name: /回到来源回答/ }).click();
  await expect(page.locator('.message.highlighted')).toContainText('步长如何选择');
  await selectTreeNode(page, '优化方法');
  await send(page, '如何比较不同方法');
  await branchLast(page, '收敛速度');
  await expect(page.locator('.breadcrumbs button')).toHaveText(['优化方法', '收敛速度']);
});

test('单起点抽象后，补全虚影不会发送，原样也能问，回答、确认后才转实', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '梯度下降');
  const graph = page.locator('.graph-section');
  await rootAction(page, '向上归纳');
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '开始归纳' }).click();
  await expect(dialog).toContainText('牛顿法');
  await dialog.getByRole('button', { name: '采用归纳' }).click();
  const candidate = graph.locator('.react-flow__node').filter({ hasText: '牛顿法' });
  await expect(graph.locator('.react-flow__node.virtual')).toHaveCount(2);
  await expect(graph.locator('.react-flow__edge.virtual')).toHaveCount(2);
  await graph.getByRole('button', { name: '全屏', exact: true }).click();
  // 踩过：底色丢了，下面的界面全透上来
  await expect(page.locator('.graph-full')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await candidate.click();
  await expect(page.locator('.graph-full')).toHaveCount(0);
  const input = page.getByRole('textbox', { name: '输入消息' });
  const confirm = page.getByRole('button', { name: '确认关联' });
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('');
  await expect(input).toHaveAttribute('placeholder', '牛顿法不用手动选步长，为什么离最低点远时还可能发散？');
  const prompt = await input.getAttribute('placeholder');
  for (const key of ['Tab', 'Enter']) {
    await input.fill('');
    await input.press(key);
    await expect(input).toHaveValue(prompt!);
    await expect(page.getByRole('button', { name: '发送', exact: true })).toBeEnabled();
    await expect(page.locator('.message.user')).toHaveCount(0);
  }
  // 按住 Enter 不放，只补全，不会接着发出去
  await input.fill('');
  for (let held = 0; held < 4; held += 1) await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(input).toHaveValue(prompt!);
  await expect(page.locator('.message.user')).toHaveCount(0);
  await expect(confirm).toHaveCount(0);
  await send(page, prompt!);
  await expect(confirm).toBeVisible();
  await expect(candidate).toHaveClass(/virtual/);
  await expect(page.getByRole('button', { name: '从这里分支' })).toHaveCount(0);
  await page.reload();
  await expect(candidate).toHaveClass(/virtual/);
  await confirm.click();
  await expect(candidate).not.toHaveClass(/virtual/);
  await expect(graph.locator('.react-flow__edge.virtual')).toHaveCount(1);
  await expect(page.getByRole('button', { name: '从这里分支' })).toBeVisible();
  await page.reload();
  await expect(graph.locator('.react-flow__node.virtual')).toHaveCount(1);
  await expect(page.locator('.breadcrumbs button')).toHaveText(['优化方法', '牛顿法']);
});

test('在手机上取消抽象或找不到联系时，原来的起点保持独立', async ({ page }) => {
  await page.setViewportSize({ width: 340, height: 760 });
  await page.goto('/');
  await createRegion(page, '梯度下降');
  await expect(page.locator('.left-sidebar')).not.toBeInViewport();
  await openRegions(page);
  const tree = page.locator('.tree-section');
  const dialog = page.getByRole('dialog');
  await tree.getByRole('button', { name: '向上归纳', exact: true }).click();
  await dialog.getByRole('button', { name: '开始归纳' }).click();
  await expect(dialog).toContainText('牛顿法');
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(tree.locator('.tree-row')).toHaveCount(1);
  await tree.getByRole('button', { name: '新思路', exact: true }).click();
  await page.getByRole('textbox', { name: '思路名称' }).fill('[无关联]');
  await dialog.getByRole('button', { name: '开始对话' }).click();
  await expect(page.locator('.breadcrumbs button')).toHaveText(['[无关联]']);
  await expect(page.locator('.left-sidebar')).not.toBeInViewport();
  await openRegions(page);
  await tree.getByRole('button', { name: '向上归纳', exact: true }).click();
  await dialog.getByRole('button', { name: '开始归纳' }).click();
  await expect(dialog).toContainText('暂未找到共同主题');
  await expect(dialog.getByRole('button', { name: '采用归纳' })).toHaveCount(0);
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(tree.locator('.tree-row')).toHaveCount(2);
});

reportTest('T7 追问仅执行一次、知识去重、报告刷新与引用回跳', async ({ page, reports }) => {
  const posts: string[] = [];
  page.on('request', request => {
    if (request.url().endsWith('/analysis/bigbang') && request.method() === 'POST') posts.push(request.postDataJSON().requestId);
  });
  await page.goto('/');
  await createRegion(page, '分析区域');
  await send(page, '分析根问题');
  await page.getByRole('button', { name: '追问建议' }).click();
  const suggestion = page.locator('.suggestion-list > button').first();
  await expect(suggestion).toBeVisible();
  await suggestion.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect(page.locator('.source-banner')).toBeVisible();
  await expect(page.locator('.message.assistant[data-status="completed"]')).toHaveCount(1);
  // 和界面读取同一个临时应用。独立的 page.request 会绕过浏览器的会话路由。
  const read = (path: string) => page.evaluate(async path => {
    const response = await fetch('/api/v1/' + path);
    if (!response.ok) throw new Error('无法读回本次测试的数据');
    return response.json();
  }, path);
  const rid = await page.locator('.graph-section').getAttribute('data-region-id');
  expect(rid).toBeTruthy();
  const nodes = await read(`regions/${rid}/nodes`);
  expect(nodes).toHaveLength(2);
  const child = nodes.find((node: { parentId: string | null }) => node.parentId);
  const childMessages = await read(`nodes/${child.id}/messages`);
  expect(childMessages.filter((message: { role: string }) => message.role === 'user')).toHaveLength(1);
  expect(childMessages.filter((message: { role: string }) => message.role === 'assistant')).toHaveLength(1);

  await selectTreeNode(page, '分析区域');
  await page.locator('.message.assistant[data-status="completed"]').getByRole('button', { name: '知识卡' }).click();
  await page.getByRole('button', { name: '从所选回答提取 / 刷新' }).click();
  await expect(page.locator('.knowledge-card')).toHaveCount(1);
  await page.getByRole('button', { name: '从所选回答提取 / 刷新' }).click();
  await expect(page.locator('.knowledge-card')).toHaveCount(1);
  await page.getByRole('textbox', { name: '知识关键词' }).fill('分析根问题');
  await page.getByRole('button', { name: '检索', exact: true }).click();
  await expect(page.locator('.knowledge-card')).toHaveCount(1);
  await expect(page.locator('.match-keywords')).toContainText('分析根问题');
  await page.getByRole('textbox', { name: '知识关键词' }).fill('不相关主题');
  await page.getByRole('button', { name: '检索', exact: true }).click();
  await expect(page.locator('.empty-panel')).toContainText('没有匹配');
  await page.getByRole('button', { name: '全部', exact: true }).click();
  await expect(page.locator('.knowledge-card')).toHaveCount(1);

  await send(page, '第三轮');
  await page.locator('.tool-tabs').getByRole('button', { name: '图谱', exact: true }).click();
  await compare(page, reports.examples[0]);
  await page.getByRole('textbox', { name: '输入消息' }).fill('报告前保留草稿');
  const report = await openBigBang(page, reports);
  expect(report.regionId).toBe(rid);
  await expect(page.getByTestId('bigbang-report')).toBeVisible();
  await page.reload();
  const archive = page.locator('.tool-tabs').getByRole('button', { name: 'Big Bang', exact: true });
  const loaded = page.waitForResponse(res => res.url().includes('/analysis/bigbang?reportId='));
  await archive.click();
  const response = await loaded;
  expect(response.request().method()).toBe('GET');
  expect(new URL(response.url()).searchParams.get('reportId')).toBe(report.id);
  expect((await response.json()).id).toBe(report.id);
  await expect(page.getByTestId('bigbang-report')).toBeVisible();
  await page.getByRole('button', { name: '关闭 Big Bang' }).click();
  await expect(page.locator('.breadcrumbs button.current')).toHaveText('分析区域');
  await expect(page.getByRole('textbox', { name: '输入消息' })).toHaveValue('报告前保留草稿');
  await archive.click();
  await expect(page.getByTestId('bigbang-report')).toBeVisible();
  await page.locator('.report-content .citation').first().click();
  await expect(page.locator('.message.highlighted')).toBeVisible();
  await expect(page.locator('.message.highlighted')).toHaveAttribute('data-status', 'completed');
  await send(page, '报告后聊天仍可用');
  expect(posts).toHaveLength(1);
  await page.screenshot({ path: artifact('T7-analysis.png'), fullPage: true });
});
