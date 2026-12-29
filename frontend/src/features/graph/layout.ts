import type { ConversationNode, LayoutPosition } from '../../shared/types';

/** 画图要用到的那几项。回放时的节点没有别的信息，也就不必编。 */
export type Topic = Pick<ConversationNode,
  'id' | 'parentId' | 'sources' | 'virtual' | 'abstractionReason'
  | 'title' | 'createdAt' | 'rounds' | 'lockedBy' | 'placement'> & { groupSize?: number; foldedCount?: number; researchCount?: number; predicted?: boolean };

/** 是抽象时归拢到它下面的，不是从它分出去的。 */
const liftedBy = (node: Topic, parentId: string) =>
  node.sources.some((source) => source.sourceId === parentId && source.kind === 'lift');

export interface Point { x: number; y: number }
export interface Size { width: number; height: number }

/** 节点、间隔和背景的点都落在 8 的格子上，排出来才对得齐。 */
export const NODE_SIZE: Size = { width: 168, height: 64 };
export const GAP = { x: 24, y: 48 };
export const STEP = { x: NODE_SIZE.width + GAP.x, y: NODE_SIZE.height + GAP.y };
export const THREE_COLUMN_WIDTH = 2 * STEP.x + NODE_SIZE.width;

/** 融合长出来的节点，排在两个来源下面，不和起点排成一排。来源都删掉了，就当普通的起点。 */
const mergedFrom = (node: Topic, known: { has: (id: string) => boolean }): string[] =>
  node.sources.filter((source) => source.kind === 'merge' && known.has(source.sourceId)).map((source) => source.sourceId);

/** 父节点在前、子节点按创建时间排的分组；父节点不在列表里的当作根。 */
export function family<T extends Topic>(nodes: T[], owners?: ReadonlyMap<string, string>) {
  const known = new Set(nodes.map((node) => node.id));
  const children = new Map<string, T[]>();
  const roots: T[] = [];
  let rootCount = 0;
  // 同一毫秒生成的候选沿用接口顺序，开始对话后也不换位。
  const ordered = [...nodes].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const node of ordered) {
    if (!node.parentId) rootCount++;
    if (node.parentId && known.has(node.parentId) && owners?.get(node.id) === owners?.get(node.parentId)) {
      const row = children.get(node.parentId);
      if (row) row.push(node);
      else children.set(node.parentId, [node]);
    } else roots.push(node);
  }
  return { roots, children, rootCount, ordered };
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

type Row<T> = { peers: Topic[]; values: T[] };

/** 先算子行，再把整行交给上层。长链也只占用数组，不让调用栈随深度增长。 */
function visitRows<T>(
  roots: Topic[], descendants: (node: Topic) => Topic[] | undefined,
  put: (node: Topic, row: Row<T>, below: Row<T> | undefined, depth: number) => T,
) {
  const stack: Row<T>[] = [{ peers: roots, values: [] }];
  let below: Row<T> | undefined;
  while (stack.length) {
    const row = stack[stack.length - 1];
    const node = row.peers[row.values.length];
    if (!node) {
      below = stack.pop();
      continue;
    }
    const children = below ? undefined : descendants(node);
    if (children?.length) {
      stack.push({ peers: children, values: [] });
      continue;
    }
    row.values.push(put(node, row, below, stack.length - 1));
    below = undefined;
  }
}

/** 上层居中于下级。新同级只占本行的空位，不必绕过相邻节点下方的整棵树。 */
function natural({ roots, merged, children }: ReturnType<typeof rows>) {
  const result: LayoutPosition[] = [];
  let next = 0;
  visitRows<number>([...roots, ...merged], node => children.get(node.id), (node, row, below, level) => {
    let column: number;
    if (below) column = (below.values[0] + below.values[below.values.length - 1]) / 2;
    else {
      // 一棵新子树从全图右边开始。本行接着排的叶子，只需避开左边的同级。
      const left = row.values[row.values.length - 1];
      column = left === undefined ? next : Math.ceil(left) + 1;
      next = Math.max(next, column + 1);
    }
    result.push({ nodeId: node.id, x: column * STEP.x, y: level * STEP.y });
    return column;
  });
  return result;
}

export const treeLayout = (nodes: Topic[]) => natural(rows(nodes));

const DX = NODE_SIZE.width + 8, DY = NODE_SIZE.height + 8;
const overlaps = (a: Point, b: Point) => Math.abs(a.x - b.x) < DX && Math.abs(a.y - b.y) < DY;

