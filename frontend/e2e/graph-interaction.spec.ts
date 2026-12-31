import { expect, test, type Page } from '@playwright/test';
import { checkAddedRoot, graphCoordinates, dragAndTidy, wheelPolicy } from './graph-wheel';
import { androidChannel } from './androidChannel';
import { addRoot, branchLast, createRegion, currentTitle, nodeActions, nodeId, regionId, selectTreeNode, send, mapOption } from './helpers';
const graph = (page: Page) => page.locator('.graph-section');
const board = (page: Page) => graph(page).locator('.graph-canvas');
const click = (page: Page, name: string) => graph(page).getByRole('button', { name, exact: true }).click();
const card = (page: Page, text: string) => board(page).locator('.react-flow__node:not(.leaving)').filter({ hasText: text });
const coordinates = (page: Page) => graphCoordinates(board(page));

test('十三项收纳胶囊并放入自由区，星图保留顺序并在侧栏和全屏分别还原画布和屏幕坐标', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  // 固定用户可调的自由区比例，避免收进第一项时挤小星图，造成跨尺寸比较。
  await page.addInitScript(() => {
    localStorage.setItem('mindnova_hints', '{"mode":"always"}');
    for (const slot of ['map', 'full']) localStorage.setItem('mindnova.shelf.' + slot, '0.15');
  });
  await page.goto('/');
  const title = '初始研究';
  await createRegion(page, title);
  const url = '/api/v1/regions/' + await regionId(page, title);
  for (let i = 1; i < 13; i++) {
    expect((await page.request.post(url + '/roots', { data: { title: '观察记录' + i } })).ok()).toBeTruthy();
  }
  await page.reload();
  await expect(board(page)).toHaveAttribute('data-node-count', '13');
  const text = '风力与降雨变化的联系';
  const pill = page.getByLabel('新的灵感');
  await pill.fill(text);
  await pill.press('Enter');
  await expect(currentTitle(page)).toHaveText(text);
  await expect(page.locator('.message.assistant[data-status="completed"]')).toHaveCount(1);
  await selectTreeNode(page, title);
  const before = await coordinates(page);
  await click(page, '全屏');
  const full = await coordinates(page);
  await click(page, '退出全屏');
  await expect.poll(() => coordinates(page)).toEqual(before);
  await page.locator('.capsule-row .capsule').filter({ hasText: text }).click({ button: 'right' });
  await page.getByRole('button', { name: '在图谱展开' }).click();
  await expect(board(page)).toHaveAttribute('data-node-count', '14');
  await checkAddedRoot(board(page), before);
  const added = await coordinates(page);
  await click(page, '全屏');
  await expect(card(page, text)).toBeInViewport();
  await checkAddedRoot(board(page), full);
  const addedFull = await coordinates(page);
  await click(page, '退出全屏');
  await expect.poll(() => coordinates(page)).toEqual(added);
  await click(page, '全屏');
  await expect.poll(() => coordinates(page)).toEqual(addedFull);
  await card(page, text).click({ button: 'right' });
  await page.getByRole('button', { name: '暂存到自由区' }).click();
  await expect(board(page)).toHaveAttribute('data-node-count', '13');
  await expect.poll(() => coordinates(page)).toEqual(full);
  await click(page, '退出全屏');
  await expect.poll(() => coordinates(page)).toEqual(before);
  expect(await (await page.request.get(url + '/layout')).json()).toEqual({ positions: [] });
  await page.setViewportSize({ width: 1060, height: 810 });
  await expect(board(page)).toBeVisible();
  await click(page, '全屏');
  const earlier = await coordinates(page);
  await addRoot(page, '新风向');
  await expect(board(page)).toHaveAttribute('data-node-count', '14');
  await checkAddedRoot(board(page), earlier);
  const automatic = await coordinates(page);
  await dragAndTidy(page, card(page, '新风向'));
  await expect.poll(() => coordinates(page)).toEqual(automatic);
  await expect.poll(async () => (await page.request.get(url + '/layout')).json()).toEqual({ positions: [] });
});

