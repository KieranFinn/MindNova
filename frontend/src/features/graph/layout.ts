import type { ConversationNode, LayoutPosition } from '../../shared/types';

export interface Point { x: number; y: number }
export interface Size { width: number; height: number }

export const NODE_SIZE: Size = { width: 168, height: 58 };
const GAP = { x: 26, y: 54 };
const STEP = { x: NODE_SIZE.width + GAP.x, y: NODE_SIZE.height + GAP.y };

/** 父节点在前、子节点按创建时间排的分组；父节点不在列表里的当作根。 */
function family(nodes: ConversationNode[]) {
  const known = new Set(nodes.map((node) => node.id));
  const children = new Map<string, ConversationNode[]>();
  const roots: ConversationNode[] = [];
  const ordered = [...nodes].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  for (const node of ordered) {
    if (node.parentId && known.has(node.parentId)) {
      children.set(node.parentId, [...(children.get(node.parentId) ?? []), node]);
    } else roots.push(node);
  }
  return { roots, children };
}

/**
 * 自上而下的整齐树：每个叶子占一列，父节点居中于自己的子节点。
 * 子树占用的列互不重叠，所以节点不会压在一起。
 */
export function treeLayout(nodes: ConversationNode[]): LayoutPosition[] {
  const { roots, children } = family(nodes);
  const result: LayoutPosition[] = [];
  let column = 0;
  const place = (node: ConversationNode, level: number): number => {
    const below = children.get(node.id) ?? [];
    const columns = below.map((child) => place(child, level + 1));
    const own = columns.length ? (columns[0] + columns[columns.length - 1]) / 2 : column++;
    result.push({ nodeId: node.id, x: own * STEP.x, y: level * STEP.y });
    return own;
  };
  roots.forEach((root) => place(root, 0));
  return result;
}

const overlaps = (a: Point, b: Point) =>
  Math.abs(a.x - b.x) < NODE_SIZE.width + 8 && Math.abs(a.y - b.y) < NODE_SIZE.height + 8;

/**
 * 每个节点最终画在哪：拖过的听用户的，没拖过的跟着父节点走，撞上了就往右让。
 * 所以新分支总是出现在它的来源下面，拖动父节点时还没摆过的子树也会一起移动。
 */
export function placeNodes(nodes: ConversationNode[], saved: LayoutPosition[]): Map<string, Point> {
  const ideal = new Map(treeLayout(nodes).map((item) => [item.nodeId, item]));
  const fixed = new Map(saved.map((item) => [item.nodeId, item]));
  const placed = new Map<string, Point>();
  for (const node of nodes) {
    const own = fixed.get(node.id);
    if (own) placed.set(node.id, { x: own.x, y: own.y });
  }
  const { roots, children } = family(nodes);
  const queue = [...roots];
  for (let node = queue.shift(); node; node = queue.shift()) {
    queue.push(...(children.get(node.id) ?? []));
    if (placed.has(node.id)) continue;
    const target = ideal.get(node.id)!;
    const parent = node.parentId ? placed.get(node.parentId) : undefined;
    const parentIdeal = node.parentId ? ideal.get(node.parentId) : undefined;
    const point = parent && parentIdeal
      ? { x: parent.x + target.x - parentIdeal.x, y: parent.y + target.y - parentIdeal.y }
      : { x: target.x, y: target.y };
    while ([...placed.values()].some((other) => overlaps(point, other))) point.x += STEP.x / 2;
    placed.set(node.id, point);
  }
  return placed;
}

/** 从根到当前节点的路径。坏数据里有环也会停下。 */
export function ancestorPath(nodes: Record<string, ConversationNode>, activeNodeId: string | null): ConversationNode[] {
  const result: ConversationNode[] = [];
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
