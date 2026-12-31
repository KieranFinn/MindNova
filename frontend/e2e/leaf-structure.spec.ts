import { expect, test, type Page } from '@playwright/test';
import { addRoot, branchLast, createRegion, currentTitle, nodeMenu, regionId, rootAction, selectTreeNode, send } from './helpers';

const message = '请先处理子节点，再操作当前节点。';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const row = (page: Page, name: string) => page.locator('.node-tree').getByRole('button', { name, exact: true });

async function removeLeaf(page: Page, title: string) {
  const menu = await nodeMenu(page, title);
  await menu.getByRole('button', { name: '删除节点 ' + title }).click();
  const modal = page.getByRole('alertdialog');
  await expect(modal).toContainText('共 1 个节点');
  await modal.getByRole('button', { name: '确认删除' }).click();
  await expect(row(page, title)).toHaveCount(0);
}

test('折叠或暂存的子节点依然保护上层，允许叶子挂入，新增下级后禁止撤销改挂', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await createRegion(page, '观察范围');
  await send(page, '从区域观察开始');
  await branchLast(page, '叶片');
  await addRoot(page, '样本');
  await send(page, '记录独立样本');
  const url = '/api/v1/regions/' + await regionId(page, '观察范围') + '/nodes';
  const read = async (title: string) => (await (await page.request.get(url)).json()).find((n: {title: string}) => n.title === title);
  const root = await read('观察范围');
  await button(page, '折叠 观察范围').click();
  const menu = await nodeMenu(page, '观察范围');
  await expect(menu).toContainText(message);
  for (const name of ['暂存到自由区', '删除节点 观察范围']) await expect(menu.getByRole('button', { name })).toBeDisabled();
  for (const name of ['从最近回答分支', '重命名节点 观察范围']) await expect(menu.getByRole('button', { name })).toBeEnabled();
  await page.keyboard.press('Escape');
  await button(page, '展开 观察范围').click();
  await (await nodeMenu(page, '叶片')).getByRole('button', { name: '暂存到自由区' }).click();
  await expect(page.locator('.tree-shelf')).toContainText('叶片');
  await rootAction(page, '向上归纳');
  await expect(page.getByRole('dialog')).toContainText(message);
  await expect(button(page, '开始归纳')).toBeDisabled();
  await expect(button(page, '按已确认的联系整理层级')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await button(page, '⋎ 融合').click();
  await expect(page.getByRole('radio', { name: /观察范围/ })).toBeDisabled();
  await page.keyboard.press('Escape');
  await selectTreeNode(page, '观察范围');
  await button(page, '⋎ 融合').click();
  await expect(page.getByRole('dialog')).toContainText(message);
  await page.keyboard.press('Escape');
  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() === 'PUT' && request.url().endsWith('/space')) writes.push(request.url());
  });
  await row(page, '观察范围').dragTo(page.locator('.tree-shelf .shelf-heading'));
  const refusal = page.getByRole('alert').filter({ hasText: message });
  await expect(refusal).toBeVisible();
  await refusal.getByRole('button', { name: '关闭提示' }).click();
  await expect(refusal).toHaveCount(0);
  expect(writes).toHaveLength(0);
  await expect(page.locator('.tree-shelf')).not.toContainText('观察范围');

  await row(page, '样本').dragTo(row(page, '观察范围'));
  await expect(menu.getByRole('button', { name: /成为.*上层|融合|延伸/ })).toHaveCount(0);
  await menu.getByRole('button', { name: '归到「观察范围」下面' }).click();
  await expect.poll(() => read('样本')).toMatchObject({ parentId: root.id });
  await selectTreeNode(page, '样本');
  await branchLast(page, '样本细节');
  await nodeMenu(page, '样本');
  await expect(menu.getByRole('button', { name: '独立成一条思路' })).toBeDisabled();
  await expect(menu.getByRole('button', { name: /撤销上一步移动/ })).toBeDisabled();
  await page.keyboard.press('Escape');
  await row(page, '样本').press('Control+z');
  await expect(refusal).toBeVisible();
  expect(writes).toHaveLength(1);
  await expect.poll(() => read('样本')).toMatchObject({ parentId: root.id });
  await removeLeaf(page, '样本细节');
  await (await nodeMenu(page, '样本')).getByRole('button', { name: /撤销上一步移动/ }).click();
  await expect.poll(() => read('样本')).toMatchObject({ parentId: null });
  expect(writes).toHaveLength(2);
  await expect.poll(() => read('观察范围')).toMatchObject({ placement: 'main' });
});

