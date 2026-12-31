import type { ConversationNode, LayoutPosition, Pose, Region, SpaceMove } from '../../shared/types';
import { LEAF_ONLY, parentIds, structuralMove } from '../../shared/structureGuard.ts';
import { asideRoot } from '../graph/aside.ts';
import { ancestorPath, subtreeIds, type Point } from '../graph/layout.ts';

type Nodes = Record<string, ConversationNode>;

/** 左右两种视图共用归属和操作限制。 */
export function groupBySpace(nodes: Nodes) {
  const parents = parentIds(nodes);
  const onMap: Nodes = {};
  const parked: Nodes = {};
  const owners = new Map<string, string>();
  const sizes = new Map<string, number>();
  const heads: ConversationNode[] = [];
  const list = Object.values(nodes);
  if (!list.some(node => node.placement === 'independent')) return { onMap: nodes, parked, heads, owners, sizes, parents };
  const known = new Map<string, string | null>();
  for (const item of list) {
    const owner = asideRoot(nodes, item.id, known);
    if (owner) {
      parked[item.id] = item;
      owners.set(item.id, owner);
      sizes.set(owner, (sizes.get(owner) ?? 0) + 1);
      if (item.id === owner) heads.push(item);
    } else onMap[item.id] = item;
  }
  return { onMap, parked, heads, owners, sizes, parents };
}

export function pose(node: ConversationNode, positions: LayoutPosition[]): Pose {
  const at = positions.find(p => p.nodeId === node.id);
  return { placement: node.placement, parent: node.parentId, point: at ? { x: at.x, y: at.y } : null };
}

export function matches(a: Pose, b: Pose) {
  return a.parent === b.parent && a.placement === b.placement && a.point?.x === b.point?.x && a.point?.y === b.point?.y;
}

export function canDetach(child: ConversationNode) {
  return Boolean(child.parentId && !child.virtual && !child.lockedBy && !child.mergeId && !child.legacyUnanchored &&
    child.sources.some(link => link.sourceId === child.parentId && link.kind === 'lift' && !link.through));
}

/** “谁归到谁下面”不添加任何读对话的权限。原有分支的来源回答也不能挪走。 */
export function whyParent(nodes: Nodes, childId: string, parentId: string, parents = parentIds(nodes)) {
  const child = nodes[childId], parent = nodes[parentId];
  if (!child || !parent) return '节点已移走';
  if (parents.has(childId)) return LEAF_ONLY;
  if (child.parentId === parentId) return '已在这个节点下面';
  if (child.virtual || parent.virtual) return '请先确认待探索的方向';
  if (child.lockedBy || parent.lockedBy || child.mergeId) return '请保留融合来源';
  if (child.parentId && !canDetach(child)) return '保留原分支和来源回答';
  if (child.sources.some(link => link.sourceId === parentId)) return '已有来源联系';
  if (ancestorPath(nodes, parentId).some(node => node.id === childId)) return '层级不能形成循环';
  return '';
}

/** 回答分支的拖放只影响位置。调整层级必须由可改归属的起点发起。 */
export function fromAnswer(node?: Pick<ConversationNode, 'parentId' | 'sources'>) {
  return Boolean(node?.parentId && node.sources.some(s => s.sourceId === node.parentId && s.kind === 'branch'));
}

export const FIXED_BRANCH = '从回答分出的分支，层级固定';
export const PARKED_PARENT = '上层仍在自由区，不能连同上层一起移回。';
export function dragOrders(nodes: Nodes, id: string, target: string, parents = parentIds(nodes)) {
  if (fromAnswer(nodes[id])) return { above: FIXED_BRANCH, below: FIXED_BRANCH };
  return { above: whyParent(nodes, target, id, parents), below: whyParent(nodes, id, target, parents) };
}

export function entryAfter(nodes: Nodes, region: Region, change: SpaceMove) {
  const { nodeId, before, after } = change;
  if (before.parent === after.parent) return region.rootNodeId;
  if (change.restoreEntry) return nodeId;
  if (nodeId !== region.rootNodeId || !after.parent) return region.rootNodeId;
  return ancestorPath(nodes, after.parent)[0]?.id ?? region.rootNodeId;
}

export function movedNodes(nodes: Nodes, change: SpaceMove): Nodes {
  const { nodeId: id, before, after } = change;
  const node = nodes[id];
  if (!node || node.regionId !== change.regionId) return nodes;
  if (before.parent === after.parent) {
    return node.placement === after.placement ? nodes : { ...nodes, [id]: { ...node, placement: after.placement } };
  }
  const sources = node.sources.filter(link => !(link.sourceId === before.parent && link.kind === 'lift'));
  if (after.parent) sources.push({ sourceId: after.parent, kind: 'lift', through: null });
  const depth = after.parent ? (nodes[after.parent]?.depth ?? 0) + 1 : 0;
  const next = { ...nodes };
  for (const key of subtreeIds(nodes, id)) {
    next[key] = { ...nodes[key], depth: nodes[key].depth + depth - node.depth };
  }
  next[id] = { ...next[id], parentId: after.parent, sources };
  return next;
}

export function reverse(change: SpaceMove, entry: string): SpaceMove {
  const hierarchical = change.before.parent !== change.after.parent;
  return { ...change, before: change.after, after: change.before, expectedEntry: hierarchical ? entry : undefined,
    restoreEntry: hierarchical && change.nodeId === change.expectedEntry && change.before.parent === null };
}

export type MoveRecord =
  | { kind: 'move'; label: string; change: SpaceMove; entry: string }
  | { kind: 'adopt'; label: string; node: ConversationNode; origin: string | null }
  | { kind: 'return'; label: string; node: ConversationNode; at?: Point; capsule: ConversationNode };


/** 跨区域收纳只在原窗口的即时回执中允许撤销。切换到第三个区域不能撤销别处的操作。 */
export function latestMove(history: MoveRecord[], notice: MoveRecord | null, regionId?: string) {
  if (!regionId) return;
  if (notice?.kind === 'adopt' && notice.origin === regionId && history[history.length - 1] === notice) return notice;
  for (let i = history.length - 1; i >= 0; i--) {
    const item = history[i];
    if ((item.kind === 'move' ? item.change.regionId : item.node.regionId) === regionId) return item;
  }
}

export function canShift(nodes: Nodes, positions: LayoutPosition[], owner: Region, change: SpaceMove) {
  const node = nodes[change.nodeId];
  return owner.id === change.regionId && node?.regionId === owner.id && (node.adoptionVersion ?? null) === change.adoption
    && (!structuralMove(change) || !parentIds(nodes).has(change.nodeId))
    && matches(pose(node, positions), change.before) && (!change.expectedEntry || owner.rootNodeId === change.expectedEntry)
    && (!change.after.parent || nodes[change.after.parent]?.regionId === owner.id);
}
