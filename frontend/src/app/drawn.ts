import type { AbstractionPreview, ConversationNode, Region } from '../shared/types.ts';

/** 点下去就先画出来的样子，和后台将要建的一样；后台建好、下次再读时换成它的。 */

export type NodeMap = Record<string, ConversationNode>;

const now = () => new Date().toISOString();

export function newNode(id: string, regionId: string, title: string, more: Partial<ConversationNode> = {}): ConversationNode {
  return {
    id, regionId, title: title.trim(), parentId: null, sources: [], legacyUnanchored: false, virtual: false,
    suggestedQuestion: null, abstractionReason: null, depth: 0, createdAt: now(), lastActiveAt: null,
    rounds: 0, knowledgeCount: 0, ...more,
  };
}

export const newBranch = (id: string, parent: ConversationNode, answerId: string, title: string) =>
  newNode(id, parent.regionId, title, {
    parentId: parent.id, depth: parent.depth + 1, sources: [{ sourceId: parent.id, kind: 'branch', through: answerId }],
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
    result[id] = newNode(id, regionId, preview.siblings[index], { ...under, depth: 1, virtual: true });
  });
  return result;
}
