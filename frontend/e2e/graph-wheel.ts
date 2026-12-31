import { expect, type Locator, type Page } from '@playwright/test';
import { mapOption } from './helpers';

const camera = (el: Locator) => el.locator('.react-flow__viewport').evaluate(view => {
  const m = new DOMMatrixReadOnly(getComputedStyle(view).transform);
  return { x: m.e, y: m.f, zoom: m.a };
});

export async function wheelPolicy(el: Locator) {
  const wheel = (data: { deltaY: number; metaKey?: boolean; ctrlKey?: boolean }) => el.evaluate((canvas, details) => {
    const box = canvas.getBoundingClientRect();
    canvas.querySelector('.react-flow__pane')!.dispatchEvent(new WheelEvent('wheel', {
      clientX: box.x + box.width / 2, clientY: box.y + box.height / 2, bubbles: true, cancelable: true, ...details,
    }));
  }, data);
  const first = await camera(el);
  await wheel({ deltaY: 48 });
  await expect.poll(async () => (await camera(el)).y).toBeLessThan(first.y);
  expect((await camera(el)).zoom).toBe(first.zoom);
  await wheel({ deltaY: -50, metaKey: true });
  await expect.poll(async () => (await camera(el)).zoom).toBeGreaterThan(first.zoom);
  const enlarged = await camera(el);
  await wheel({ deltaY: 20, ctrlKey: true });
  await expect.poll(async () => (await camera(el)).zoom).toBeLessThan(enlarged.zoom);
  const pinching = await camera(el);
  await el.evaluate(canvas => {
    const box = canvas.getBoundingClientRect();
    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
      const event = new MouseEvent(type, { clientX: box.x + 12, clientY: box.y + 15, bubbles: true, cancelable: true });
      if (type !== 'gestureend') Object.defineProperty(event, 'scale', { value: type === 'gesturestart' ? 1 : 1.2 });
      canvas.dispatchEvent(event);
    }
  });
  await expect.poll(async () => (await camera(el)).zoom).toBeGreaterThan(pinching.zoom);
  const after = await camera(el);
  await wheel({ deltaY: 28 });
  await expect.poll(async () => (await camera(el)).y).toBeLessThan(after.y);
  expect((await camera(el)).zoom).toBe(after.zoom);
}

export async function graphCoordinates(board: Locator) {
  // 自由区高度和星图尺寸由各自的 ResizeObserver 依次更新，等待两边应用同一轮布局。
  await board.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  return board.locator('.react-flow__node:not(.leaving)').evaluateAll(nodes => Object.fromEntries(nodes.map(node => {
    const { x, y } = node.getBoundingClientRect();
    return [node.getAttribute('data-id'), [getComputedStyle(node).transform, Math.round(x), Math.round(y)]];
  })));
}

// 独立起点按可用高度均分。数量改变能调整间距，但不能丢点、挤在一起或打乱原来的次序。
export async function checkAddedRoot(board: Locator, previous: Awaited<ReturnType<typeof graphCoordinates>>) {
  const ids = Object.keys(previous).sort((a, b) => Number(previous[a][2]) - Number(previous[b][2]));
  const spots = await board.locator('.react-flow__node:not(.leaving)').evaluateAll(nodes => nodes.map(node => {
    const dot = node.querySelector('.star-spot')!.getBoundingClientRect();
    const frame = node.closest('.graph-canvas')!.getBoundingClientRect();
    return { id: node.getAttribute('data-id')!, y: dot.y,
      inside: dot.top >= frame.top && dot.left >= frame.left && dot.bottom <= frame.bottom && dot.right <= frame.right };
  }));
  expect(spots).toHaveLength(ids.length + 1);
  expect(spots.every(dot => dot.inside)).toBe(true);
  const ordered = spots.sort((a, b) => a.y - b.y);
  expect(ordered.map(dot => dot.id).filter(id => ids.includes(id))).toEqual(ids);
  for (let i = 1; i < ordered.length; i++) expect(ordered[i].y - ordered[i - 1].y).toBeGreaterThan(24);
}

export async function dragAndTidy(page: Page, point: Locator) {
  const box = (await point.boundingBox())!;
  const id = await point.getAttribute('data-id');
  const saved = page.waitForResponse(r => r.url().endsWith('/nodes/' + id + '/space') && r.request().method() === 'PUT');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 100, box.y + box.height / 2, { steps: 10 });
  await page.mouse.up();
  expect((await saved).ok()).toBe(true);
  await expect.poll(async () => (await point.boundingBox())!.x - box.x).toBeGreaterThan(80);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const frames = await point.evaluateHandle(el => {
    const seen = new Set([getComputedStyle(el).transform]);
    const observer = new MutationObserver(() => seen.add(getComputedStyle(el).transform));
    observer.observe(el, { attributes: true, attributeFilter: ['style'] });
    return () => {
      if (seen.size > 2) observer.disconnect();
      return seen.size;
    };
  });
  await mapOption(page, '重新整理');
  await expect.poll(() => frames.evaluate(count => count())).toBeGreaterThan(2);
}