test('自由区父项不随子节点连带移回，末级处理完再恢复主图', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '自由区来源');
  await send(page, '观察暂存后能否继续分支');
  await (await nodeMenu(page, '自由区来源')).getByRole('button', { name: '暂存到自由区' }).click();
  await expect(page.locator('.tree-shelf')).toContainText('自由区来源');
  await branchLast(page, '暂存后分支');
  for (const title of ['自由区来源', '暂存后分支']) {
    const menu = await nodeMenu(page, title);
    await expect(menu.getByRole('button', { name: '移回图谱' })).toBeDisabled();
    await page.keyboard.press('Escape');
  }
  await removeLeaf(page, '暂存后分支');
  await (await nodeMenu(page, '自由区来源')).getByRole('button', { name: '移回图谱' }).click();
  await expect(page.locator('.star-map .graph-node')).toHaveCount(1);
  await expect(currentTitle(page)).toHaveText('自由区来源');
});

test('只剩待探索的虚节点时仍不能改动上层，逐一处理后恢复', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '梯度下降');
  await rootAction(page, '向上归纳');
  await button(page, '开始归纳').click();
  await button(page, '采用归纳').click();
  await expect(currentTitle(page)).toHaveText('优化方法');
  await removeLeaf(page, '梯度下降');
  const virtual = page.locator('.tree-row.virtual .tree-select');
  await expect(virtual).toHaveCount(2);
  const menu = await nodeMenu(page, '优化方法');
  await expect(menu.getByRole('button', { name: '暂存到自由区' })).toBeDisabled();
  await page.keyboard.press('Escape');
  for (const title of await virtual.allTextContents()) await removeLeaf(page, title);
  await nodeMenu(page, '优化方法');
  await expect(menu.getByRole('button', { name: '暂存到自由区' })).toBeEnabled();
});

test('融合结果有下级时，来源与摘要都不可消解，移除下级后可正常释放', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '风向');
  await send(page, '记录风向');
  await addRoot(page, '气压');
  await send(page, '记录气压');
  await button(page, '⋎ 融合').click();
  await page.getByRole('radio', { name: /风向/ }).check({ force: true });
  await button(page, '融合').click();
  for (const name of [/记录风向/, /记录气压/]) await page.getByRole('checkbox', { name }).check();
  await button(page, '生成融合节点').click();
  const summary = page.getByRole('region', { name: '融合摘要' });
  await expect(summary).toBeVisible();
  const result = (await currentTitle(page).innerText()).trim();
  await send(page, '它们如何相互影响？');
  await branchLast(page, '结果分支');
  const release = button(page, '消解融合');
  for (const title of [result, '风向', '气压']) {
    await selectTreeNode(page, title);
    await expect(release).toBeDisabled();
    await expect(release).toHaveAttribute('title', /请先处理子节点/);
  }
  await removeLeaf(page, '结果分支');
  const dissolved = page.waitForResponse(r=>r.request().method()==='POST' && r.url().endsWith('/dissolve'));
  await release.click();
  expect((await dissolved).ok()).toBe(true);
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeVisible();
  await page.reload();
  await selectTreeNode(page, result);
  await expect(summary).toBeVisible();
  await expect(release).toHaveCount(0);
});

