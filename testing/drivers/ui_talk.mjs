// 区域、对话、分支、知识和报告：在界面上怎么做。找东西靠编号和看得见的名字，不靠第几个。
import { rootDialog, spot } from './ui_graph.mjs';

const row = (page, id) => page.locator(`[data-testid="tree-node-${id}"]`);
const region = (page, id) => page.locator(`[data-testid="region-${id}"]`);
const said = (page, id) => page.locator(`[data-message-id="${id}"]`);
const composer = (page) => page.getByRole('textbox', { name: '输入消息' });
const button = (scope, name) => scope.getByRole('button', { name, exact: true });

async function openLeft({ page }) {
  const box = await page.locator('.left-sidebar').boundingBox();
  if (!box || box.x < 0) await page.getByRole('button', { name: /打开区域栏|创建第一个研究区域|选择研究区域/ }).first().click();
}

/** 发出去的是哪个请求编号，从请求本身读，不从页面猜。 */
async function send(ui, act) {
  const asked = ui.page.waitForRequest((item) => item.method() === 'POST' && item.url().includes('/messages?stream=v2'));
  asked.catch(() => undefined);
  await act();
  const request = await asked;
  return { requestId: request.postDataJSON().request_id, nodeId: request.url().match(/nodes\/([^/]+)\/messages/)[1], request };
}

async function finished(ui, { requestId, nodeId, request }) {
  await ui.page.waitForEvent('requestfinished', { predicate: (item) => item === request, timeout: 90_000 }).catch(async (error) => {
    if (!(await request.response())) throw error;
  });
  await ui.until('回答收尾', async () => !(await ui.look()).streaming);
  return { requestId, nodeId };
}

/** 用鼠标拖选一句话：量出这句话真正在屏幕上的位置，从头拖到尾。 */
async function select(ui, messageId, quote) {
  const text = said(ui.page, messageId).locator('.markdown');
  await text.scrollIntoViewIfNeeded();
  await ui.still(text);
  const spot = await text.evaluate((root, words) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.data.indexOf(words);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + words.length);
      const rects = [...range.getClientRects()];
      const [first, last] = [rects[0], rects[rects.length - 1]];
      return { from: [first.left + 0.5, first.top + first.height / 2], to: [last.right - 0.5, last.top + last.height / 2] };
    }
    return null;
  }, quote);
  if (!spot) throw new Error(`回答里没有「${quote}」`);
  await ui.page.mouse.move(...spot.from);
  await ui.page.mouse.down();
  await ui.page.mouse.move(...spot.to, { steps: 8 });
  await ui.page.mouse.up();
  const toolbar = ui.page.getByRole('toolbar', { name: '选中文字的操作' });
  await toolbar.waitFor();
  const chosen = await ui.page.evaluate(() => window.getSelection()?.toString().trim());
  if (chosen !== quote) throw new Error(`选中的是「${chosen}」，不是「${quote}」`);
  return toolbar;
}

