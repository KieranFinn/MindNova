// 固定案例只通过真实控件触发操作。响应编号由被点击的那次请求返回。
import { readFile } from 'node:fs/promises';
import { graph } from './ui_graph.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const pane = (ui) => ui.page.getByRole('region', { name: '寻找联系' });
const graphButton = (ui, name) => button(ui.page.locator('.graph-section'), name).click();
const dialog = (ui, name) => ui.page.getByRole('dialog', { name });
const close = async (ui) => graph['relations.close'](ui);
const branch = async (ui) => graphButton(ui, '思维星图');

// 静态图示从选区进入，再切到整段对话收集候选。
async function openDiagram(ui) {
  const line = ui.page.locator('.message.assistant[data-status="completed"] .markdown p').last();
  await line.scrollIntoViewIfNeeded();
  const rect = await ui.still(line);
  await ui.page.mouse.move(rect.x + 1, rect.y + 12);
  await ui.page.mouse.down();
  await ui.page.mouse.move(rect.x + 72, rect.y + 12, { steps: 6 });
  await ui.page.mouse.up();
  const tools = ui.page.getByRole('toolbar', { name: '选中文字的操作' });
  await ui.saved('POST', /\/diagrams\/preview$/, () => button(tools, '画图').click());
  return dialog(ui, '图示');
}

async function show(ui, tab) {
  await graph['relations.preview'](ui);
  if (tab) await button(pane(ui), tab).click();
  return pane(ui);
}

async function compare(ui, data) {
  const panel = await show(ui, '指定两个节点');
  await panel.getByLabel('第一个节点').selectOption(data.fromId);
  await panel.getByLabel('第二个节点').selectOption(data.toId);
  await button(panel, '比较原话').click();
  await button(panel, '更换原话').click();
  await panel.getByLabel('第一段原话').selectOption(data.fromMessageId);
  await panel.getByLabel('第二段原话').selectOption(data.toMessageId);
  await button(panel, '比较这两段').click();
  await panel.getByLabel('第一段原话').waitFor({ state: 'hidden' });
  return panel;
}

async function known(ui, reason) {
  const panel = await show(ui, '已确认');
  await button(panel, '看整个区域').click();
  const card = panel.locator('.relation-card').filter({ hasText: reason });
  await card.waitFor();
  return card;
}

const treePath = /\/views\/hierarchy\/preview$/;

