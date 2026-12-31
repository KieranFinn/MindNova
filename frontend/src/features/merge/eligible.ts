import type { ConversationNode } from '../../shared/types';
import { LEAF_ONLY, parentIds } from '../../shared/structureGuard.ts';

type Nodes = Record<string, ConversationNode>;

/** 正在一次没有消解的融合里，不管是来源还是结果。 */
export const isMerging = (node: ConversationNode, nodes: Nodes): boolean =>
  Boolean(node.lockedBy) || Boolean(node.mergeId && Object.values(nodes).some((other) => other.lockedBy === node.mergeId));

/** 现在不能融合或延伸的原因；能就是空。后台还会再查一遍。 */
export function whyNot(node: ConversationNode | undefined, nodes: Nodes, generating: Set<string>, parents = parentIds(nodes)): string {
  if (!node) return '这个节点不在了';
  if (parents.has(node.id)) return LEAF_ONLY;
  if (node.virtual) return `「${node.title}」还没确认，先聊一轮`;
  if (generating.has(node.id)) return `「${node.title}」正在回答，等它说完`;
  if (isMerging(node, nodes)) return `「${node.title}」已经在一次融合里，先消解`;
  return node.rounds ? '' : `「${node.title}」还没聊过，没有内容`;
}