test('图谱工具栏只有一行，滚轮平移、修饰键缩放，两种星图布局均可用', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await createRegion(page, '初始化能不能代替缩放');
  await addRoot(page, 'Pre-LN 为什么更好训练');
  const headers = graph(page).locator('.map-toolbar .map-window button');
  for (const width of [1060, 1440]) {
    await page.setViewportSize({ width, height: 810 });
    const positions = () => headers.evaluateAll(items => items.map(el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return [Math.round(x), Math.round(y), Math.round(width), Math.round(height)];
    }));
    // 侧栏用 ResizeObserver 在下一帧收拢，不能拿旧窗口的坐标作基线。
    await board(page).evaluate(() => new Promise<void>(ok => requestAnimationFrame(() => requestAnimationFrame(() => ok()))));
    const before = await positions();
    expect(before).toHaveLength(3);
    expect(before[0][1]).toBe(before[1][1]);
    await expect(graph(page).getByRole('group', { name: '图谱视图' })).toHaveCount(0);
    await expect(graph(page).getByRole('button', { name: /^(思维星图|知识层级|关系网|寻找联系)$/ })).toHaveCount(0);
    const toolbar = graph(page).locator('.map-toolbar');
    expect(await toolbar.evaluate(el => el.getBoundingClientRect().height)).toBeLessThanOrEqual(44);
    for (const label of ['树状脉络', '环形星轨']) {
      const tab = graph(page).getByRole('button', { name: label, exact:true });
      await tab.click();
      await expect(tab).toHaveAttribute('aria-pressed', 'true');
      await expect(board(page).locator('.graph-node')).toHaveCount(2);
      expect(await positions()).toEqual(before);
      await wheelPolicy(board(page));
    }
  }
  await page.getByRole('button', { name: '收起区域栏', exact: true }).click();
  await expect(graph(page).getByRole('button', { name: '新思路', exact: true })).toBeVisible();
  await expect(graph(page).getByRole('button', { name: '向上归纳', exact: true })).toBeVisible();
});

test('主画布只有一个停靠点，移动焦点不切换对话，Shift+F10 唤出所指节点的菜单，回车才选择', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '从主线开始');
  await addRoot(page, '下一步');
  const map = board(page);
  await expect(map).toHaveAttribute('tabindex', '0');
  await expect(map.locator('.react-flow__node [tabindex="0"]')).toHaveCount(0);
  await map.focus();
  await map.press('Home');
  await expect(map.locator('.key-current')).toContainText('从主线开始');
  await expect(currentTitle(page)).toHaveText('下一步');
  await map.press('Shift+F10');
  await expect(page.locator('.space-menu strong')).toHaveText('从主线开始');
  await page.keyboard.press('Escape');
  await expect(map).toBeFocused();
  await map.press('Enter');
  await expect(currentTitle(page)).toHaveText('从主线开始');
  await map.press('ArrowDown');
  await expect(map.locator('.key-current')).toContainText('下一步');
  await map.press('Enter');
  await expect(currentTitle(page)).toHaveText('下一步');
});

