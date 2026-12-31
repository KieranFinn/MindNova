// 固定案例只通过真实控件触发操作。响应编号由被点击的那次请求返回。
import { readFile } from 'node:fs/promises';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const dialog = (ui, name) => ui.page.getByRole('dialog', { name });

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

export const knowledge = {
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
