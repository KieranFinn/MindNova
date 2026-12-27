import { expect, test, type Page } from '@playwright/test';
import { addRoot, artifact, createRegion, regionId, send } from './helpers';

const graph = (page: Page) => page.locator('.graph-section');
const dialog = (page: Page) => page.getByRole('dialog');
const panel = (page: Page) => page.getByRole('region', { name: '寻找联系' });
const trigger = (page: Page, name: string) => graph(page).getByRole('button', { name, exact: true }).click();
const click = (page: Page, name: string) => dialog(page).getByRole('button', { name, exact: true }).click();
const line = '梯度下降如何使用损失曲线选择步长，避免反复越过最低点？';

async function prepare(page: Page, name: string) {
  await page.goto('/');
  await createRegion(page, name);
  await send(page, line);
  await addRoot(page, '自适应步长实验');
  await send(page, line);
  return '/api/v1/regions/' + await regionId(page, name);
}

async function groups(page: Page) {
  await trigger(page, '知识层级');
  await trigger(page, '管理分组');
  await click(page, '根据问答自动分组');
  await click(page, '预览分组');
  await expect(dialog(page)).toContainText('1 个候选组');
}

test('H04 H05 · 先看归组依据，拒绝空泛组名，保存后能跳到原话', async ({ page }) => {
  const url = await prepare(page, '优化算法实验');
  const before = await (await page.request.get(url + '/nodes')).json();
  const named: string[] = [];
  page.on('request', r => { if (r.url().includes('/groups/name')) named.push(r.url()); });
  await groups(page);
  await dialog(page).getByText(/原文与依据/).click();
  await expect(dialog(page).getByText(line)).toHaveCount(2);
  await page.screenshot({ path: artifact('分组预览.png') });
  const name = dialog(page).getByRole('textbox', { name: '第1组名称' });
  await name.fill('知识');
  await click(page, '采用分组');
  await expect(dialog(page).getByRole('alert')).toContainText('具体主题');
  await name.fill('优化步长与损失曲线');
  await click(page, '采用分组');
  await expect(dialog(page)).toHaveCount(0);
  await expect(graph(page).locator('.topic-group')).toContainText('优化步长与损失曲线');
  const saved = await (await page.request.get(url + '/views/hierarchy')).json();
  expect(Object.keys(saved.groups[0].refs)).toHaveLength(2);
  expect(await (await page.request.get(url + '/nodes')).json()).toEqual(before);
  await page.reload();
  await trigger(page, '知识层级');
  await graph(page).locator('.topic-group').click();
  await dialog(page).getByText(/查看分组依据/).click();
  await dialog(page).getByRole('button', { name: '优化算法实验 ↗' }).click();
  await expect(page.locator('.message.highlighted')).toContainText(line);
  expect(named).toEqual([]);
});

test('R08 · 向量未设置时保留词项结果，确认判断前不发请求', async ({ page }) => {
  const url = await prepare(page, '查找同义词');
  const calls: string[] = [];
  page.on('request', r => { if (r.url().includes('/relations/analyze')) calls.push(r.url()); });
  await trigger(page, '寻找联系');
  const order = panel(page).getByLabel('寻找方式');
  await expect(order).toHaveValue('local');
  for (const value of ['topic', 'analogy', 'general']) {
    await order.selectOption(value);
    await expect(order).toHaveValue(value);
    await expect(panel(page)).toContainText('没有选择本机向量模型');
    await expect(panel(page).locator('.relation-card')).toHaveCount(1);
  }
  await panel(page).getByRole('button', { name: '判断类型' }).click();
  await expect(dialog(page)).toContainText('当前没有可用于关系判断的结构化模型');
  await expect(dialog(page)).toHaveCSS('opacity', '1');
  await page.screenshot({ path: artifact('无向量与判断边界.png') });
  await click(page, '手动标注');
  await expect(panel(page).getByLabel('联系类型')).toBeVisible();
  await panel(page).getByRole('button', { name: '关闭寻找联系' }).click();
  expect(calls).toEqual([]);
  expect(await (await page.request.get(url + '/relations')).json()).toEqual([]);
  await trigger(page, '寻找联系');
  await expect(order).toHaveValue('local');
});

test('H05 · 退回修改阈值、无向量明确提示、取消不写入', async ({ page }) => {
  const url = await prepare(page, '调整主题粒度');
  const before = await (await page.request.get(url + '/timeline')).json();
  await groups(page);
  await click(page, '调整范围');
  await dialog(page).getByLabel('比较方式').selectOption('semantic');
  await click(page, '预览分组');
  await expect(dialog(page).getByRole('alert')).toContainText('还没有选择本机向量模型');
  await dialog(page).getByLabel('比较方式').selectOption('terms');
  await dialog(page).getByRole('slider').fill('10');
  await click(page, '预览分组');
  await expect(dialog(page)).toContainText('没有满足条件的分组');
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  expect(await (await page.request.get(url + '/timeline')).json()).toEqual(before);
});