test('父节点只调星图坐标仍能保存、撤销，子节点和归属不变', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await createRegion(page, '手调思路');
  await send(page, '先建立一条路径');
  await branchLast(page, '手调分支');
  const id = await regionId(page, '手调思路');
  const read = async () => (await page.request.get('/api/v1/regions/' + id + '/nodes')).json();
  // 切到新分支的乐观界面可能早于落库，先核对父子关系再记录撤销基线。
  await expect.poll(read).toHaveLength(2);
  const before = await read();
  const root = before.find((n: { title:string }) => n.title === '手调思路');
  expect(before).toContainEqual(expect.objectContaining({title:'手调分支', parentId:root.id}));
  const point = page.locator('.star-map').getByRole('option', { name: /手调思路/ });
  const change = () => page.waitForResponse(r => r.url().endsWith('/space') && r.request().method() === 'PUT');
  const moved = change();
  const box = (await point.boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 38, y + 65, { steps: 10 });
  await page.mouse.up();
  const response = await moved;
  expect(response.ok()).toBe(true);
  const data = response.request().postDataJSON();
  expect(data.after).toMatchObject({ placement: data.before.placement, parent: data.before.parent });
  expect(data.after.point).not.toEqual(data.before.point);
  const undo = change();
  await page.locator('.move-receipt').getByRole('button', { name: '撤销', exact: true }).click();
  expect((await undo).ok()).toBe(true);
  expect(await read()).toEqual(before);
});

test('旧自由区里的归属叶子可独立再撤销，始终不移动原上层', async ({ page }) => {
  const directory = process.env.MINDNOVA_RECORD_DIR;
  test.skip(!directory || !process.env.E2E_ENGINE_PORT, '需要隔离浏览器测试库');
  const made = await page.request.post('/api/v1/regions', { data: { name: '暂存的上层' } });
  await expect(made).toBeOK();
  const region = await made.json();
  const path = '/api/v1/regions/' + region.id;
  const child = await page.request.post(path + '/roots', { data: { title: '可独立的下层' } });
  await expect(child).toBeOK();
  const id = (await child.json()).id;
  const root = region.rootNodeId;
  const before = { point: null, parent: null, placement: 'main' };
  await expect(await page.request.put('/api/v1/nodes/' + id + '/space', {
    data: { regionId: region.id, expectedEntry: root, before, after: { ...before, parent: root } },
  })).toBeOK();
  // 仅在隔离测试库复原旧版整枝暂存的标记，独立与撤销都走真实接口。
  const { DatabaseSync } = await import('node:sqlite');
  const { lstatSync } = await import('node:fs');
  const { join } = await import('node:path');
  const filename = join(directory!, 'e2e.db');
  expect(lstatSync(filename).isFile()).toBe(true);
  const db = new DatabaseSync(filename, { timeout: 5000 });
  try {
    const inserted = db.prepare(`INSERT INTO node_placements (node_id, region_id)
      SELECT parent_id, region_id FROM nodes WHERE id = ? AND parent_id = ? AND region_id = ?`).run(id, root, region.id);
    expect(inserted.changes).toBe(1);
  } finally {
    db.close();
  }
  await page.route('**/api/v1/regions', route => route.fulfill({ json: { regions: [region] } }));
  await page.goto('/');
  const shelf = page.locator('.tree-shelf');
  await expect(shelf).toContainText('可独立的下层');
  const menu = await nodeMenu(page, '可独立的下层');
  await expect(menu).toContainText('跟随上层暂存，可先独立成一条思路');
  await menu.getByRole('button', { name: '独立成一条思路' }).click();
  await expect(shelf).not.toContainText('可独立的下层');
  await expect(shelf).toContainText('暂存的上层');
  await expect(page.getByRole('list', { name: '思维脉络' })).toContainText('可独立的下层');
  const undo = page.locator('.move-receipt').getByRole('button', { name: '撤销' });
  await expect(undo).toBeEnabled();
  const restored = page.waitForResponse(r => r.url().endsWith('/space') && r.request().method() === 'PUT');
  await undo.click();
  expect((await restored).ok()).toBe(true);
  await page.reload();
  await expect(shelf).toContainText('可独立的下层');
  await expect(shelf).toContainText('暂存的上层');
});
