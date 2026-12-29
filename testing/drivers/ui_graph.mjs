// 抽象、图谱、灵感胶囊、寻找联系、融合和回放：在界面上怎么做。
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const graphOf = (page) => page.locator('.graph-section');
const nodeOf = (page, id) => graphOf(page).locator(`.react-flow__node[data-id="${id}"]`);
const pillOf = (page, id) => page.locator(`.capsule-row[data-flip="${id}"]`);
const replayOf = (page) => page.getByRole('dialog', { name: '演化回放' });
const middle = (box) => [box.x + box.width / 2, box.y + box.height / 2];

async function toGraph({ page }) {
  const tab = button(page, '图谱');
  if (await tab.isVisible()) await tab.click();
}

/** 宽屏入口在左栏，全屏或抽屉打开时用星图里的同名按钮。 */
export async function rootDialog({ page }, name) {
  const inGraph = button(graphOf(page), name);
  await (await inGraph.isVisible() ? inGraph : button(page.locator('.tree-section'), name)).click();
  return page.getByRole('dialog', { name, exact: true });
}

/** 找到图上的一个节点，量出它的中间。有一半在画布外面时，和人一样，先点“适应画面”再说。 */
export async function spot(ui, id) {
  await toGraph(ui);
  const node = nodeOf(ui.page, id);
  const canvas = await graphOf(ui.page).locator('.graph-canvas').boundingBox();
  const seen = ([x, y]) => x > canvas.x && x < canvas.x + canvas.width && y > canvas.y && y < canvas.y + canvas.height;
  const at = middle(await ui.still(node));
  if (seen(at)) return at;
  await graphOf(ui.page).locator('.react-flow__controls-fitview').click();
  await ui.page.waitForTimeout(80);
  const again = middle(await ui.still(node));
  if (!seen(again)) throw new Error('这个节点一直在画布外面');
  return again;
}

/** 自动排版后预定落点可能在自由区或其他节点上。只移动位置时，选画布内离预定点最近的空白。 */
async function vacantDrop(page, from, dx, dy) {
  const to = await graphOf(page).locator('.graph-canvas').evaluate((canvas, { from, dx, dy }) => {
    const box = canvas.getBoundingClientRect();
    const goal = [from[0] + dx, from[1] + dy];
    const available = (x, y) => {
      if (x < box.left + 18 || x > box.right - 18 || y < box.top + 18 || y > box.bottom - 18
        || Math.hypot(x - from[0], y - from[1]) < 14) return false;
      return !!document.elementFromPoint(x, y)?.closest('.react-flow__pane');
    };
    if (available(...goal)) return goal;
    const points = [];
    for (let x = box.left + 18; x <= box.right - 18; x += 10) {
      for (let y = box.top + 18; y <= box.bottom - 18; y += 10) {
        points.push({ x, y, d: Math.hypot(x - goal[0], y - goal[1]) });
      }
    }
    const nearest = points.sort((a, b) => a.d - b.d).find(p => available(p.x, p.y));
    return nearest && [nearest.x, nearest.y];
  }, { from, dx, dy });
  if (!to) throw new Error('找不到画布内可放置的空白');
  return to;
}

/** 按住一样东西，一步步挪过去。拖的时候会经过别的节点，走快点，免得被当成要融合。 */
async function drag(page, from, to, steps = 8) {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(from[0] + 6, from[1] + 3, { steps: 2 });
  await page.mouse.move(...to, { steps });
}

async function expandCapsules(page) {
  const toggle = button(page, '展开灵感胶囊');
  if (await toggle.isVisible()) await toggle.click();
}

async function pickUp(ui, id) {
  const { page } = ui;
  await expandCapsules(page);
  const pill = pillOf(page, id);
  await ui.still(pill);
  await pill.locator('.capsule').hover();
  await page.mouse.down();
  const box = await pill.boundingBox();
  await page.mouse.move(box.x + 70, box.y - 6, { steps: 4 });
  await page.locator('.capsule-ghost').waitFor();
}

/** 拖到另一个节点上停住，等落区展开，再放进去。 */
async function meet(ui, from, to, zone) {
  const { page } = ui;
  await spot(ui, from);
  const end = await spot(ui, to); // 量第二个时画面可能又缩放过，所以第一个再量一次
  await drag(page, await spot(ui, from), end);
  const place = page.locator(`[data-zone="${zone}"]`);
  await place.waitFor();
  await page.mouse.move(...middle(await place.boundingBox()), { steps: 6 });
  await page.mouse.up();
}

