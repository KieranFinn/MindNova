import { NODE_SIZE, THREE_COLUMN_WIDTH, type Point, type Size, type Topic } from './layout.ts';

export interface Viewport extends Point { zoom: number }

const PADDING = 26;
/** 大图优先保证当前节点可读。 */
const READABLE = 0.62;

/** XYFlow 用端点所在的两张卡片包围框判断连线是否在场。反向曲线会绕到框外，须完整保留。 */
export function hasUpwardCurve(nodes: Record<string, Topic>, placed: Map<string, Point>,
  straight?: (node: Topic, source: string) => boolean): boolean {
  for (const node of Object.values(nodes)) {
    const target = placed.get(node.id);
    if (!target) continue;
    for (const { sourceId } of node.sources) {
      const start = placed.get(sourceId);
      if (start && start.y + NODE_SIZE.height > target.y && !straight?.(node, sourceId)) return true;
    }
  }
  return false;
}

/**
 * 打开图谱时看哪里：整棵树放得下就全放进来；放不下就保证字看得清，
 * 以当前节点为中心，但不越过树的边缘，不把地方浪费在空白上。
 */
export function chooseViewport(points: Point[], focus: Point | undefined, size: Size): Viewport {
  if (!points.length) return { x: 0, y: 0, zoom: 1 };
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const { x, y } of points) {
    left = Math.min(left, x); top = Math.min(top, y);
    right = Math.max(right, x); bottom = Math.max(bottom, y);
  }
  const width = right + NODE_SIZE.width - left;
  const height = bottom + NODE_SIZE.height - top;
  // 窄栏给向下生长留空间。全屏和回放分到更多宽度时，图自然放大并接近视觉中心。
  const wide = Math.min(1, Math.max(0, (size.width - 400) / 440));
  const fit = Math.min(1 + .35 * wide, (size.width - 2 * PADDING) / width, (size.height - 2 * PADDING) / height);
  // 三列起点在窄栏里只差十几个像素。左右各留 6px 能放下整棵树时，允许稍微缩小。
  const snug = (size.width - 12) / width;
  const fits = snug >= 0.46 && width <= THREE_COLUMN_WIDTH && height * snug <= size.height - 2 * PADDING;
  const zoom = Math.max(fit, fits ? Math.min(READABLE, snug) : READABLE);
  const center = focus ?? { x: left + width / 2, y: top };
  return {
    x: width * zoom <= size.width
      ? (size.width - width * zoom) / 2 - left * zoom
      : place(left * zoom, width * zoom, (center.x + NODE_SIZE.width / 2) * zoom, size.width, 0.5),
    y: place(top * zoom, height * zoom, (center.y + NODE_SIZE.height / 2) * zoom, size.height, .12 + .34 * wide),
    zoom,
  };
}

/** 一个方向上的平移量：放得下就按 rest 分配空白，放不下就让 focus 居中，但两头不留空。 */
function place(start: number, length: number, focus: number, space: number, rest: number): number {
  const free = space - 2 * PADDING - length;
  if (free >= 0) return PADDING + free * rest - start;
  return Math.min(PADDING - start, Math.max(space - PADDING - start - length, space / 2 - focus));
}

/** 节点是不是完整地露在画布里。 */
export function isInView(point: Point, viewport: Viewport, size: Size): boolean {
  const left = point.x * viewport.zoom + viewport.x;
  const top = point.y * viewport.zoom + viewport.y;
  return left >= 0 && top >= 0
    && left + NODE_SIZE.width * viewport.zoom <= size.width
    && top + NODE_SIZE.height * viewport.zoom <= size.height;
}

/** 目标中心离开一屏以上时，直接换焦，避免用同样时长扫过数屏文字。 */
export function distant(point: Point, viewport: Viewport, size: Size) {
  const x = (point.x + NODE_SIZE.width / 2) * viewport.zoom + viewport.x;
  const y = (point.y + NODE_SIZE.height / 2) * viewport.zoom + viewport.y;
  return Math.hypot(x / Math.max(1, size.width) - .5, y / Math.max(1, size.height) - .5) > 1;
}

/** 清单从哪一边盖上来。盖多少，和 relations.css 里写的一致。 */
export type Covered = 'bottom' | 'right';

/** 没被盖住的那一块。 */
export const uncovered = ({ width, height }: Size, covered: Covered | null): Size => ({
  width: covered === 'right' ? Math.max(NODE_SIZE.width, width - 400) : width,
  height: covered === 'bottom' ? height * 0.4 : height,
});

/** 双击聚焦：把节点放到正中间。 */
export const focusViewport = (point: Point, size: Size, zoom = 1.1): Viewport => ({
  x: size.width / 2 - (point.x + NODE_SIZE.width / 2) * zoom,
  y: size.height / 2 - (point.y + NODE_SIZE.height / 2) * zoom,
  zoom,
});

/** 沿画布中心缩放。刚从边缘点选时，平移刚好让整张当前卡片留下来。 */
export function zoomViewport(current: Viewport, zoom: number, size: Size, focus?: Point): Viewport {
  const shift = (length: number, start: number, position: number | undefined, extent: number) => {
    const offset = length / 2 + (start - length / 2) * zoom / current.zoom;
    if (position === undefined) return offset;
    const margin = Math.min(8, (length - extent * zoom) / 2);
    return Math.max(margin - position * zoom, Math.min(offset, length - margin - (position + extent) * zoom));
  };
  return {
    x: shift(size.width, current.x, focus?.x, NODE_SIZE.width),
    y: shift(size.height, current.y, focus?.y, NODE_SIZE.height),
    zoom,
  };
}
