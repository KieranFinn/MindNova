import type { ConversationNode, Message } from '../../shared/types';
import type { Direction, Input } from '../../shared/api/intent';

export type { Direction, Forecast, Mode } from '../../shared/api/intent';

interface Binding {
  key: string;
  input: Omit<Input, 'mode'>;
}

export function viewKey(node: ConversationNode, modelVersion: number) {
  return JSON.stringify([node.regionId, node.id, node.adoptionVersion, node.parentId, node.sources, modelVersion]);
}

/** 输入建议与分支都不持有发送权。历史中缺少版本的回答不猜锚点。 */
export function bindAnswer(node: ConversationNode, answer: Message, modelVersion: number, selection?: string,
  embedded = false, occurrence = 0): Binding | undefined {
  const trace = answer.context;
  if (node.virtual || node.lockedBy || answer.nodeId !== node.id || answer.role !== 'assistant'
      || answer.status !== 'completed' || !answer.revision || answer.seq < 1
      || (!embedded && (trace?.studySeqs?.length || trace?.audit?.studyLinked))
      || trace?.referenceIds?.length || trace?.knowledgeIds?.length || trace?.mergeIds?.length
      || (selection !== undefined && !selection.trim())) return;
  const key = JSON.stringify([viewKey(node, modelVersion), answer.id, answer.revision, selection, occurrence]);
  return { key, input: {
    nodeId:node.id, messageId:answer.id, regionId:node.regionId, revision:answer.revision, modelVersion,
    adoptionVersion:node.adoptionVersion ?? null, selection, selectionOccurrence:occurrence || undefined,
  } };
}

const normalized = (title: string) => title.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

/** 只在本机对已有子节点排重，不给模型其他分支的资料。 */
export function visibleBranches<T extends Direction>(rows: T[], source: Pick<Input,'nodeId'|'regionId'|'messageId'>, nodes: ConversationNode[]) {
  const existing = new Set(nodes.filter(n => n.regionId === source.regionId && n.parentId === source.nodeId
    && !n.virtual)
    .map(n => normalized(n.title)));
  return rows.filter(row => !existing.has(normalized(row.title)));
}