test('回答分支拖到目标时提示层级固定，空对话没有无效落点，双方有内容时保留融合和延伸', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await createRegion(page, '光源');
  await send(page, '怎样测量光源的高度');
  await branchLast(page, '投影方向');
  await send(page, '光源高度影响方向吗');
  await selectTreeNode(page, '光源');
  await branchLast(page, '投影长度');
  const carry = async () => {
    const from = (await card(page, '投影长度').boundingBox())!;
    const to = (await card(page, '投影方向').boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
    await expect(board(page).locator('.graph-carry')).toContainText('从回答分出的分支，层级固定');
  };
  await carry();
  const badge = board(page).locator('.graph-carry');
  expect(await badge.evaluate(el => {
    const title = el.querySelector('strong')!.getBoundingClientRect();
    const note = el.querySelector('small')!.getBoundingClientRect();
    return title.bottom > note.top && note.bottom > title.top;
  })).toBe(true);
  const bar = (await badge.boundingBox())!;
  const target = (await card(page, '投影方向').boundingBox())!;
  expect(bar.y + bar.height <= target.y || bar.y >= target.y + target.height).toBe(true);
  await expect(card(page, '投影方向')).toHaveClass(/drop-target/);
  expect(await card(page, '投影方向').evaluate(el => {
    const b = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
  })).toBe(true);
  await page.mouse.move(target.x + target.width / 2, target.y + target.height + 16);
  await expect(badge).toHaveCount(0);
  await expect(card(page, '投影长度').locator('.graph-node')).toHaveCSS('opacity', '1');
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2);
  await expect(badge).toBeVisible();
  await page.waitForTimeout(470);
  await expect(board(page).locator('[data-zone], .meeting')).toHaveCount(0);
  await page.mouse.up();
  await expect(page.locator('.space-menu')).toHaveCount(0);
  await selectTreeNode(page, '投影长度');
  await send(page, '把灯升高后，投影为什么缩短');
  await carry();
  await page.mouse.up();
  await expect(page.locator('.space-menu button')).toHaveText(['融合', '延伸', '取消']);
  await page.keyboard.press('Escape');
  await carry();
  await expect(board(page).locator('[data-zone]')).toHaveText(['融合', '延伸']);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(board(page).locator('.graph-carry, [data-zone]')).toHaveCount(0);
});

