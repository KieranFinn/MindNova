// 材料来自同一份合成教学题。另查每一步的调用次数、取消语义和持久状态。
import { strict as assert } from 'node:assert';

export async function discovery({ page, expect, graph, wait, shot, start, ask, button }) {
  const name = '梯度下降的步长';
  const region = await start(name);
  const endpoint = '/api/v1/regions/' + region.id;
  const first = '梯度下降为什么出现损失曲线震荡？';
  await ask(first + '用三步分析学习率过大时参数跨过最优点的原因，每步用数字编号，150字内。');
  await button('新思路', page.locator('.tree-section')).click();
  await page.getByRole('textbox', { name: '思路名称' }).fill('小批量梯度噪声');
  await button('开始对话').click();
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
  const incomplete = [];
  await expect(graph.locator('.react-flow__node')).toHaveCount(2);
  // 回答可能直接以编号列表开头。先选文字进入图示，再对整段对话查找候选。
  const line = page.locator('.message.assistant[data-status="completed"]').last()
    .locator('.markdown :is(p, li)').first();
  await line.scrollIntoViewIfNeeded();
  const rect = await line.boundingBox();
  assert.ok(rect);
  await page.mouse.move(rect.x + 1, rect.y + 12);
  await page.mouse.down();
  await page.mouse.move(rect.x + Math.min(72, rect.width - 1), rect.y + 12, { steps: 6 });
  await page.mouse.up();
  const toolbar = page.getByRole('toolbar', { name: '选中文字的操作' });
  assert.ok(await calls('/diagrams/preview', () => button('画图', toolbar).click()));
  assert.ok(await calls('/diagrams/preview', () => modal('查看全部候选')));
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
  await button('融合', graph).click();
  await dialog.getByRole('radio', {name}).check();
  assert.ok(await calls('/merges/preview', () => modal('融合')));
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
  assert.equal(requests.filter(path => path.endsWith('/merges/preview')).length, distilled ? 2 : 3);
  assert.equal(requests.filter(path => path.endsWith('/merges/apply')).length, 1);
  assert.deepEqual(incomplete, [], '以下项目未通过');
}
