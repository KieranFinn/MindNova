import { NODE_SIZE, type Point } from '../graph/layout.ts';

/** 按两张卡片的实际中心，找直线在卡片边框外的起止点。拖动中也不留反向弯钩。 */
export function endpoints(a: Point, b: Point): [Point, Point] {
  const x = b.x - a.x, y = b.y - a.y;
  const ratio = Math.min(.5, (NODE_SIZE.width / 2 + 4) / Math.abs(x), (NODE_SIZE.height / 2 + 4) / Math.abs(y));
  return [
    { x: a.x + x * ratio, y: a.y + y * ratio },
    { x: b.x - x * ratio, y: b.y - y * ratio },
  ];
}
