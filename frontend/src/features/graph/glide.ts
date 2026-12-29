import { GAP, NODE_SIZE, type Point } from './layout.ts';
import type { Entrance } from './stage.ts';

export interface Flight { from: Point; to: Point; start: number }

const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y;
export const glideEase = (t: number) => 1 - (1 - t) ** 4;

/** 登场的节点从哪里出发：分支从父节点的下沿，抽象出的上层从孩子们的头顶。 */
export function originOf(end: Point, entrance: Entrance | undefined, parent: Point | undefined): Point {
  if (entrance === 'grow' && parent) return { x: parent.x, y: parent.y + NODE_SIZE.height };
  if (entrance === 'rise') return { x: end.x, y: end.y + GAP.y };
  return end;
}

/**
 * 目标变了，给要动的节点各排一段路。已经在路上、目的地没变的不打断；不用动的不管。
 * 从现在的位置出发，所以中途改主意也是顺着走，不会先跳回去。
 */
export function plan(
  flights: Map<string, Flight>, shown: Map<string, Point>, target: Map<string, Point>, now: number,
  { births, parentOf, growth }: { births: Map<string, Entrance>; parentOf: (id: string) => string | null; growth?:ReadonlyMap<string,unknown> },
  timeScale = 1,
): Map<string, Flight> {
  const next = new Map<string, Flight>();
  for (const [id, end] of target) {
    const known = flights.get(id);
    if (known && same(known.to, end)) {
      // 回放换速时保留已经走完的比例。每个节点都有自己的出发时刻。
      next.set(id, timeScale === 1 ? known : { ...known, start: now - (now - known.start) * timeScale });
      continue;
    }
    let from = shown.get(id);
    if (!from) {
      // 生长动画已沿实际曲线行进。新节点在终点等连接线，旧节点仍然平滑让位。
      if (growth?.has(id)) continue;
      const entrance = births.get(id);
      const parent = entrance === 'grow' ? parentOf(id) : null;
      from = originOf(end, entrance, parent ? shown.get(parent) ?? target.get(parent) : undefined);
    }
    if (!same(from, end)) next.set(id, { from, to: end, start: now });
  }
  return next;
}

/** 某一刻每个节点在哪里，以及还有没有没走完的。起步就快，停得柔。 */
export function positionsAt(flights: Map<string, Flight>, target: Map<string, Point>, now: number, duration: number) {
  let points: Map<string, Point> | undefined;
  for (const [id, flight] of flights) {
    const end = target.get(id);
    const done = duration > 0 ? Math.max(0, (now - flight.start) / duration) : 1;
    if (!end || done >= 1) continue;
    points ??= new Map(target);
    const rest = 1 - glideEase(done);
    points.set(id, { x: end.x + (flight.from.x - end.x) * rest, y: end.y + (flight.from.y - end.y) * rest });
  }
  return { points: points ?? target, moving: !!points };
}

/** 位移帧只更新移动中的坐标，保留画布量出的尺寸、拖动权和仍在淡出的节点。 */
export function relocate<T extends { id: string; position: Point; dragging?: boolean }>(nodes: T[], points: Map<string, Point>): T[] {
  let changed: T[] | undefined;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const position = points.get(node.id);
    if (!position || node.dragging || same(node.position, position)) continue;
    changed ??= nodes.slice();
    changed[i] = { ...node, position };
  }
  return changed ?? nodes;
}