export const graph = {
  async 'abstract.preview'(ui) {
    const dialog = await rootDialog(ui, '向上归纳');
    const { body } = await ui.saved('POST', /\/abstract$/, () => button(dialog, '开始归纳').click());
    await dialog.locator('.abstraction-result').waitFor();
    return body;
  },
  async 'abstract.cancel'(ui) {
    const dialog = ui.page.getByRole('dialog', { name: '向上归纳', exact: true });
    await dialog.getByRole('button', { name: /^(取消|关闭)$/ }).last().click();
    await dialog.waitFor({ state: 'detached' });
  },
  async 'abstract.apply'(ui) {
    const dialog = ui.page.getByRole('dialog', { name: '向上归纳', exact: true });
    const { body } = await ui.saved('POST', /\/abstract\/apply$/, () => button(dialog, '采用归纳').click());
    return { parentId: body.id };
  },
  async 'graph.move'(ui, { dx, dy, region }, id) {
    const from = await spot(ui, id);
    const to = await vacantDrop(ui.page, from, dx, dy);
    const { sent, response } = await ui.saved('PUT', /^\/nodes\/[^/]+\/space$/, async () => {
      await drag(ui.page, from, to);
      await ui.page.mouse.up();
    });
    const nodeId = new URL(response.url()).pathname.split('/').at(-2);
    if (nodeId !== id || sent.regionId !== region) throw new Error('拖动保存到了其他节点或区域');
    const { before, after } = sent;
    if (before.parent !== after.parent || before.placement !== after.placement) throw new Error('拖动改变了节点的归属');
    if (!Number.isFinite(after.point?.x) || !Number.isFinite(after.point?.y)) throw new Error('拖动没有保存有效坐标');
    return { positions: [{ nodeId, x: after.point.x, y: after.point.y }] };
  },
  async 'graph.place'(ui, { to }, id) {
    await toGraph(ui);
    const { page } = ui;
    await page.getByTestId('tree-node-' + id).locator('.tree-select').click({ button: 'right' });
    const menu = page.getByRole('group', { name: '整理思路' });
    const { sent, response } = await ui.saved('PUT', /^\/nodes\/[^/]+\/space$/, () =>
      button(menu, to === 'main' ? '移回思维星图' : '暂存到自由区').click());
    const { before, after } = sent;
    if (new URL(response.url()).pathname !== '/api/v1/nodes/' + id + '/space'
        || before.placement === to || after.placement !== to || before.parent !== after.parent
        || before.point?.x !== after.point?.x || before.point?.y !== after.point?.y) {
      throw new Error('切换自由区时改错了节点、位置或归属');
    }
    const parked = graphOf(page).locator('.shelf-item[data-space-node="' + id + '"]');
    await parked.waitFor({ state: to === 'main' ? 'detached' : 'visible' });
    await nodeOf(page, id).waitFor({ state: to === 'main' ? 'visible' : 'detached' });
  },
  async 'graph.zoom'(ui, { direction = 'in' }) {
    await toGraph(ui);
    const view = graphOf(ui.page).locator('.react-flow__viewport');
    const before = await view.evaluate((element) => element.style.transform);
    await graphOf(ui.page).locator(`.react-flow__controls-zoom${direction}`).click();
    await ui.until('画面缩放', async () => (await view.evaluate((element) => element.style.transform)) !== before);
  },
  async 'graph.tidy'(ui) {
    await toGraph(ui);
    await ui.saved('DELETE', /\/layout$/, () => button(ui.page, '重新整理').click());
  },
  async 'capsule.create'(ui, { text }) {
    const box = ui.page.getByRole('region', { name: '灵感胶囊' }).getByRole('textbox', { name: '新的灵感' });
    const asked = ui.page.waitForRequest((item) => item.method() === 'POST' && item.url().includes('/messages?stream=v2'));
    asked.catch(() => undefined);
    await box.fill(text);
    const { body } = await ui.saved('POST', /^\/capsules$/, () => box.press('Enter'));
    const request = await asked;
    await (await request.response()).finished();
    await ui.until('回答收尾', async () => !(await ui.look()).streaming);
    return { capsuleId: body.id, title: body.title, requestId: request.postDataJSON().request_id };
  },
  async 'capsule.cancelDrag'(ui, { how = 'escape' }, id) {
    await pickUp(ui, id);
    await ui.page.mouse.move(700, 400, { steps: 6 });
    if (how === 'escape') await ui.page.keyboard.press('Escape');
    await ui.page.mouse.up();
    await ui.page.locator('.capsule-ghost').waitFor({ state: 'detached' });
    await pillOf(ui.page, id).locator('.capsule-title').waitFor();
  },
  async 'capsule.adopt'(ui, { x = 0.5, y = 0.8 }, id) {
    await toGraph(ui);
    await pickUp(ui, id);
    const canvas = await graphOf(ui.page).locator('.graph-canvas').boundingBox();
    const { sent } = await ui.saved('POST', /\/adopt$/, async () => {
      await ui.page.mouse.move(canvas.x + canvas.width * x, canvas.y + canvas.height * y, { steps: 12 });
      await ui.page.locator('.capsule-ghost.as-node').waitFor();
      await ui.page.mouse.up();
    });
    return { place: sent.x === undefined ? null : [sent.x, sent.y] };
  },
  async 'capsule.delete'(ui, _, id) {
    await expandCapsules(ui.page);
    await pillOf(ui.page, id).getByRole('button', { name: /^胶囊操作/ }).click();
    await ui.page.locator('.space-menu').getByRole('button', { name: /^删除灵感胶囊/ }).click();
    await ui.saved('DELETE', /^\/capsules\/[^/]+$/, () => button(ui.page, '确认删除').click());
  },
  async 'capsule.return'(ui, _, id) {
    await button(ui.page, '退回胶囊').click();
    const dialog = ui.page.getByRole('dialog', { name: '撤回到灵感胶囊' });
    const { sent, body } = await ui.saved('POST', /\/return-to-capsules$/, () => button(dialog, '确认撤回').click());
    if (body.id !== id || body.regionId !== 'capsules') throw new Error('撤回时丢失了胶囊编号或归属');
    await expandCapsules(ui.page);
    await pillOf(ui.page, id).locator('.capsule-title').waitFor();
    return { version: sent.expectedVersion };
  },
  async 'relations.preview'(ui) {
    await toGraph(ui);
    const { body } = await ui.saved('POST', /\/relations\/preview$/, () => button(graphOf(ui.page), '寻找联系').click());
    await ui.page.locator('.relations-coverage').waitFor();
    return body;
  },
  async 'relations.jump'(ui) {
    await ui.page.getByRole('region', { name: '寻找联系' }).locator('.relation-quote').first().click();
    await ui.page.locator('.message.highlighted').waitFor();
    return { messageId: (await ui.look()).highlighted };
  },
  async 'relations.close'(ui) {
    await button(ui.page, '关闭寻找联系').click();
    await ui.page.getByRole('region', { name: '寻找联系' }).waitFor({ state: 'detached' });
  },
  async 'merge.preview'(ui, { targetId }, id) {
    const { body } = await ui.saved('POST', /\/merges\/preview$/, () => meet(ui, id, targetId, 'merge'));
    return body;
  },
  async 'merge.choose'(ui, { texts, question = '' }) {
    const dialog = ui.page.getByRole('dialog', { name: '融合' });
    for (const text of texts) await dialog.locator('.merge-option').filter({ hasText: text }).getByRole('checkbox').check();
    if (question) await dialog.getByRole('textbox', { name: '想用它们弄清什么' }).fill(question);
  },
  async 'merge.apply'(ui) {
    const { sent, body } = await ui.saved('POST', /\/merges\/apply$/, () => button(ui.page, '生成融合节点').click());
    await ui.page.getByRole('region', { name: '融合摘要' }).waitFor();
    return { mergeId: body.id, nodeId: body.resultId, selected: sent.selectedIds };
  },
  async 'merge.dissolve'(ui) {
    await ui.saved('POST', /\/dissolve$/, () => button(ui.page, '消解融合').click());
  },
  async 'replay.open'(ui) {
    await toGraph(ui);
    const { body } = await ui.saved('GET', /\/timeline$/, () => button(ui.page, '回放').click());
    await button(replayOf(ui.page), '暂停').click();
    return { steps: body.length };
  },
  async 'replay.seek'(ui, { index }) {
    const replay = replayOf(ui.page);
    await replay.getByRole('slider', { name: '时间轴' }).fill(String(index));
    await ui.until('停在这一步', async () => (await replay.locator('.timeline-where strong').textContent()) === String(index + 1));
    await ui.page.waitForTimeout(400); // 离开的节点淡出去之后再数
    return {
      nodes: await replay.locator('.react-flow__node:not(.leaving)').evaluateAll((items) => items.map((item) => item.dataset.id).sort()),
      text: await replay.innerText(),
    };
  },
  async 'replay.play'(ui) {
    const replay = replayOf(ui.page);
    const at = await replay.getByRole('slider', { name: '时间轴' }).inputValue();
    await replay.getByRole('button', { name: /^(播放|重新播放)$/ }).click();
    await ui.until('放起来', async () => (await replay.getByRole('slider', { name: '时间轴' }).inputValue()) !== at);
    await button(replay, '暂停').click();
  },
  async 'replay.close'(ui, { how = 'escape' }) {
    if (how === 'escape') await ui.page.keyboard.press('Escape');
    else await button(replayOf(ui.page), '退出回放').click();
    await replayOf(ui.page).waitFor({ state: 'detached' });
  },
};
