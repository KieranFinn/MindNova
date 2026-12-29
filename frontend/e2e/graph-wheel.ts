import { expect, type Locator } from '@playwright/test';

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
