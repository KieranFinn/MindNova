// 用实际接口的节点和独立运行排版所得坐标，核对视口内节点、跨边和可交互性。
// 图谱可以省略屏幕外的 DOM，任何应出现的节点或边都不能丢。
async function geometry(page, scope, scene) {
  return page.locator(scope + ' .graph-canvas').evaluate((canvas, { points, width, height }) => {
    const view = canvas.querySelector('.react-flow__viewport');
    const matrix = new DOMMatrix(getComputedStyle(view).transform);
    const box = canvas.getBoundingClientRect();
    const coord = new Map(points.map((item) => [item.id, item]));
    if (canvas.dataset.nodeCount && Number(canvas.dataset.nodeCount) !== points.length) throw new Error('画布上的节点总数不符');
    const nodes = new Map([...canvas.querySelectorAll('.react-flow__node:not(.leaving)')].map((item) => [item.dataset.id, item]));
    const edges = new Map([...canvas.querySelectorAll('.react-flow__edge:not(.leaving)')].map((item) => [item.dataset.id, item]));
    const at = (x, y) => new DOMPoint(x, y).matrixTransform(matrix);
    const intersects = (x, y, right, bottom) => {
      const a = at(x, y);
      const b = at(right, bottom);
      return a.x < box.width - 1 && a.y < box.height - 1 && b.x > 1 && b.y > 1;
    };
    if ([...nodes.keys()].some((key) => !coord.has(key))) throw new Error('图谱出现未记录节点');
    let visible = 0;
    let crossing = 0;
    for (const { id, x, y } of points) {
      if (!intersects(x, y, x + width, y + height)) continue;
      visible += 1;
      const item = nodes.get(id);
      if (!item) throw new Error('漏掉可见节点 ' + id);
      const rect = item.getBoundingClientRect();
      const expected = at(x, y);
      if (Math.abs(rect.x - box.x - expected.x) > 1 || Math.abs(rect.y - box.y - expected.y) > 1) {
        throw new Error('节点漂移 ' + id);
      }
    }
    for (const { id, x, y, parent } of points) {
      if (!parent) continue;
      const origin = coord.get(parent);
      if (!intersects(Math.min(origin.x, x), Math.min(origin.y, y), Math.max(origin.x, x) + width, Math.max(origin.y, y) + height)) continue;
      const path = edges.get(parent + '-' + id)?.querySelector('.react-flow__edge-path');
      if (!path) throw new Error('缺少穿过画布的分支 ' + id);
      const start = path.getPointAtLength(0);
      const end = path.getPointAtLength(path.getTotalLength());
      if (Math.abs(start.x - origin.x - width / 2) > 1 || Math.abs(start.y - origin.y - height) > 1 ||
          Math.abs(end.x - x - width / 2) > 1 || Math.abs(end.y - y) > 1) {
        throw new Error('分支端点漂移 ' + id);
      }
      if (!nodes.has(parent) || !nodes.has(id)) crossing += 1;
    }
    return { visible, crossing, rendered: nodes.size, edges: edges.size, zoom: matrix.a };
  }, scene);
}

async function stillViewport(ui, canvas) {
  const view = canvas.locator('.react-flow__viewport');
  let before = '';
  for (let index = 0; index < 120; index += 1) {
    const now = await view.evaluate((element) => getComputedStyle(element).transform);
    if (before === now) return;
    before = now;
    await ui.page.waitForTimeout(60);
  }
  throw new Error('镜头未停稳');
}

export async function verifyViewport(ui, scene, settle) {
  const { page } = ui;
  const scope = '.graph-section';
  const graph = page.locator(scope);
  const canvas = graph.locator('.graph-canvas');
  const initial = await geometry(page, scope, scene);
  const last = scene.points.at(-1);
  const tree = page.getByTestId('tree-node-' + last.id).locator('.tree-select');
  await tree.focus();
  await tree.press('Enter');
  await settle(ui, scope, last.id);
  const focus = await geometry(page, scope, scene);
  if (await page.locator('.breadcrumbs .current').textContent() !== await tree.textContent()) throw new Error('键盘选择没有切换');
  await graph.getByRole('button', { name: '全屏', exact: true }).click();
  await ui.until('小地图列出完整节点', async () => await canvas.locator('.react-flow__minimap-node').count() === scene.points.length);
  await settle(ui, scope, last.id);
  const full = await geometry(page, scope, scene);
  await canvas.locator('.react-flow__controls-fitview').click();
  await stillViewport(ui, canvas);
  const fit = await geometry(page, scope, scene);
  await canvas.locator('.react-flow__controls-zoomin').click();
  await stillViewport(ui, canvas);
  const zoom = await geometry(page, scope, scene);
  if (!(zoom.zoom > fit.zoom)) throw new Error('放大没有生效');
  const pane = canvas.locator('.react-flow__pane');
  const spot = await pane.evaluate((element) => {
    const box = element.getBoundingClientRect();
    for (let y = box.top + 80; y < box.bottom - 80; y += 37) {
      for (let x = box.left + 80; x < box.right - 120; x += 41) {
        if (document.elementFromPoint(x, y) === element) return { x, y };
      }
    }
    throw new Error('找不到可平移的空白位置');
  });
  const view = canvas.locator('.react-flow__viewport');
  const before = await view.evaluate((element) => element.style.transform);
  await page.mouse.move(spot.x, spot.y);
  await page.mouse.down();
  await page.mouse.move(spot.x + 90, spot.y + 10, { steps: 6 });
  await page.mouse.up();
  await stillViewport(ui, canvas);
  if (await view.evaluate((element) => element.style.transform) === before) throw new Error('平移没有生效');
  const pan = await geometry(page, scope, scene);
  await graph.getByRole('button', { name: '退出全屏', exact: true }).click();
  await settle(ui, scope, last.id);
  await geometry(page, scope, scene);
  const selected = canvas.locator('.react-flow__node.selected');
  const box = await selected.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const { sent } = await ui.saved('PUT', /\/layout$/, async () => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 12, y + 12, { steps: 4 });
    await page.mouse.up();
  });
  if (sent.positions.length !== 1 || sent.positions[0].nodeId !== last.id) throw new Error('拖动改写了错误的节点');
  if (Math.hypot(sent.positions[0].x - last.x, sent.positions[0].y - last.y) < 5) throw new Error('拖动没有保存');
  const offset = sent.positions[0];
  await ui.still(selected);
  await geometry(page, scope, { ...scene, points: scene.points.map((item) =>
    item.id === last.id ? { ...item, x: offset.x, y: offset.y } : item) });
  return {
    mainDrawnNodes: initial.rendered, mainDrawnEdges: initial.edges, focusVisibleNodes: focus.visible,
    fullVisibleNodes: full.visible, fitVisibleNodes: fit.visible, panVisibleNodes: pan.visible,
    offscreenConnections: initial.crossing + focus.crossing + full.crossing + fit.crossing + pan.crossing,
    draggedNodes: sent.positions.length,
  };
}

export async function verifyReplay(page, scene) {
  const view = await geometry(page, '.replay', scene);
  if (!view.visible || !view.edges) throw new Error('回放末帧缺少可见节点或连线');
  return { replayDrawnNodes: view.rendered, replayDrawnEdges: view.edges };
}
