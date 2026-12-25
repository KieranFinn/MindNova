import type { Point, Size } from '../graph/layout.ts';

/** 把一个节点拖到另一个上面。停满这么久才算是有意的。 */
export const HOLD_MS = 1000;
export type MeetAction = 'merge' | 'extend';
export type Box = Point & Size;

/** 两个落区并排放在对方下面，中间留一条路，手移过去的途中不会断开。都是屏幕像素，图谱缩得再小也点得准。 */
const ZONE: Size = { width: 88, height: 44 };
const APART = 8;
const REACH = 12;

const inside = (point: Point, box: Box, margin = 0) =>
  point.x >= box.x - margin && point.x <= box.x + box.width + margin
  && point.y >= box.y - margin && point.y <= box.y + box.height + margin;

/** 落区放在哪。下面放不下就放到上面，左右不出画布。 */
export function zonesFor(target: Box, canvas: Size): { above: boolean; zones: Record<MeetAction, Box> } {
  const width = ZONE.width * 2 + APART;
  const below = target.y + target.height + REACH;
  const above = below + ZONE.height > canvas.height;
  const y = above ? target.y - REACH - ZONE.height : below;
  const x = Math.max(APART, Math.min(target.x + target.width / 2 - width / 2, canvas.width - width - APART));
  return {
    above,
    zones: { merge: { x, y, ...ZONE }, extend: { x: x + ZONE.width + APART, y, ...ZONE } },
  };
}

/** 手在哪个落区里；false 是已经离开了对方、落区和中间那条路，该收起来了。 */
export function zoneAt(point: Point, target: Box, canvas: Size): MeetAction | null | false {
  const { zones } = zonesFor(target, canvas);
  const action = (Object.keys(zones) as MeetAction[]).find((key) => inside(point, zones[key], APART / 2));
  if (action) return action;
  const { merge, extend } = zones;
  const left = Math.min(target.x, merge.x);
  const top = Math.min(target.y, merge.y);
  const whole = {
    x: left, y: top,
    width: Math.max(target.x + target.width, extend.x + extend.width) - left,
    height: Math.max(target.y + target.height, merge.y + merge.height) - top,
  };
  return inside(point, whole, APART) ? null : false;
}

/** 手下面是谁。自己不算。 */
export function nodeUnder(point: Point, boxes: Iterable<[string, Box]>, dragged: string): string | null {
  for (const [id, box] of boxes) if (id !== dragged && inside(point, box)) return id;
  return null;
}
