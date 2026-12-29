import { expect, test } from '@playwright/test';
import { artifact, branchLast, createRegion, nodeActions, selectTreeNode, send } from './helpers';

// 这一条要求数据库是空的，所以排在所有测试前面单独跑
test('T1/T2/T5 桌面首次对话、两层分支、刷新、草稿、来源与删除', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: '想弄明白什么？' })).toBeVisible();
  await createRegion(page, '研究 Alpha');
  await send(page, 'A1 问题：光合作用');
  await expect(page.locator('.message[data-status="completed"]')).toHaveCount(2);
  await page.reload();
  await expect(page.locator('.message[data-status="completed"]')).toHaveCount(2);
  await expect(page.locator('.message.user')).toContainText('A1 问题');

  await branchLast(page, '分支 B');
  await expect(page.locator('.message[data-status="completed"]')).toHaveCount(0);
  await send(page, 'B1 问题：能量转换');
  await branchLast(page, '分支 C');
  await send(page, 'C 中文分片测试 🌱');
  await expect(page.locator('.message.assistant').last()).not.toContainText('�');
  await page.getByRole('textbox', { name: '输入消息' }).fill('C 节点独立草稿');
  await page.reload();
  await expect(page.locator('.breadcrumbs button.current')).toHaveText('分支 C');
  await expect(page.getByRole('textbox', { name: '输入消息' })).toHaveValue('C 节点独立草稿');

  await selectTreeNode(page, '研究 Alpha');
  await expect(page.getByRole('textbox', { name: '输入消息' })).toHaveValue('');
  await selectTreeNode(page, '分支 C');
  await expect(page.getByRole('textbox', { name: '输入消息' })).toHaveValue('C 节点独立草稿');
  await page.getByRole('button', { name: '回到来源回答 ↑' }).click();
  await expect(page.locator('.breadcrumbs button.current')).toHaveText('分支 B');
  await expect(page.locator('.message.highlighted')).toContainText('B1 问题');

  await selectTreeNode(page, '分支 C');
  await nodeActions(page, '分支 C');
  await page.getByRole('button', { name: '删除节点 分支 C' }).click();
  await expect(page.getByRole('alertdialog')).toContainText('共 1 个节点');
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.locator('.node-tree')).toContainText('分支 C');
  await nodeActions(page, '分支 C');
  await page.getByRole('button', { name: '删除节点 分支 C' }).click();
  await page.getByRole('button', { name: '确认删除' }).click();
  await expect(page.locator('.breadcrumbs button.current')).toHaveText('分支 B');
  await expect(page.locator('.node-tree')).not.toContainText('分支 C');
  await expect(page.locator('.node-tree')).toContainText('研究 Alpha');
  await page.screenshot({ path: artifact('T5-desktop.png'), fullPage: true });
});
