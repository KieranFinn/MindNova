import { NODE_SIZE, type Point, type Size } from './layout.ts';
import type { Viewport } from './viewport.ts';

/** 方向键先选同一行或同一列的邻居。按页键按完整坐标表遍历，密集图也不会漏掉斜向的项。 */
export function neighbor(places: ReadonlyMap<string, Point>, id: string, key: string): string | undefined {
  const point = places.get(id);
  if (!point) return;
  if (['Home', 'End', 'PageDown', 'PageUp'].includes(key)) {
    const ids = [...places.keys()];
    if (key === 'Home') return ids[0];
    if (key === 'End') return ids[ids.length - 1];
    return ids[ids.indexOf(id) + (key === 'PageDown' ? 1 : -1)];
  }
  const horizontal = key === 'ArrowLeft' || key === 'ArrowRight';
  const sign = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 1;
  let cost = Infinity, next: string | undefined;
  for (const [other, at] of places) {
    const dx = at.x - point.x, dy = at.y - point.y;
    const along = sign * (horizontal ? dx : dy);
    if (along < 1) continue;
    const side = Math.abs(horizontal ? dy : dx);
    const score = Math.hypot(dx, dy) + side * 1.5 + side ** 2 / along;
    if (score < cost) { next = other; cost = score; }
  }
  return next;
}

/** 只平移到刚好看见整张卡片，保留缩放和尽可能多的邻接位置。 */
export function reveal(at: Point, view: Viewport, size: Size): Viewport {
  const axis = (start: number, pos: number, extent: number, length: number) => {
    const edge = Math.min(8, (length - extent * view.zoom) / 2);
    return Math.max(edge - pos * view.zoom, Math.min(start, length - edge - (pos + extent) * view.zoom));
  };
  return { ...view, x: axis(view.x, at.x, NODE_SIZE.width, size.width), y: axis(view.y, at.y, NODE_SIZE.height, size.height) };
}

export function zoomAt(view: Viewport, center: Point, ratio: number, min: number, max: number): Viewport {
  const zoom = Math.min(max, Math.max(min, view.zoom * ratio));
  return {
    x: center.x + (view.x - center.x) * zoom / view.zoom,
    y: center.y + (view.y - center.y) * zoom / view.zoom,
    zoom,
  };
}
