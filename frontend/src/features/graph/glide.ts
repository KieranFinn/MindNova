import { GAP, NODE_SIZE, type Point } from './layout.ts';
import type { Entrance } from './stage.ts';

export interface Flight { from: Point; to: Point; start: number }

const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y;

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
  { births, parentOf }: { births: Map<string, Entrance>; parentOf: (id: string) => string | null },
): Map<string, Flight> {
  const next = new Map<string, Flight>();
  for (const [id, end] of target) {
    const known = flights.get(id);
    if (known && same(known.to, end)) {
      next.set(id, known);
      continue;
    }
    const parentId = parentOf(id) ?? '';
    const from = shown.get(id) ?? originOf(end, births.get(id), shown.get(parentId) ?? target.get(parentId));
    if (!same(from, end)) next.set(id, { from, to: end, start: now });
  }
  return next;
}

/** 某一刻每个节点在哪里，以及还有没有没走完的。起步就快，停得柔。 */
export function positionsAt(flights: Map<string, Flight>, target: Map<string, Point>, now: number, duration: number) {
  let moving = false;
  const points = new Map<string, Point>();
  for (const [id, end] of target) {
    const flight = flights.get(id);
    const done = flight ? Math.min(1, Math.max(0, (now - flight.start) / duration)) : 1;
    if (!flight || done >= 1) {
      points.set(id, end);
      continue;
    }
    moving = true;
    const rest = (1 - done) ** 4;
    points.set(id, { x: end.x + (flight.from.x - end.x) * rest, y: end.y + (flight.from.y - end.y) * rest });
  }
  return { points, moving };
}
