import type { LayoutPosition, RelationKind, Template } from '../../shared/types';
import { symmetric as undirected } from '../relations/kinds.ts';
import { GAP, NODE_SIZE, type Point } from '../graph/layout.ts';

export interface Connection {
  id: string;
  fromId: string;
  toId: string;
  kind: RelationKind;
  status: 'active' | 'review';
}

export type Direction = 'any' | 'out' | 'in';
export interface Pair { id: string; a: string; b: string; members: Connection[] }
const WIDTH = NODE_SIZE.width + GAP.x;
const HEIGHT = NODE_SIZE.height + GAP.y;
const kinds: Record<Template, RelationKind[]> = {
  all: [], study: ['prerequisite'], cause: ['causal'], debate: ['contradiction'],
  community: ['similar', 'complement'], analogy: ['analogy'],
};

export function visiblePairs(
  edges: Connection[], template: Template, type: RelationKind | 'all' = 'all', direction: Direction = 'any', focus: string | null = null,
): Pair[] {
  const result = new Map<string, Pair>();
  for (const item of edges) {
    if (item.status !== 'active' || (type !== 'all' && type !== item.kind)) continue;
    if (kinds[template].length && !kinds[template].includes(item.kind)) continue;
    if (direction !== 'any' && (undirected.has(item.kind) || (direction === 'in' ? item.toId : item.fromId) !== focus)) continue;
    const [a, b] = [item.fromId, item.toId].sort();
    const id = a + ':' + b;
    if (!result.has(id)) result.set(id, { id, a, b, members: [] });
    result.get(id)!.members.push(item);
  }
  return [...result.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function studyLevels(keys: string[], pairs: Pair[]) {
  const counts = new Map(keys.map(key => [key, 0]));
  const children = new Map(keys.map(key => [key, [] as string[]]));
  for (const { members } of pairs) for (const edge of members) {
    if (!counts.has(edge.fromId) || !counts.has(edge.toId)) continue;
    counts.set(edge.toId, counts.get(edge.toId)! + 1);
    children.get(edge.fromId)!.push(edge.toId);
  }
  const levels = [];
  let ready = keys.filter(key => counts.get(key) === 0);
  while (ready.length) {
    levels.push(ready.sort());
    const next = [];
    for (const parent of ready) {
      for (const child of children.get(parent)!) {
        counts.set(child, counts.get(child)! - 1);
        if (!counts.get(child)) next.push(child);
      }
    }
    ready = next;
  }
  const conflicts = keys.filter(key => counts.get(key)! > 0).sort();
  return { levels, conflicts };
}

/** 每个分量的中心只按度数和编号决定。点选时不挪动其余节点。 */
function circles(keys: string[], pairs: Pair[]): LayoutPosition[] {
  const neighbours = new Map(keys.map(key => [key, new Set<string>()]));
  for (const { a, b } of pairs) {
    if (!neighbours.has(a) || !neighbours.has(b)) continue;
    neighbours.get(a)!.add(b);
    neighbours.get(b)!.add(a);
  }
  const ordered = [...keys].sort((a, b) =>
    neighbours.get(b)!.size - neighbours.get(a)!.size || a.localeCompare(b));
  const visited = new Set<string>();
  const positions = [];
  const islands: string[] = [];
  let x = 0, y = 0, height = 0;
  for (const center of ordered) {
    if (visited.has(center)) continue;
    if (!neighbours.get(center)!.size) {
      islands.push(center);
      continue;
    }
    let ring = [center];
    visited.add(center);
    const local = [];
    let radius = 0;
    while (ring.length) {
      if (ring[0] !== center) radius = Math.max(radius + 1.25, ring.length * .23);
      const next = [];
      for (const [index, nodeId] of ring.sort().entries()) {
        const angle = 2 * Math.PI * index / ring.length - Math.PI / 2;
        local.push({ nodeId, x: Math.round(Math.cos(angle) * radius * WIDTH), y: Math.round(Math.sin(angle) * radius * HEIGHT) });
        for (const id of neighbours.get(nodeId)!) if (!visited.has(id)) {
          visited.add(id);
          next.push(id);
        }
      }
      ring = next;
    }
    const left = Math.min(...local.map(p => p.x)), top = Math.min(...local.map(p => p.y));
    const w = Math.max(...local.map(p => p.x)) - left + WIDTH;
    const h = Math.max(...local.map(p => p.y)) - top + HEIGHT;
    if (x && x + w > Math.max(4, Math.ceil(Math.sqrt(keys.length))) * WIDTH) {
      x = 0;
      y += height + HEIGHT;
      height = 0;
    }
    for (const point of local) positions.push({ nodeId: point.nodeId, x: x + point.x - left, y: y + point.y - top });
    x += w + WIDTH / 2;
    height = Math.max(height, h);
  }
  const cols = Math.min(6, Math.ceil(Math.sqrt(islands.length)));
  for (const [i, nodeId] of islands.entries()) {
    positions.push({ nodeId, x: (i % cols) * WIDTH, y: y + height + (height ? HEIGHT / 2 : 0) + Math.floor(i / cols) * HEIGHT });
  }
  return positions;
}

/** 固定点不挪动。用网格查找附近的卡片，散点很多时无需和整个区域逐一比较。 */
export function spaceApart(positions: LayoutPosition[], saved: LayoutPosition[]): LayoutPosition[] {
  const occupied = new Map<string, Point[]>();
  const result = new Map<string, LayoutPosition>();
  const cell = ({ x, y }: Point) => [Math.floor(x / WIDTH), Math.floor(y / HEIGHT)];
  function put(at: LayoutPosition) {
    result.set(at.nodeId, at);
    const key = cell(at).join();
    if (!occupied.has(key)) occupied.set(key, []);
    occupied.get(key)!.push(at);
  }
  function free(p: Point) {
    const [a, b] = cell(p);
    for (let i = a - 1; i <= a + 1; i++) for (let j = b - 1; j <= b + 1; j++) {
      const around = occupied.get([i, j].join());
      if (around?.some(q => Math.abs(q.x - p.x) < NODE_SIZE.width + 8 && Math.abs(q.y - p.y) < NODE_SIZE.height + 8)) return false;
    }
    return true;
  }
  const known = new Set(positions.map(p => p.nodeId));
  for (const at of saved) if (known.has(at.nodeId)) put(at);
  for (const point of positions) if (!result.has(point.nodeId)) {
    const p = { ...point };
    for (let i = 1; !free(p); i++) p.x = point.x + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * WIDTH;
    put(p);
  }
  return [...result.values()].sort((a, b) => a.nodeId.localeCompare(b.nodeId));
}

export function networkLayout(keys: string[], pairs: Pair[], saved: LayoutPosition[], study: boolean) {
  if (!study) return spaceApart(circles(keys, pairs), saved);
  const { levels, conflicts } = studyLevels(keys, pairs);
  if (conflicts.length) levels.push(conflicts);
  return spaceApart(levels.flatMap((level, row) => level.map((nodeId, col) => ({
    nodeId, x: (col - (level.length - 1) / 2) * WIDTH, y: row * HEIGHT,
  }))), saved);
}
