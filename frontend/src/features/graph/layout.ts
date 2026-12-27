import type { ConversationNode, LayoutPosition } from '../../shared/types';

/** 画图要用到的那几项。回放时的节点没有别的信息，也就不必编。 */
export type Topic = Pick<ConversationNode,
  'id' | 'parentId' | 'sources' | 'virtual' | 'abstractionReason'
  | 'title' | 'createdAt' | 'rounds' | 'knowledgeCount' | 'lockedBy' | 'placement'> & { groupSize?: number };

/** 是抽象时归拢到它下面的，不是从它分出去的。 */
const liftedBy = (node: Topic, parentId: string) =>
  node.sources.some((source) => source.sourceId === parentId && source.kind === 'lift');

export interface Point { x: number; y: number }
export interface Size { width: number; height: number }

/** 节点、间隔和背景的点都落在 8 的格子上，排出来才对得齐。 */
export const NODE_SIZE: Size = { width: 168, height: 64 };
export const GAP = { x: 24, y: 48 };
const STEP = { x: NODE_SIZE.width + GAP.x, y: NODE_SIZE.height + GAP.y };
export const THREE_COLUMN_WIDTH = 2 * STEP.x + NODE_SIZE.width;

/** 融合长出来的节点，排在两个来源下面，不和起点排成一排。来源都删掉了，就当普通的起点。 */
const mergedFrom = (node: Topic, known: { has: (id: string) => boolean }): string[] =>
  node.sources.filter((source) => source.kind === 'merge' && known.has(source.sourceId)).map((source) => source.sourceId);

/** 父节点在前、子节点按创建时间排的分组；父节点不在列表里的当作根。 */
function family(nodes: Topic[]) {
  const known = new Set(nodes.map((node) => node.id));
  const children = new Map<string, Topic[]>();
  const roots: Topic[] = [];
  // 同一毫秒生成的候选沿用接口顺序，开始对话后也不换位。
  const ordered = [...nodes].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const node of ordered) {
    if (node.parentId && known.has(node.parentId)) {
      children.set(node.parentId, [...(children.get(node.parentId) ?? []), node]);
    } else roots.push(node);
  }
  return { roots, children };
}

/** 排版用的分组：融合长出来的单独拿出来，先有的在前，它的来源就总是已经排好了。 */
function rows(nodes: Topic[]) {
  const known = new Set(nodes.map((node) => node.id));
  const free = new Set(nodes.filter((node) => mergedFrom(node, known).length).map((node) => node.id));
  const { roots, children } = family(nodes.map((node) => (free.has(node.id) ? { ...node, parentId: null } : node)));
  return {
    roots: roots.filter((node) => !free.has(node.id)), merged: roots.filter((node) => free.has(node.id)), children,
  };
}

/**
 * 父节点居中于自己的子节点。没有分支的新同级只占本行的空位，
 * 不必绕过相邻节点下方的整棵树。例如三条旧方向上面仍放得下两个起点。
 */
export function treeLayout(nodes: Topic[]): LayoutPosition[] {
  const { roots, merged, children } = rows(nodes);
  const result: LayoutPosition[] = [];
  let next = 0;
  const placeRow = (peers: Topic[], level: number): number[] => {
    const columns: number[] = [];
    for (const node of peers) {
      const below = children.get(node.id);
      let own: number;
      if (below?.length) {
        const span = placeRow(below, level + 1);
        own = (span[0] + span[span.length - 1]) / 2;
      } else {
        // 一棵新子树从全图右边开始。本行接着排的叶子，只需避开左边的同级。
        const left = columns[columns.length - 1];
        own = left === undefined ? next : Math.ceil(left) + 1;
        next = Math.max(next, own + 1);
      }
      columns.push(own);
      result.push({ nodeId: node.id, x: own * STEP.x, y: level * STEP.y });
    }
    return columns;
  };
  placeRow([...roots, ...merged], 0);
  return result;
}

const overlaps = (a: Point, b: Point) =>
  Math.abs(a.x - b.x) < NODE_SIZE.width + 8 && Math.abs(a.y - b.y) < NODE_SIZE.height + 8;

/** 两个来源的正下方；占了就先往两边挪，再往下一层。 */
function* spotsBelow(sources: Point[]): Generator<Point> {
  const x = sources.reduce((sum, point) => sum + point.x, 0) / sources.length;
  const y = Math.max(...sources.map((point) => point.y)) + STEP.y;
  for (let level = 0; ; level += 1) {
    for (const side of [0, 0.5, -0.5, 1, -1]) yield { x: x + side * STEP.x, y: y + level * STEP.y };
  }
}

/**
 * 手动坐标优先。新起点从原起点向上排，普通分支从父节点向下排，融合长出来的排在两个来源下面。
 */