/** 只检查本格和八个邻格。格宽高等于最小间距，格内仍用原来的精确矩形判断。 */
export function nodeSlots() {
  const bands = new Map<number, Map<number, Point[]>>();
  const add = (point: Point) => {
    const y = Math.floor(point.y / DY), x = Math.floor(point.x / DX);
    let band = bands.get(y);
    if (!band) bands.set(y, band = new Map());
    const bucket = band.get(x);
    if (bucket) bucket.push(point);
    else band.set(x, [point]);
  };
  const occupied = (point: Point) => {
    const y = Math.floor(point.y / DY), x = Math.floor(point.x / DX);
    for (let i = -1; i <= 1; i++) {
      const band = bands.get(y + i);
      if (!band) continue;
      for (let j = -1; j <= 1; j++) {
        const bucket = band.get(x + j);
        if (bucket?.some(other => overlaps(point, other))) return true;
      }
    }
    return false;
  };
  return { add, occupied };
}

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
  const fixed = new Map(saved.map((item) => [item.nodeId, item]));
  const placed = new Map<string, Point>();
  for (const node of nodes) {
    const own = fixed.get(node.id);
    if (own) placed.set(node.id, { x: own.x, y: own.y });
  }
  if (placed.size === nodes.length) return placed;
  const structure = rows(nodes);
  const { roots, merged, children } = structure;
  const ideal = new Map(natural(structure).map(item => [item.nodeId, item]));
  const { add, occupied } = nodeSlots();
  placed.forEach(add);
  const save = (id: string, point: Point) => {
    placed.set(id, point);
    add(point);
    return point;
  };
  // 保留原来的一排起点，按它们的实际位置居中放上层。拖过的上层仍带着子树走。
  const prior = (node: Topic) => node.abstractionReason && !placed.has(node.id)
    ? children.get(node.id)?.filter(child => liftedBy(child, node.id)) : undefined;
  visitRows<Point>(roots, prior, (node, row, below) => {
    const own = placed.get(node.id);
    if (own) return own;
    const target = ideal.get(node.id)!;
    if (below) {
      const { peers, values } = below;
      // 整齐树已经为后来从回答分出的子树留了位置，只平移原起点被拖动的距离。
      const before = (ideal.get(peers[0].id)!.x + ideal.get(peers[peers.length - 1].id)!.x) / 2;
      let left = Infinity, right = -Infinity, top = Infinity;
      for (const { x, y } of values) {
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
      }
      const point = { x: target.x + (left + right) / 2 - before, y: top - STEP.y };
      while (occupied(point)) point.y -= STEP.y;
      return save(node.id, point);
    }
    const first = row.values[0];
    const dx = first ? first.x - ideal.get(row.peers[0].id)!.x : 0;
    const point = { x: target.x + dx, y: first?.y ?? 0 };
    while (occupied(point)) point.x += STEP.x / 2;
    return save(node.id, point);
  });
  arrangeBelow([...roots]);
  for (const node of merged) {
    if (!placed.has(node.id)) {
      // 来源可能是还没排到的另一个融合的后代，那就先按顺序放着，不影响别的
      const sources = mergedFrom(node, placed).map((id) => placed.get(id)!);
      for (const point of sources.length ? spotsBelow(sources) : [ideal.get(node.id)!]) {
        if (sources.length && occupied(point)) continue;
        save(node.id, { x: point.x, y: point.y });
        break;
      }
    }
    arrangeBelow([node]);
  }
  return placed;

  function arrangeBelow(queue: Topic[]) {
    for (const node of queue) {
      const below = children.get(node.id);
      if (below) for (const child of below) queue.push(child);
      if (placed.has(node.id)) continue;
      const target = ideal.get(node.id)!;
      const parent = node.parentId ? placed.get(node.parentId) : undefined;
      const parentIdeal = node.parentId ? ideal.get(node.parentId) : undefined;
      const point = parent && parentIdeal
        ? { x: parent.x + target.x - parentIdeal.x, y: parent.y + target.y - parentIdeal.y }
        : { x: target.x, y: target.y };
      while (occupied(point)) point.x += STEP.x / 2;
      save(node.id, point);
    }
  }
}

export interface Limits { left: number; right: number; top: number; bottom: number }

/** 离落点最近的可放矩形只会贴住某张卡片的一条边、边角或可视区边缘。
 * 按距目标的行距检查，每行合并相交的禁区。既不在拥挤时放弃，也不让取整压回别的卡片。 */
export function opening(wanted: Point, taken: Iterable<Point>, bounds?: Limits): Point | undefined {
  const { left, right, top, bottom } = bounds ?? { left: -Infinity, right: Infinity, top: -Infinity, bottom: Infinity };
  if (left > right || top > bottom) return;
  const x = Math.max(left, Math.min(right, wanted.x));
  const y = Math.max(top, Math.min(bottom, wanted.y));
  const points = [...taken].filter(p => p.x > left - DX && p.x < right + DX && p.y > top - DY && p.y < bottom + DY);
  if (!points.some(p => overlaps({ x, y }, p))) return { x, y };
  const rows = new Set([y]);
  for (const p of points) {
    if (p.y + DY <= bottom) rows.add(p.y + DY);
    if (p.y - DY >= top) rows.add(p.y - DY);
  }
  points.sort((a, b) => a.x - b.x);
  let best: Point | undefined;
  let cost = Infinity;
  for (const row of [...rows].sort((a, b) => Math.abs(a-y) - Math.abs(b-y))) {
    const dy = (row - wanted.y) ** 2;
    if (dy >= cost) break;
    let lo = left;
    const look = (hi: number) => {
      if (hi < lo) return;
      const at = Math.max(lo, Math.min(x, hi));
      const d = dy + (at - wanted.x) ** 2;
      if (d < cost) { best = { x: at, y: row }; cost = d; }
    };
    for (const p of points) {
      if (row <= p.y - DY || row >= p.y + DY) continue;
      look(Math.min(right, p.x - DX));
      lo = Math.max(lo, p.x + DX);
      if (lo > right) break;
    }
    look(right);
  }
  return best;
}

export function clearSpot(wanted: Point, taken: Iterable<Point>): Point {
  return opening(wanted, taken)!;
}

/** 从根到当前节点的路径。坏数据里有环也会停下。 */
export function ancestorPath<T extends Topic>(nodes: Record<string, T>, activeNodeId: string | null): T[] {
  const result: T[] = [];
  const seen = new Set<string>();
  let current = activeNodeId ? nodes[activeNodeId] : undefined;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    result.push(current);
    current = current.parentId ? nodes[current.parentId] : undefined;
  }
  return result.reverse();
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
