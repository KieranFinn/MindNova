import type { View } from './contract.ts';
import { clamp } from './state.ts';

type Point = { x: number; y: number };
type Target = {
  view: () => View;
  zoomBy: (factor: number) => View;
  move: (view: View) => void;
  pick: (x: number, y: number) => void;
  finish: () => void;
};

function nudge(v: number, delta: number) { return clamp(v + delta, -10, 10); }
export function pan(view: View, x: number, y: number, rotate: boolean) {
  if (rotate) return {
    ...view, yaw: (view.yaw + x * 5) % (Math.PI * 2),
    pitch: clamp(view.pitch + y * 3, -Math.PI / 2, Math.PI / 2),
  };
  return { ...view, x: nudge(view.x, x), y: nudge(view.y, y) };
}

export function zoom(view: View, factor: number, anchorX = .5, anchorY = .5) {
  const z = clamp(view.zoom * factor, .25, 10);
  const relative = 1 - z / view.zoom;
  return {
    ...view, zoom: z,
    x: nudge(view.x, (anchorX - .5 - view.x) * relative),
    y: nudge(view.y, (anchorY - .5 - view.y) * relative),
  };
}

/** 普通滚轮永远留给对话。触摸竖滑滚动，捏合和全屏拖动在画布上进行。 */
export function gestures(canvas: HTMLCanvasElement, rotate: boolean, target: Target) {
  const points = new Map<number, Point>();
  let start: Point | undefined;
  let dragged = false;
  let size: DOMRect;
  const point = (e: PointerEvent) => ({ x: e.clientX - size.left, y: e.clientY - size.top });
  const down = (event: PointerEvent) => {
    if (event.button !== 0 || points.size >= 2) return;
    size = canvas.getBoundingClientRect();
    if (!size.width || !size.height) return;
    const p = point(event);
    if (!points.size) {
      start = p; dragged = false;
    } else { dragged = true; }
    points.set(event.pointerId, p);
    canvas.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent) => {
    const before = points.get(event.pointerId);
    if (!before) return;
    const p = point(event);
    if (!dragged && start && Math.hypot(p.x - start.x, p.y - start.y) < 3) return;
    dragged = true;
    points.set(event.pointerId, p);
    if (points.size === 2) {
      const other = [...points.values()].find(value => value !== p)!;
      const distance = (a: Point) => Math.max(2, Math.hypot(a.x - other.x, a.y - other.y));
      target.move(zoom(target.view(), distance(p) / distance(before), other.x / size.width, other.y / size.height));
    } else target.move(pan(target.view(), (p.x - before.x) / size.width,
      (p.y - before.y) / size.height, rotate && !event.shiftKey));
  };
  const up = (event: PointerEvent) => {
    if (!points.delete(event.pointerId)) return;
    if (!dragged && event.type === 'pointerup') {
      const p = point(event);
      target.pick(p.x, p.y);
    }
    if (!points.size) target.finish();
  };
  const wheel = (event: WheelEvent) => {
    if (!(event.ctrlKey || event.metaKey || event.altKey)) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    event.preventDefault();
    const delta = event.deltaY * (event.deltaMode ? 16 : 1);
    target.move(zoom(target.view(), Math.exp(clamp(-delta * .005, -.5, .5)),
      (event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height));
    target.finish();
  };
  const key = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    const v = target.view(), spin = rotate && !event.shiftKey;
    const actions: Record<string, () => View> = {
      ArrowLeft: () => pan(v, -.05, 0, spin), ArrowRight: () => pan(v, .05, 0, spin),
      ArrowUp: () => pan(v, 0, -.05, spin), ArrowDown: () => pan(v, 0, .05, spin),
      '+': () => target.zoomBy(1.2), '=': () => target.zoomBy(1.2), '-': () => target.zoomBy(1 / 1.2),
      Home: () => ({ ...v, x: 0, y: 0, yaw: 0, pitch: 0, zoom: 1, selected: -1 }),
    };
    if (Object.hasOwnProperty.call(actions, event.key)) {
      event.preventDefault();
      target.move(actions[event.key]());
      target.finish();
    }
  };
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) canvas.addEventListener(event, up);
  canvas.addEventListener('wheel', wheel, { passive: false });
  canvas.addEventListener('keydown', key);
  return () => {
    canvas.removeEventListener('pointerdown', down);
    canvas.removeEventListener('pointermove', move);
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) canvas.removeEventListener(event, up);
    canvas.removeEventListener('wheel', wheel);
    canvas.removeEventListener('keydown', key);
  };
}