export function placeNodes(nodes: Topic[], saved: LayoutPosition[]): Map<string, Point> {
  const ideal = new Map(treeLayout(nodes).map((item) => [item.nodeId, item]));
  const fixed = new Map(saved.map((item) => [item.nodeId, item]));
  const placed = new Map<string, Point>();
  for (const node of nodes) {
    const own = fixed.get(node.id);
    if (own) placed.set(node.id, { x: own.x, y: own.y });
  }
  const { roots, merged, children } = rows(nodes);
  const occupied = (point: Point) => [...placed.values()].some((other) => overlaps(point, other));
  // 每次抽象都保留原来的一排起点，再按它们的实际位置居中放上层。拖过的上层仍带着子树走。
  const arrangeRoots = (peers: Topic[]): Point[] => {
    const row: Point[] = [];
    for (const node of peers) {
      let point = placed.get(node.id);
      if (!point) {
        const prior = node.abstractionReason
          ? (children.get(node.id) ?? []).filter((child) => liftedBy(child, node.id))
          : [];
        if (prior.length) {
          const below = arrangeRoots(prior);
          const xs = below.map((item) => item.x);
          // 整齐树已经为后来从回答分出的子树留了位置，只平移原起点被拖动的距离。
          const before = (ideal.get(prior[0].id)!.x + ideal.get(prior[prior.length - 1].id)!.x) / 2;
          const now = (Math.min(...xs) + Math.max(...xs)) / 2;
          point = { x: ideal.get(node.id)!.x + now - before, y: Math.min(...below.map((item) => item.y)) - STEP.y };
          while (occupied(point)) point.y -= STEP.y;
        } else {
          const dx = row.length ? row[0].x - ideal.get(peers[0].id)!.x : 0;
          point = { x: ideal.get(node.id)!.x + dx, y: row[0]?.y ?? 0 };
          while (occupied(point)) point.x += STEP.x / 2;
        }
        placed.set(node.id, point);
      }
      row.push(point);
    }
    return row;
  };
  arrangeRoots(roots);
  arrangeBelow([...roots]);
  for (const node of merged) {
    if (!placed.has(node.id)) {
      // 来源可能是还没排到的另一个融合的后代，那就先按顺序放着，不影响别的
      const sources = mergedFrom(node, placed).map((id) => placed.get(id)!);
      for (const point of sources.length ? spotsBelow(sources) : [ideal.get(node.id)!]) {
        if (sources.length && occupied(point)) continue;
        placed.set(node.id, { x: point.x, y: point.y });
        break;
      }
    }
    arrangeBelow([node]);
  }
  return placed;

  function arrangeBelow(queue: Topic[]) {
    for (let node = queue.shift(); node; node = queue.shift()) {
      queue.push(...(children.get(node.id) ?? []));
      if (placed.has(node.id)) continue;
      const target = ideal.get(node.id)!;
      const parent = node.parentId ? placed.get(node.parentId) : undefined;
      const parentIdeal = node.parentId ? ideal.get(node.parentId) : undefined;
      const point = parent && parentIdeal
        ? { x: parent.x + target.x - parentIdeal.x, y: parent.y + target.y - parentIdeal.y }
        : { x: target.x, y: target.y };
      while (occupied(point)) point.x += STEP.x / 2;
      placed.set(node.id, point);
    }
  }
}

/** 离想放的地方最近的空位：一圈圈往外找，不和已有的节点叠在一起。 */
export function clearSpot(wanted: Point, taken: Iterable<Point>): Point {
  const others = [...taken];
  const free = (point: Point) => !others.some((other) => overlaps(point, other));
  for (let radius = 0; radius < 2400; radius += 30) {
    const count = Math.max(1, Math.round(radius / 12));
    for (let index = 0; index < count; index += 1) {
      const angle = (index / count) * 2 * Math.PI;
      const point = { x: wanted.x + Math.cos(angle) * radius, y: wanted.y + Math.sin(angle) * radius };
      if (free(point)) return { x: Math.round(point.x), y: Math.round(point.y) };
    }
  }
  return wanted;
}

/** 从根到当前节点的路径。坏数据里有环也会停下。 */
export function ancestorPath<T extends Topic>(nodes: Record<string, T>, activeNodeId: string | null): T[] {
  const result: T[] = [];
  const seen = new Set<string>();
  let current = activeNodeId ? nodes[activeNodeId] : undefined;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    result.unshift(current);
    current = current.parentId ? nodes[current.parentId] : undefined;
  }
  return result;
}

/** 某个节点和它的全部后代，删除前用来告诉用户会影响多少。 */
export function subtreeIds(nodes: Record<string, ConversationNode>, rootId: string): Set<string> {
  const { children } = family(Object.values(nodes));
  const result = new Set<string>();
  const queue = [rootId];
  for (let id = queue.pop(); id; id = queue.pop()) {
    if (result.has(id)) continue;
    result.add(id);
    queue.push(...(children.get(id) ?? []).map((node) => node.id));
  }
  return result;
}
