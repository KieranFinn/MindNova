import { NODE_SIZE, type Point, type Size } from '../graph/layout.ts';

/** 把一个节点拖到另一个上面。停满这么久才算是有意的。 */
export const HOLD_MS = 420;
export type MeetAction = 'merge' | 'extend';
export type DropAction = MeetAction | 'above' | 'below';
export type Box = Point & Size;

/** 操作区并排放在对方下面，中间留一条路，手移过去的途中不会断开。都是屏幕像素，图谱缩得再小也点得准。 */
const ZONE: Size = { width: 88, height: 44 };
const APART = 8;
const REACH = 12;

const inside = (point: Point, box: Box, margin = 0) =>
  point.x >= box.x - margin && point.x <= box.x + box.width + margin
  && point.y >= box.y - margin && point.y <= box.y + box.height + margin;

/** 落区放在哪。下面放不下就放到上面，左右不出画布。 */
export function zonesFor(target: Box, canvas: Size): { above: boolean; zones: Record<DropAction, Box> } {
  const cell = {
    width: Math.min(ZONE.width, (canvas.width - 3 * APART) / 2),
    height: Math.min(ZONE.height, Math.max(24, (canvas.height - target.height - 2 * REACH - APART) / 3)),
  };
  const width = cell.width * 2 + APART;
  const height = cell.height * 2 + APART;
  const below = target.y + target.height + REACH;
  const above = below + height > canvas.height && target.y > canvas.height - below;
  const edge = Math.max(0, Math.min(above ? target.y - REACH - height : below, canvas.height - height));
  const y = above ? edge + cell.height + APART : edge;
  const other = above ? edge : edge + cell.height + APART;
  const x = Math.max(APART, Math.min(target.x + target.width / 2 - width / 2, canvas.width - width - APART));
  return {
    above,
    zones: {
      merge: { x, y, ...cell }, extend: { x: x + cell.width + APART, y, ...cell },
      above: { x, y: other, ...cell }, below: { x: x + cell.width + APART, y: other, ...cell },
    },
  };
}

/** 落区和节点之间也保持连接，避免手移到一半选项就消失。 */
export function zoneAt(point: Point, target: Box, canvas: Size): DropAction | null | false {
  const { zones } = zonesFor(target, canvas);
  const action = (Object.keys(zones) as DropAction[]).find((key) => inside(point, zones[key], APART / 2));
  if (action) return action;
  const all = [target, ...Object.values(zones)];
  const left = Math.min(...all.map(item => item.x));
  const top = Math.min(...all.map(item => item.y));
  const whole = {
    x: left, y: top,
    width: Math.max(...all.map(item => item.x + item.width)) - left,
    height: Math.max(...all.map(item => item.y + item.height)) - top,
  };
  return inside(point, whole, APART) ? null : false;
}

/** 手下面是谁。自己不算。 */
export function nodeUnder(point: Point, boxes: Iterable<[string, Box]>, dragged: string): string | null {
  for (const [id, box] of boxes) if (id !== dragged && inside(point, box)) return id;
  return null;
}

interface Card { id: string; position: Point; className?: string }
type Camera = Point & { zoom: number };

/** 只把手指位置换算一次，命中后才计算卡片边界。坐标相对画布，不读每个节点的 DOM。 */
export function cardAt(point: Point, nodes: readonly Card[], dragged: string, camera: Camera) {
  const x = (point.x - camera.x) / camera.zoom, y = (point.y - camera.y) / camera.zoom;
  return nodes.find(node => node.id !== dragged && x >= node.position.x && y >= node.position.y
    && x <= node.position.x + NODE_SIZE.width && y <= node.position.y + NODE_SIZE.height
    && !node.className?.includes('leaving'));
}

export const screenBox = ({ position }: Card, { x, y, zoom }: Camera): Box => ({
  x: x + position.x * zoom, y: y + position.y * zoom,
  width: NODE_SIZE.width * zoom, height: NODE_SIZE.height * zoom,
});
