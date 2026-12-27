// 材料来自同一份合成教学题。另查每一步的调用次数、取消语义和持久状态。
import { strict as assert } from 'node:assert';

export async function discovery({ page, expect, graph, wait, shot, start, ask, button }) {
  const name = '梯度下降的步长';
  const region = await start(name);
  const endpoint = '/api/v1/regions/' + region.id;
  const first = '梯度下降为什么出现损失曲线震荡？';
  await ask(first + '用三步分析学习率过大时参数跨过最优点的原因，每步用数字编号，150字内。');
  await button('添加同级起点', graph).click();
  await page.getByRole('textbox', { name: '同级主题' }).fill('小批量梯度噪声');
  await button('创建起点').click();
  await expect(page.locator('.breadcrumbs button.current')).toHaveText('小批量梯度噪声');
  await ask(first + '在小批量样本产生梯度噪声的情况下，严格按 1. 观察 2. 验证 3. 调整 的编号格式给诊断流程，150字内。');
  await shot('01 共同现象与两种机制');
  const requests = [];
  page.on('request', request => {
    if (request.method() === 'POST') requests.push(new URL(request.url()).pathname);
  });
  const calls = async (suffix, click) => {
    const response = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith(suffix), wait);
    await click();
    const res = await response;
    if (!res.ok()) {
      console.error('未通过', suffix, res.status());
      return null;
    }
    return await res.json();
  };
  const dialog = page.getByRole('dialog');
  const modal = name => button(name, dialog).click();
  const panel = page.getByRole('region', { name: '寻找联系' });
  const step = name => button(name, graph).click();
  const incomplete = [];
  await step('寻找联系');
  await button('判断类型', panel).click();
  await expect(dialog).toContainText('可能收费');
  assert.ok(!requests.some(url => url.endsWith('/relations/analyze')));
  await shot('02 核对即将发出的原话');
  const judgment = await calls('/relations/analyze', () => modal('确认判断一次'));
  if (judgment) {
    assert.equal(judgment.calls, 1);
    await expect(dialog).toHaveAccessibleName('关系建议');
    assert.deepEqual(await (await page.request.get(endpoint + '/relations')).json(), []);
    await shot('03 真实判断仍需采纳');
  } else incomplete.push('关系判断');
  await modal('返回线索');
  await button('关闭寻找联系', panel).click();
  await step('知识层级');
  await step('管理分组');
  await modal('根据问答自动分组');
  await modal('预览分组');
  await expect(dialog).toContainText('1 个候选组');
  await modal('请模型建议名称');
  await expect(dialog).toContainText('可能收费');
  await shot('04 选中后才向模型请求命名');
  const result = await calls('/groups/name', () => modal('确认调用一次'));
  const groupName = dialog.getByRole('textbox', { name: '第1组名称' });
  if (result?.items?.[0]?.name) {
    await expect(groupName).toHaveValue(result.items[0].name);
    assert.equal(Object.keys(result.items[0].reasons).length, 2);
    await dialog.getByText(/原文与依据/).click();
  } else {
    console.log('模型未给出有充分依据的名称，改为人工填写');
    await groupName.fill('损失震荡的诊断');
    if (!result) incomplete.push('分组命名');
  }
  await shot('05 逐个成员核对原文');
  await modal('采用分组');
  await expect(graph.locator('.topic-group')).toHaveCount(1);
  await step('探索路径');
  await expect(graph.locator('.react-flow__node')).toHaveCount(2);
  await button('图示').click();
  await dialog.locator('.diagram-option').first().click();
  await dialog.getByLabel('图种').selectOption('flow');
  await dialog.getByLabel('绘制方式').selectOption('model');
  await expect(dialog).toContainText('可能产生费用');
  const figure = await calls('/diagrams', () => modal('确认生成'));
  if (!figure) {
    incomplete.push('模型图示');
    await shot('06 模型图示未通过校验');
    await dialog.getByLabel('绘制方式').selectOption('local');
    await modal('确认生成');
  }
  await expect(dialog.getByRole('region', { name: '图示内容' })).toBeVisible();
  await shot('07 保存流程图并核对出处');
  const download = page.waitForEvent('download');
  await modal('导出 HTML');
  await (await download).saveAs(process.env.LIVE_RECORD + '/图示导出.html');
  await modal('关闭图示');
  await step('寻找联系');
  await button('融合这两个', panel).click();
  const distilled = await calls('/merges/preview', () => modal('请模型提炼要点'));
  if (!distilled) {
    incomplete.push('提炼要点');
    await modal('重新读取');
  }
  const sides = dialog.locator('fieldset.merge-side');
  await expect(sides).toHaveCount(2);
  for (const side of await sides.all()) await side.getByRole('checkbox').first().check();
  await dialog.getByLabel('想用它们弄清什么').fill('如何区分步长过大与小批量噪声造成的震荡？');
  await shot('08 只选两条材料进行融合');
  const merge = await calls('/merges/apply', () => modal('生成融合节点'));
  if (!merge) incomplete.push('融合摘要');
  else {
    await expect(page.getByRole('region', { name: '融合摘要' })).toBeVisible();
    const nodes = await (await page.request.get(endpoint + '/nodes')).json();
    assert.equal(nodes.length, 3);
    assert.equal(nodes.filter(n => n.mergeId).length, 1);
    assert.ok(nodes.some(n => n.title === name));
    await shot('09 保留两个来源并查看融合摘要');
  }
  for (const suffix of ['/relations/analyze', '/groups/name', '/merges/apply']) {
    assert.equal(requests.filter(path => path.endsWith(suffix)).length, 1);
  }
  assert.deepEqual(incomplete, [], '以下项目未通过');
}