export const knowledge = {
  async 'relations.keep'(ui, data) {
    if (data.relationId) {
      const card = await known(ui, data.previous);
      await button(card, '修改联系').click();
    } else await compare(ui, data);
    const panel = pane(ui);
    await panel.getByLabel('联系类型').selectOption(data.kind);
    if (data.mechanism) await panel.getByLabel(/机制/).fill(data.mechanism);
    if (data.fromCondition) await panel.getByLabel(/条件/).first().fill(data.fromCondition);
    if (data.toCondition) await panel.getByLabel(/条件/).last().fill(data.toCondition);
    await panel.getByLabel('判断理由').fill(data.reason);
    const { body } = data.relationId
      ? await ui.saved('PATCH', /\/relations\/[^/]+$/, () => button(panel, '保存修改').click())
      : await ui.saved('POST', /\/relations$/, () => button(panel, '保留联系').click());
    await panel.locator('.relation-card').filter({ hasText: data.reason }).waitFor();
    await close(ui);
    return { relationId: body.id, saved: body };
  },
  async 'relations.remove'(ui, { reason }) {
    const card = await known(ui, reason);
    await button(card, '撤下').click();
    await ui.saved('DELETE', /\/relations\/[^/]+$/, () => button(card, '确认撤下').click());
    await pane(ui).getByText(/已撤下这条联系/).waitFor();
    await close(ui);
  },
  async 'relations.dismiss'(ui) {
    const panel = await show(ui);
    const { body } = await ui.saved('POST', /\/relations\/dismissals$/, () => button(panel, '忽略本条').click());
    await panel.getByText(/已忽略这组原话/).waitFor();
    await close(ui);
    return body;
  },
  async 'relations.restore'(ui) {
    const panel = await show(ui, '已忽略');
    await ui.saved('DELETE', /\/relations\/dismissals\/[^/]+$/, () => button(panel, '恢复线索').click());
    await panel.getByText(/已恢复/).waitFor();
    await close(ui);
  },
  async 'relations.discover'(ui, { template, focusId }) {
    const panel = await show(ui);
    const select = panel.getByLabel('寻找方式');
    const { body, sent } = await ui.saved('POST', /\/relations\/preview$/, () => select.selectOption(template));
    if (sent.focusId !== focusId || sent.mode !== 'semantic' || sent.template !== template) {
      throw new Error('排序时使用了其他节点、模板或检索方式');
    }
    await panel.locator('[role="status"]').filter({ hasText: '向量' }).first().waitFor();
    await close(ui);
    return body;
  },
  async 'views.tree'(ui, data) {
    await graphButton(ui, '知识层级');
    const panel = dialog(ui, '向上归纳');
    let { body } = await ui.saved('POST', treePath, () => graphButton(ui, '向上归纳'));
    for (const pin of data.pins ?? []) {
      const select = panel.getByLabel(pin.title + '的上位主题');
      const changed = await ui.saved('POST', treePath, () => select.selectOption(pin.parent ?? 'root'));
      body = changed.body;
    }
    const result = { preview: body };
    if (data.cancel) await button(panel, '取消').click();
    else {
      const made = await ui.saved('POST', /\/views\/hierarchy\/apply$/, () => button(panel, '应用层级').click());
      result.saved = made.body;
    }
    await panel.waitFor({ state: 'hidden' });
    await branch(ui);
    return result;
  },
  async 'views.group'(ui, data) {
    await graphButton(ui, '知识层级');
    await graphButton(ui, '管理分组');
    await button(ui.page, '根据问答自动分组').click();
    const panel = dialog(ui, '根据问答自动分组');
    const { body } = await ui.saved('POST', /\/groups\/preview$/, () => button(panel, '预览分组').click());
    const name = panel.getByLabel('第1组名称');
    await name.waitFor();
    const result = { preview: body };
    if (data.cancel) await ui.page.keyboard.press('Escape');
    else {
      await name.fill(data.name);
      const made = await ui.saved('POST', /\/groups\/apply$/, () => button(panel, '采用分组').click());
      result.groupId = body.items[0].id;
      result.saved = made.body;
      await ui.page.locator('.topic-group').filter({ hasText: data.name }).waitFor();
    }
    await panel.waitFor({ state: 'hidden' });
    await branch(ui);
    return result;
  },
  async 'diagram.create'(ui, data) {
    const panel = await openDiagram(ui);
    const { body } = await ui.saved('POST', /\/diagrams\/preview$/, () => button(panel, '查看全部候选').click());
    await panel.locator('.diagram-option').first().click();
    const result = { sources: body.items[0].messageIds };
    if (data.cancel) await button(panel, '取消').click();
    else {
      await panel.getByLabel('图种').selectOption('flow');
      const { body: saved } = await ui.saved('POST', /\/diagrams$/, () => button(panel, '确认生成').click());
      result.diagramId = saved.id;
      await panel.locator('.diagram-reader svg').waitFor();
      await button(panel, '放大图示').click();
      await button(panel, '还原图示').click();
    }
    await button(panel, '关闭图示').click();
    await panel.waitFor({ state: 'hidden' });
    return result;
  },
  async 'diagram.export'(ui) {
    const panel = await openDiagram(ui);
    await button(panel, '已保存 · 1').click();
    await panel.locator('.diagram-option').click();
    const [file] = await Promise.all([ui.page.waitForEvent('download'), button(panel, '导出 HTML').click()]);
    if (!file.suggestedFilename().endsWith('.html')) throw new Error('导出扩展名有误');
    const html = await readFile(await file.path(), 'utf8');
    await button(panel, '关闭图示').click();
    await panel.waitFor({ state: 'hidden' });
    return { html };
  },
};
