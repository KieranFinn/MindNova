import type { SpaceMove } from './types';

export const LEAF_ONLY = '请先处理子节点，再操作当前节点。';

/** 以全区的实际归属为准，包含折叠、暂存和待探索节点。引用、融合来源不算子节点。 */
export function parentIds(nodes: Record<string, { parentId: string | null }>) {
  const ids = new Set<string>();
  for (const node of Object.values(nodes)) if (node.parentId) ids.add(node.parentId);
  return ids;
}

export function structuralMove({ before, after }: SpaceMove) {
  return before.parent !== after.parent || before.placement !== after.placement;
}