test('安卓聚焦卡片中英文节点按词折行且字号一致，实际高度随行数变化，长数字保住轮次', async ({ page }) => {
  await androidChannel(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  const titles = ['风速', '初始化能不能代替缩放', 'Pre-LN 为什么更好训练', '海岸样方的观察结果能不能用于内陆植物的研究'];
  await createRegion(page, titles[0]);
  const url = '/api/v1/regions/' + await regionId(page, titles[0]) + '/nodes';
  const [root] = await (await page.request.get(url)).json();
  const nodes = titles.map((title, i) => ({ ...root, title, id: i ? 'row-' + i : root.id, rounds: 123456 }));
  await page.route('**' + url, route => route.fulfill({ json: nodes }));
  await page.reload();
  await click(page, '聚焦卡片');
  await expect(board(page).locator('.graph-node')).toHaveCount(titles.length);
  const labels = await Promise.all(titles.map(text => card(page, text).evaluate(node => {
    const el = node.querySelector<HTMLElement>('.graph-node')!;
    const heading = el.querySelector<HTMLElement>('strong')!;
    const lines: string[] = [];
    let last = -Infinity;
    for (const part of Array.from(heading.childNodes)) {
      if (part.nodeType !== Node.TEXT_NODE || !part.textContent?.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(part);
      const top = Math.round(range.getBoundingClientRect().top);
      if (top !== last) lines.push('');
      lines[lines.length - 1] += part.textContent.trim();
      last = top;
    }
    const meta = el.querySelector<HTMLElement>('.graph-node-meta')!;
    const row = meta.getBoundingClientRect();
    const turns = meta.lastElementChild!.getBoundingClientRect();
    return { font: getComputedStyle(heading).fontSize, height: el.offsetHeight, lines,
      label: el.getAttribute('aria-label'),
      fits: turns.left >= row.left && turns.right <= row.right && turns.top >= row.top && turns.bottom <= row.bottom + .1 };
  })));
  expect(new Set(labels.map(l => l.font)).size).toBe(1);
  expect(labels[1].lines).toEqual(['初始化能不能', '代替缩放']);
  expect(labels[2].lines).toEqual(['Pre-LN为什么', '更好训练']);
  expect(labels[0].height).toBeLessThan(labels[1].height);
  expect(labels[1].height).toBeLessThan(labels[3].height);
  for (const l of labels) {
    expect(l.label).toContain('123456 轮');
    expect(l.fits).toBeTruthy();
  }
});

test('桌面侧栏增加到 32 个起点时保留完整星图与原有顺序，切换星轨后可还原', async ({ page }) => {
  await page.setViewportSize({width:1440, height:1280});
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await createRegion(page, '连续观测');
  const url = '/api/v1/regions/' + await regionId(page, '连续观测') + '/nodes';
  await page.route('**' + url, async route => {
    const response = await route.fetch();
    const [root, ...extra] = await response.json();
    const samples = Array.from({ length: 30 }, (_, i) => ({ ...root, title: '样本' + i, id: 'sample-' + i }));
    await route.fulfill({ response, json: [root, ...samples, ...extra] });
  });
  await page.reload();
  await expect(board(page)).toHaveAttribute('data-node-count', '31');
  const before = await coordinates(page);
  await addRoot(page, '新的样本');
  await expect(board(page)).toHaveAttribute('data-node-count', '32');
  await checkAddedRoot(board(page), before);
  const after = await coordinates(page);
  await click(page, '环形星轨');
  await expect(board(page)).toHaveAttribute('data-node-count', '32');
  await expect.poll(() => coordinates(page)).not.toEqual(after);
  await click(page, '树状脉络');
  await expect.poll(() => coordinates(page)).toEqual(after);
});
const cached = (page: Page) => page.evaluate(() => localStorage.getItem('mindnova_map_spots_v1') ?? '');
test('重开后按尺寸恢复增量星图，不写标题到偏好，不将自动坐标存为手调点', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  const title = '只留自动位置';
  await createRegion(page, title);
  const id = await regionId(page, title);
  const url = '/api/v1/regions/' + id;
  for (let i = 1; i < 13; i++) {
    expect((await page.request.post(url + '/roots', { data: { title: '观测样本' + i } })).ok()).toBeTruthy();
  }
  await page.reload();
  await expect(board(page)).toHaveAttribute('data-node-count', '13');
  const created = page.waitForResponse(r => r.url().endsWith('/roots'));
  await addRoot(page, '实时风向');
  expect((await created).ok()).toBeTruthy();
  await expect(board(page)).toHaveAttribute('data-node-count', '14');
  await selectTreeNode(page, title);
  const before = await coordinates(page);
  // 紧接操作刷新也应保住待写入的坐标。随后重开全屏，再切去另一尺寸。
  await page.reload();
  await expect.poll(() => coordinates(page)).toEqual(before);
  expect(await cached(page)).toContain(id);
  expect(await cached(page)).not.toMatch(/只留自动位置|观测样本|实时风向/);
  await click(page, '全屏');
  const full = await coordinates(page);
  await click(page, '退出全屏');
  await page.reload();
  await expect.poll(() => coordinates(page)).toEqual(before);
  await click(page, '全屏');
  await expect.poll(() => coordinates(page)).toEqual(full);
  await click(page, '退出全屏');
  await page.setViewportSize({ width: 1060, height: 810 });
  await expect.poll(() => coordinates(page)).not.toEqual(before);
  await expect.poll(async () => {
    const entries = JSON.parse(await cached(page)) as [string, string][];
    return entries.filter(([key, frame]) => key === id && frame.endsWith('/false')).length;
  }).toBe(2);
  await page.setViewportSize({ width: 1440, height: 960 });
  await expect.poll(() => coordinates(page)).toEqual(before);
  expect(await (await page.request.get(url + '/layout')).json()).toEqual({ positions: [] });
});

test('旧手调坐标可以切回，删除节点与区域清除各尺寸下的缓存，整理后不再复现旧位置', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('mindnova_hints', '{"mode":"always"}'));
  await page.goto('/');
  const title = '边缘距离';
  await createRegion(page, title);
  const region = await regionId(page, title);
  const url = '/api/v1/regions/' + region + '/layout';
  await addRoot(page, '二号对照');
  await addRoot(page, '三号对照');
  await send(page, '保留这一项');
  const point = { nodeId: await nodeId(page, title), x: 25, y: 34 };
  const deleted = await nodeId(page, '二号对照');
  await expect.poll(() => cached(page)).toContain(deleted);
  expect((await page.request.put(url, { data: { positions: [point] } })).ok()).toBeTruthy();
  await page.reload();
  const drawn = () => card(page, title).evaluate(el => {
    const matrix = new DOMMatrixReadOnly(getComputedStyle(el).transform);
    return [matrix.e, matrix.f];
  });
  await expect.poll(drawn).not.toEqual([point.x, point.y]);
  await click(page,'手动位置');
  await expect.poll(drawn).toEqual([point.x, point.y]);
  expect((await (await page.request.get(url)).json()).positions).toEqual([point]);
  await click(page, '全屏');
  await expect.poll(drawn).toEqual([point.x, point.y]);
  await click(page, '退出全屏');
  await nodeActions(page, '二号对照');
  await page.getByRole('button', { name: '删除节点 二号对照' }).click();
  await page.getByRole('button', { name: '确认删除' }).click();
  await expect.poll(() => cached(page)).not.toContain(deleted);
  expect((await (await page.request.get(url)).json()).positions).toEqual([point]);
  const reset = page.waitForResponse(r => r.url().endsWith('/layout') && r.request().method() === 'DELETE');
  await mapOption(page, '重新整理');
  expect((await reset).ok()).toBeTruthy();
  await expect(graph(page).getByRole('button',{name:'手动位置'})).toHaveCount(0);
  await expect.poll(drawn).not.toEqual([point.x,point.y]);
  await expect(board(page)).toHaveAttribute('data-node-count', '2');
  const automatic=await drawn();
  await page.reload();
  await expect.poll(drawn).toEqual(automatic);
  await expect.poll(() => cached(page)).toContain(region);
  await page.getByRole('button', { name: '区域操作 ' + title }).click();
  await page.getByRole('button', { name: '删除区域 ' + title }).click();
  await page.getByRole('button', { name: '确认删除' }).click();
  await expect.poll(() => cached(page)).not.toContain(region);
});
async function openMany(page: Page, title: string, waitForCanvas = false) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  const ready = page.waitForResponse(item => item.request().method() === 'POST' && item.url().endsWith('/regions'));
  await createRegion(page, title);
  expect((await ready).ok()).toBeTruthy();
  const id = await regionId(page, title);
  const url = '/api/v1/regions/' + id + '/nodes';
  const [root] = await (await page.request.get(url)).json();
  const nodes = [root, ...Array.from({ length: 64 }, (_, i) => ({ ...root, title: '样方' + i, id: 'item-' + i }))];
  const release = Promise.withResolvers<void>();
  await page.route('**' + url, async route => {
    if (waitForCanvas) await release.promise;
    await route.fulfill({ json: nodes });
  });
  try {
    await page.reload();
    if (waitForCanvas) {
      await expect(board(page)).toHaveAttribute('data-node-count', '0');
      await board(page).evaluate(() => new Promise<void>(ok => requestAnimationFrame(() => requestAnimationFrame(() => ok()))));
    }
  } finally {
    release.resolve();
  }
  await expect(currentTitle(page)).toHaveText(title);
}