test('模型类型建议 · 先确认两端，再审阅名称和方向，取消不保留', async ({ page }) => {
  const url = await prepare(page, '判断关系方向');
  let count = 0;
  await page.route('**/settings/model-profiles', route => route.fulfill({ json: {
    defaultId: 'test', tasks: {}, version: 8, profiles: [{ id: 'test', name: '演练模型', model: '示例',
      provider: 'openai', baseUrl: 'https://model.invalid', capabilities: ['structured'], ready: true }],
  } }));
  let original: { id: string; fromId: string; toId: string; evidence: unknown };
  await page.route('**/relations/analyze', async route => {
    const request = route.request().postDataJSON();
    expect(request.expectedVersion).toBe(8);
    expect(request.maxCalls).toBe(1);
    expect(request.proposalIds).toEqual([original.id]);
    count++;
    await route.fulfill({ json: { draftId: 'confirmed', calls: 1, judged: 1, items: [{ proposalId: original.id,
      reason: '', relations: [{ ...original, proposalId: 'p1-1', kind: 'similar', reason: '两段都询问梯度下降。',
        fromCondition: '', toCondition: '', mechanism: '', strength: .9 }] }] } });
  });
  const preview = page.waitForResponse(r => r.url().endsWith('/relations/preview'));
  await trigger(page, '寻找联系');
  original = (await (await preview).json()).items[0];
  await panel(page).getByRole('button', { name: '判断类型' }).click();
  await expect(dialog(page)).toContainText('可能收费');
  expect(count).toBe(0);
  await click(page, '确认判断一次');
  await click(page, '核对并编辑相似关系');
  await expect(panel(page).getByRole('textbox', { name: '判断理由' })).toHaveValue('两段都询问梯度下降。');
  expect(count).toBe(1);
  expect(await (await page.request.get(url + '/relations')).json()).toEqual([]);
});

test('H05 · 从分组预览中移出和恢复成员，保存后原对话和未分组节点仍在', async ({ page }) => {
  const url = await prepare(page, '步长的选择');
  const title = '对照实验';
  await addRoot(page, title);
  await send(page, line);
  const before = await (await page.request.get(url + '/nodes')).json() as { id: string; title: string }[];
  const expected = before.filter(item => item.title !== title).map(item => item.id).sort();
  expect(expected).toHaveLength(2);
  let calls = 0;
  page.on('request', r => { if (r.url().endsWith('/groups/name')) calls++; });
  await trigger(page, '知识层级');
  await trigger(page, '管理分组');
  await click(page, '根据问答自动分组');
  await click(page, '预览分组');
  await expect(dialog(page)).toContainText('2 个候选组');
  const item = dialog(page).locator('article').last();
  await item.getByText(/调整成员/).click();
  const selected = item.getByRole('checkbox', { name: title, exact: true });
  await selected.uncheck();
  await item.locator('.group-proof:not(.group-edit) summary').click();
  await expect(item.getByText(line)).toHaveCount(2);
  const name = item.getByRole('textbox');
  await name.fill('损失曲线与步长');
  const save = dialog(page).getByRole('button', { name: '采用分组' });
  await expect(save).toBeEnabled();
  await item.getByRole('checkbox', { name: '步长的选择', exact: true }).uncheck();
  await expect(dialog(page).getByRole('alert')).toContainText('至少保留两个');
  await expect(save).toBeDisabled();
  await click(page, '恢复本组成员');
  await expect(selected).toBeChecked();
  await expect(item.getByText(line)).toHaveCount(3);
  await selected.uncheck();
  await item.locator('summary').first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: artifact('H05-移出后只保留两份证据.png'), animations: 'disabled' });
  await save.click();
  await expect(dialog(page)).toHaveCount(0);
  const saved = await (await page.request.get(url + '/views/hierarchy')).json();
  expect(saved.groups).toHaveLength(1);
  expect(saved.groups[0].members.sort()).toEqual(expected);
  expect(Object.keys(saved.groups[0].refs).sort()).toEqual(expected);
  expect(await (await page.request.get(url + '/nodes')).json()).toEqual(before);
  expect(calls).toBe(0);
  await expect(graph(page).locator('.topic-group')).toContainText('损失曲线与步长');
  await expect(graph(page).locator('.react-flow__node').filter({hasText: title})).toHaveCount(1);
  await page.screenshot({ path: artifact('H05-保留原对话与未分组主题.png'), animations: 'disabled' });
});
