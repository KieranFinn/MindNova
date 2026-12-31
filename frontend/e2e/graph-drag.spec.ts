import { expect, test, type Locator } from '@playwright/test';
import { artifact, branchLast, createRegion, currentTitle, selectTreeNode, send } from './helpers';

/** 星图的两条边均连接到星点中心，卡片只在悬停时展开。 */
function gaps(dot: Locator) {
  return dot.evaluate(el => {
    const b = el.getBoundingClientRect();
    const paths = el.closest('.graph-canvas')!.querySelectorAll<SVGPathElement>('.react-flow__edge-path');
    const distances = Array.from(paths, p => Math.min(...[0, p.getTotalLength()].map(at => {
      const pt = p.getPointAtLength(at).matrixTransform(p.getScreenCTM()!);
      return Math.hypot(pt.x - b.left - b.width / 2, pt.y - b.top - b.height / 2);
    })));
    return distances.length === 2 ? Math.max(...distances) : Infinity;
  });
}

test('拖动中间星点时保留标题、轮次和两端连线，侧栏与全屏都可撤回', async ({page}) => {
  await page.setViewportSize({width: 1220, height: 850});
  await page.emulateMedia({reducedMotion:'reduce', colorScheme:'dark'});
  await page.goto('/');
  await createRegion(page, '光与影');
  await send(page, '影子是怎么形成的');
  await branchLast(page, '测量影子的长度');
  await send(page, '应该从什么地方量起');
  await branchLast(page, '不同时间的变化');
  const board = page.locator('.star-map .graph-canvas');
  const node = board.locator('.react-flow__node').filter({hasText:'测量影子的长度'});
  const card = node.locator('.graph-node');
  const caption = node.locator('.star-caption');
  const stats = card.locator('.graph-node-meta');
  await expect(stats).toContainText('1 轮');
  for (const full of [false,true]) {
    if (full) {
      await page.locator('.graph-section').getByRole('button',{name:'全屏', exact:true}).click();
      await page.locator('.graph-section').getByRole('button',{ name:'缩小', exact:true }).click();
    }
    await page.mouse.move(0, 0);
    await expect.poll(() => gaps(card)).toBeLessThan(3);
    await expect(caption).toHaveText('测量影子的长度');
    await expect(card).toHaveAttribute('aria-label', /测量影子的长度.*1 轮/);
    const origin = (await card.boundingBox())!;
    const start = {x: origin.x + origin.width * .68, y: origin.y + origin.height * .55};
    const fill = await card.evaluate(el => getComputedStyle(el).backgroundColor);
    await page.mouse.move(start.x,start.y);
    await expect(stats).toHaveCSS('opacity', '1');
    await page.mouse.down();
    // React Flow 越过点击阈值时才记录抓取点。从同一个抓取点测量此后的指针位移。
    const grabX = start.x + 3;
    await page.mouse.move(grabX, start.y);
    for (const dx of [26,-38]) {
      await page.mouse.move(grabX+dx, start.y+8, {steps:6});
      await expect(node).toHaveClass(/dragging/);
      await expect(node).toHaveCSS('opacity','1');
      await expect(card).toHaveCSS('opacity','1');
      await expect(card).toHaveCSS('background-color',fill);
      await expect(caption).toHaveCSS('opacity','1');
      await expect(card).toHaveAttribute('aria-label', /测量影子的长度.*1 轮/);
      await expect(board.locator('.graph-carry')).toHaveCount(0);
      const next = (await card.boundingBox())!;
      expect(Math.abs(next.x - origin.x - dx)).toBeLessThan(2);
      expect(Math.abs(next.y - origin.y - 8)).toBeLessThan(2);
      expect(next.width).toBeCloseTo(origin.width, 0);
      expect(next.height).toBeCloseTo(origin.height, 0);
      await expect.poll(() => gaps(card)).toBeLessThan(3);
    }
    if (!full) await board.screenshot({path:artifact('拖动中间节点.png')});
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.mouse.move(0, 0);
    await expect.poll(() => card.boundingBox()).toEqual(origin);
    await expect(currentTitle(page)).toHaveText('不同时间的变化');
    await expect(board.locator('.dragging,.graph-carry,.drop-target')).toHaveCount(0);
  }
});

test('贴近画布顶边时提示避开融合落区，父子卡片重叠时连线没有伸出的线头', async ({page}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await createRegion(page, '测量距离');
  await send(page, '怎样测量路程');
  await branchLast(page, '步幅估计');
  await send(page, '怎样估计单步的长度');
  await selectTreeNode(page, '测量距离');
  await branchLast(page, '地图估计');
  await send(page, '怎样使用比例尺');
  const board = page.locator('.star-map .graph-canvas');
  const nodes = board.locator('.react-flow__node');
  const target = nodes.filter({hasText:'步幅估计'});
  const source = nodes.filter({hasText:'地图估计'});
  await expect(source.locator('.graph-node-meta')).toContainText('1 轮');
  const area = (await board.boundingBox())!;
  const top = async () => (await target.boundingBox())!.y - area.y;
  // 与真实滚动一样平移图谱，把目标放到只有十几个像素的上留白处。
  const original = await top(), pan = 2 * (original - 12);
  await board.locator('.react-flow__pane').dispatchEvent('wheel', {deltaY: pan});
  await expect.poll(top).toBeCloseTo(12, -1);
  const a = (await source.boundingBox())!, b = (await target.boundingBox())!;
  await page.mouse.move(a.x + a.width/2, a.y + a.height/2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width/2 + 3, a.y + a.height/2);
  await page.mouse.move(b.x + b.width/2, b.y + b.height/2, {steps: 10});
  await expect(board.locator('[data-zone]')).toHaveText(['融合', '延伸']);
  const hint = board.locator('.graph-carry');
  await expect(hint).toBeVisible();
  const rect = (await hint.boundingBox())!;
  for (const zone of await board.locator('[data-zone]').all()) {
    const button = (await zone.boundingBox())!;
    expect(rect.y).toBeGreaterThan(button.y + button.height);
  }
  expect(rect.y + rect.height).toBeLessThanOrEqual(area.y + area.height);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(hint).toHaveCount(0);
  // 还原镜头，将子节点拖到父节点。不能融合，重叠的连线也不能伸出线头。
  await board.locator('.react-flow__pane').dispatchEvent('wheel', {deltaY: -pan});
  await expect.poll(top).toBeCloseTo(original, -1);
  const parent = (await nodes.filter({hasText:'测量距离'}).boundingBox())!;
  const origin = (await source.boundingBox())!;
  await page.mouse.move(origin.x + origin.width/2, origin.y + origin.height/2);
  await page.mouse.down();
  await page.mouse.move(parent.x + parent.width/2, parent.y + parent.height/2, {steps:20});
  await expect(hint).toContainText('请先处理子节点');
  await expect(board.locator('[data-zone]')).toHaveCount(0);
  const edges = board.locator('.react-flow__edge-path');
  await expect(edges).toHaveCount(2);
  for (const edge of await edges.all()) {
    expect(await edge.evaluate((p: SVGPathElement) => {
      const dy = Math.abs(p.getPointAtLength(0).y - p.getPointAtLength(p.getTotalLength()).y);
      return p.getBBox().height - dy;
    })).toBeLessThan(1);
  }
  await page.keyboard.press('Escape');
  await page.mouse.up();
});