test('桌面侧栏先画出空画布后仍能展示所有星点，定位不遗漏末项', async ({ page }) => {
  await openMany(page, '等清单再显示', true);
  await expect(board(page)).toHaveAttribute('data-node-count', '65');
  await expect(board(page).locator('.star-spot')).toHaveCount(65);
  await selectTreeNode(page, '样方63');
  await expect(card(page,'样方63').locator('.graph-node')).toBeInViewport();
  await expect(board(page)).toHaveAttribute('data-node-count', '65');
});

test('大星图侧栏和全屏分别保留缩放，来回切换不覆盖另一边的镜头', async ({ page }) => {
  await openMany(page, '分别查看两种范围');
  const view = () => board(page).locator('.react-flow__viewport').evaluate(el => getComputedStyle(el).transform);
  await expect(board(page)).toHaveAttribute('data-node-count', '65');
  const initial = await view();
  await click(page, '放大');
  await expect.poll(view).not.toEqual(initial);
  const side = await view();
  await click(page, '全屏');
  await expect.poll(view).not.toEqual(side);
  const local = await view();
  await click(page, '缩小');
  await expect.poll(view).not.toEqual(local);
  const full = await view();
  await click(page, '退出全屏');
  await expect.poll(view).toEqual(side);
  await click(page, '全屏');
  await expect.poll(view).toEqual(full);
});
