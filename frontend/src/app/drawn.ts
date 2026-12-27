import type { AbstractionPreview, ConversationNode, Region } from '../shared/types';

/** 点下去就先画出来的样子，和后台将要建的一样；后台建好、下次再读时换成它的。 */

export type NodeMap = Record<string, ConversationNode>;

const now = () => new Date().toISOString();

export function newNode(id: string, regionId: string, title: string, more: Partial<ConversationNode> = {}): ConversationNode {
  return {
    id, regionId, title: title.trim(), parentId: null, sources: [], legacyUnanchored: false, virtual: false,
    suggestedQuestion: null, abstractionReason: null, depth: 0, createdAt: now(), lastActiveAt: null,
    rounds: 0, knowledgeCount: 0, mergeId: null, lockedBy: null, placement: 'main', ...more,
  };
}

export const newBranch = (id: string, parent: ConversationNode, answerId: string, title: string) =>
  newNode(id, parent.regionId, title, {
    parentId: parent.id, depth: parent.depth + 1, sources: [{ sourceId: parent.id, kind: 'branch', through: answerId }],
  });

/** 延伸：从 parent 的回答分出去，另有一条线说明参考了谁。 */
export const newExtension = (id: string, parent: ConversationNode, answerId: string, title: string, referenceId: string) => {
  const child = newBranch(id, parent, answerId, title);
  return { ...child, sources: [...child.sources, { sourceId: referenceId, kind: 'related' as const, through: null }] };
};

/** 正在融合、还没有名字的新节点。 */
export const newMerged = (id: string, sources: ConversationNode[]) =>
  newNode(id, sources[0].regionId, sources.map((node) => node.title).join(' ＋ '), {
    sources: sources.map((node) => ({ sourceId: node.id, kind: 'merge', through: null })),
  });

export const newRegion = (id: string, rootNodeId: string, name: string): Region =>
  ({ id, rootNodeId, name: name.trim(), color: null, createdAt: now(), lastActiveAt: null });

/** 采用抽象：全部起点归到新的上层下面，旁边是建议的方向。 */
export function lifted(nodes: NodeMap, regionId: string, preview: AbstractionPreview): NodeMap {
  const [parentId, ...siblingIds] = preview.nodeIds;
  const under = { parentId, sources: [{ sourceId: parentId, kind: 'lift' as const, through: null }] };
  const result: NodeMap = {
    [parentId]: newNode(parentId, regionId, preview.parent ?? '', { abstractionReason: preview.reason }),
  };
  for (const node of Object.values(nodes)) {
    result[node.id] = node.parentId
      ? { ...node, depth: node.depth + 1 }
      : { ...node, ...under, sources: [...node.sources, ...under.sources], depth: 1 };
  }
  siblingIds.forEach((id, index) => {
    result[id] = newNode(id, regionId, preview.siblings[index], {
      ...under, depth: 1, virtual: true, suggestedQuestion: preview.siblingQuestions?.[index] ?? null,
    });
  });
  return result;
}

/** 抽象没存成，只撤销这次加的上层和候选。期间改过的名字、位置和其他节点保持原样。 */
export function undoLift(current: NodeMap, before: NodeMap, ids: string[]): NodeMap {
  const [parent] = ids;
  if (!current[parent]) return current;
  const added = new Set(ids);
  const next: NodeMap = {};
  for (const node of Object.values(current)) {
    if (added.has(node.id)) continue;
    if (node.parentId === parent) {
      next[node.id] = { ...node, parentId: null, depth: 0,
        sources: node.sources.filter(source => source.sourceId !== parent || source.kind !== 'lift') };
    } else if (before[node.id] && node.depth === before[node.id].depth + 1) {
      next[node.id] = { ...node, depth: node.depth - 1 };
    } else next[node.id] = node;
  }
  return next;
}