export const talk = {
  async 'region.create'(ui, { name }) {
    await openLeft(ui);
    const input = ui.page.getByRole('textbox', { name: '区域名称' });
    if (!(await input.isVisible())) await button(ui.page, '＋ 新建').click();
    await input.fill(name);
    const { body } = await ui.saved('POST', /^\/regions$/, () => button(ui.page, '创建区域').click());
    return { regionId: body.id, rootNodeId: body.rootNodeId };
  },
  async 'region.select'(ui, _, id) {
    await openLeft(ui);
    await ui.until('区域打开', async () => {
      await region(ui.page, id).locator('.region-select').click();
      return (await region(ui.page, id).getAttribute('class')).includes('active');
    });
  },
  async 'region.rename'(ui, { name }, id) {
    await openLeft(ui);
    await region(ui.page, id).hover();
    await region(ui.page, id).getByRole('button', { name: /^重命名区域/ }).click();
    await ui.page.getByRole('textbox', { name: '重命名区域' }).fill(name);
    await ui.saved('PATCH', /^\/regions\/[^/]+$/, () => button(ui.page, '保存').click());
  },
  async 'region.delete'(ui, { confirm = true }, id) {
    await openLeft(ui);
    await region(ui.page, id).hover();
    await region(ui.page, id).getByRole('button', { name: /^删除区域/ }).click();
    const dialog = ui.page.getByRole('alertdialog');
    if (!confirm) return button(dialog, '取消').click().then(() => dialog.waitFor({ state: 'detached' }));
    await ui.saved('DELETE', /^\/regions\/[^/]+$/, () => button(dialog, '确认删除').click());
    return undefined;
  },
  async 'region.addRoot'(ui, { title }) {
    const dialog = await rootDialog(ui, '新思路');
    await dialog.getByRole('textbox', { name: '思路名称' }).fill(title);
    const { body } = await ui.saved('POST', /\/roots$/, () => button(dialog, '开始对话').click());
    return { nodeId: body.id };
  },
  async 'node.select'(ui, { from = 'tree' }, id) {
    if (from === 'graph') {
      await ui.page.mouse.click(...await spot(ui, id));
    } else {
      await openLeft(ui);
      await row(ui.page, id).locator('.tree-select').click();
    }
    await ui.until('节点打开', async () => (await row(ui.page, id).getAttribute('data-selected')) === 'true');
    await ui.until('对话读出来', async () => !(await ui.page.locator('.message-list .thinking, .center-state .thinking').count()));
  },
  async 'node.rename'(ui, { title }, id) {
    await openLeft(ui);
    await row(ui.page, id).hover(); // 这几个小按钮，指过去才出现
    await row(ui.page, id).getByRole('button', { name: /^重命名节点/ }).click();
    await ui.page.getByRole('textbox', { name: '重命名节点' }).fill(title);
    await ui.saved('PATCH', /^\/nodes\/[^/]+$/, () => button(ui.page, '保存').click());
  },
  async 'node.delete'(ui, { confirm = true }, id) {
    await openLeft(ui);
    await row(ui.page, id).hover();
    await row(ui.page, id).getByRole('button', { name: /^删除节点/ }).click();
    const dialog = ui.page.getByRole('alertdialog');
    if (!confirm) return button(dialog, '取消').click().then(() => dialog.waitFor({ state: 'detached' }));
    await ui.saved('DELETE', /^\/nodes\/[^/]+$/, () => button(dialog, '确认删除').click());
    return undefined;
  },
  async 'chat.send'(ui, { text, how = 'button' }) {
    await composer(ui.page).fill(text);
    return finished(ui, await send(ui, () => (how === 'enter' ? composer(ui.page).press('Enter') : button(ui.page, '发送').click())));
  },
  async 'chat.start'(ui, { text }) {
    await composer(ui.page).fill(text);
    const { requestId, nodeId } = await send(ui, () => button(ui.page, '发送').click());
    return { requestId, nodeId };
  },
  async 'chat.stop'(ui) {
    await composer(ui.page).press('Escape');
    await ui.page.getByRole('alert').filter({ hasText: '已停止生成' }).waitFor();
  },
  async 'chat.retry'(ui) {
    return finished(ui, await send(ui, () => button(ui.page, '重新生成').click()));
  },
  async 'chat.type'(ui, { text }) {
    await composer(ui.page).fill(text);
  },
  async 'branch.create'(ui, { title, anchorId, how = 'button', quote }) {
    if (how === 'selection') {
      const toolbar = await select(ui, anchorId, quote);
      const { body } = await ui.saved('POST', /\/children$/, () => button(toolbar, '就这句分支').click());
      return { nodeId: body.id, title: body.title };
    }
    await button(said(ui.page, anchorId), '从这里分支').click();
    await ui.page.getByRole('textbox', { name: '分支标题' }).fill(title);
    const { body } = await ui.saved('POST', /\/children$/, () => button(ui.page, '创建分支').click());
    return { nodeId: body.id, title: body.title };
  },
  async 'followup.suggest'(ui, _, messageId) {
    const { body } = await ui.saved('POST', /\/follow-ups$/, () => button(said(ui.page, messageId), '追问建议').click());
    return { questions: body.questions };
  },
  async 'virtual.fill'(ui, { key = 'Tab' }) {
    await ui.until('虚影出来', async () => (await ui.look()).ghost);
    const { ghost } = await ui.look();
    await composer(ui.page).press(key);
    return { filled: await composer(ui.page).inputValue(), ghost };
  },
  async 'virtual.confirm'(ui) {
    await ui.saved('POST', /\/confirm$/, () => button(ui.page, '确认关联').click());
  },
  async 'knowledge.extract'(ui, _, messageId) {
    await button(said(ui.page, messageId), '知识卡').click();
    const { body } = await ui.saved('POST', /\/knowledge$/, () => button(ui.page, '从所选回答提取 / 刷新').click());
    return { cards: body.map((card) => card.id) };
  },
  async 'knowledge.delete'(ui, { text, card: cardId }, nodeId) {
    const card = ui.page.locator('.knowledge-card[data-flip="' + cardId + '"]:not(.leaving)').filter({ hasText: text });
    await button(card, '管理').click();
    await button(card, '删除').click();
    const { response } = await ui.saved('DELETE', /\/knowledge\/[^/]+$/, () => button(card, '确定删除').click());
    const url = new URL(response.url());
    if (url.pathname !== '/api/v1/nodes/' + nodeId + '/knowledge/' + cardId || !url.searchParams.get('version')) {
      throw new Error('没有按来源节点、知识卡和版本删除');
    }
  },
  async 'report.generate'(ui, consent, id) {
    // 与前端 report-session 一样，只替换隔离页的一次报告模型标签。引擎设置始终是 fake。
    const { page } = ui;
    const settings = new URL('/api/v1/settings/model?includeVersion=true', page.url());
    if (settings.hostname !== '127.0.0.1') throw new Error('合成报告只允许使用本机测试引擎');
    await page.route(settings.href, async (route) => {
      const response = await route.fetch({ maxRedirects: 0 });
      const model = await response.json();
      if (model.provider !== 'fake' || (model.taskModels?.report ?? model).provider !== 'fake') return route.abort();
      const report = { provider: 'openai', profileName: '离线测试', model: 'report', baseUrl: 'http://127.0.0.1:1/v1' };
      return route.fulfill({ response, json: { ...model, taskModels: { ...model.taskModels, report } } });
    }, { times: 1 });
    await page.reload();
    await region(page, id).waitFor();
    if (!(await region(page, id).getAttribute('class')).includes('active')) await talk['region.select'](ui, {}, id);
    await button(page.locator('.tool-tabs'), '图谱').click();
    const { response, sent } = await ui.saved('POST', /\/analysis\/bigbang$/, () => button(page, '✦ 生成 Big Bang').click());
    if (new URL(response.url()).pathname !== '/api/v1/regions/' + id + '/analysis/bigbang'
        || !sent.requestId || Object.entries(consent).some(([key, value]) => sent[key] !== value)) {
      throw new Error('生成请求与本次区域、模型或预览不一致');
    }
    const frame = /event: report\r?\ndata: ([^\n]+)/.exec(await response.text());
    if (!frame) throw new Error('报告流没有返回报告');
    const shown = page.getByTestId('bigbang-report');
    await shown.waitFor();
    await ui.until('两侧引用', async () => (await shown.locator('.insight-sides .citation').count()) === 2);
    return { requestId: sent.requestId, reportId: JSON.parse(frame[1]).id };
  },
  async 'report.jump'(ui, { source }) {
    await ui.page.getByTestId('bigbang-report').locator('.insight-sides .citation').first().click();
    await ui.page.locator('.message.highlighted[data-message-id="' + source + '"]').waitFor();
    return { messageId: (await ui.look()).highlighted };
  },
  async 'test.loseReply'(ui, { path }) {
    await ui.page.route((url) => url.pathname.endsWith(path), async (route) => {
      await route.fetch();
      await route.abort('connectionreset');
    }, { times: 1 });
  },
  async 'page.reload'(ui) {
    await ui.page.reload();
    await ui.page.locator('.breadcrumbs button.current, .empty-note').first().waitFor();
  },
};
