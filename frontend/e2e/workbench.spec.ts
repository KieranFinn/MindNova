import { expect, test } from '@playwright/test';
import {
  artifact, branchLast, createRegion, nodeId, openRegions, regionId, selectRegion, selectTreeNode, send,
} from './helpers';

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
  const saved = page.waitForResponse((item) => item.url().endsWith(`/regions/${rid}/layout`) && item.request().method() === 'PUT');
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

test('T7 追问仅执行一次、知识去重、报告刷新与引用回跳', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '分析区域');
  await send(page, '分析根问题');
  await page.getByRole('button', { name: '追问建议' }).click();
  const suggestion = page.locator('.suggestion-list > button').first();
  await expect(suggestion).toBeVisible();
  await suggestion.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect(page.locator('.source-banner')).toBeVisible();
  await expect(page.locator('.message.assistant[data-status="completed"]')).toHaveCount(1);
  const rid = await regionId(page, '分析区域');
  const nodes = await (await page.request.get(`/api/v1/regions/${rid}/nodes`)).json();
  expect(nodes).toHaveLength(2);
  const child = nodes.find((node: { parentId: string | null }) => node.parentId);
  const childMessages = await (await page.request.get(`/api/v1/nodes/${child.id}/messages`)).json();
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
  await page.getByRole('textbox', { name: '输入消息' }).fill('报告前保留草稿');
  await openRegions(page);
  await page.getByRole('button', { name: '✦ 生成 BigBang 区域报告' }).click();
  await page.getByRole('button', { name: '生成区域报告', exact: true }).click();
  await expect(page.getByTestId('bigbang-report')).toBeVisible();
  await page.reload();
  await openRegions(page);
  await page.getByRole('button', { name: '✦ 生成 BigBang 区域报告' }).click();
  await expect(page.getByTestId('bigbang-report')).toBeVisible();
  await page.getByRole('button', { name: '关闭报告' }).click();
  await expect(page.locator('.breadcrumbs button.current')).toHaveText('分析区域');
  await expect(page.getByRole('textbox', { name: '输入消息' })).toHaveValue('报告前保留草稿');
  await openRegions(page);
  await page.getByRole('button', { name: '✦ 生成 BigBang 区域报告' }).click();
  await expect(page.getByTestId('bigbang-report')).toBeVisible();
  await page.locator('.report-content .citation').first().click();
  await expect(page.locator('.message.highlighted')).toBeVisible();
  await expect(page.locator('.message.highlighted')).toHaveAttribute('data-status', 'completed');
  await send(page, '报告后聊天仍可用');
  await page.screenshot({ path: artifact('T7-analysis.png'), fullPage: true });
});
