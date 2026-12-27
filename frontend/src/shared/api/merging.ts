import { track } from '../pending';
import type { ConversationNode, Merge, MergePreview } from '../types';
import { paid, request } from './core';

/** 融合前挑内容：在本机摘录，不调模型。 */
export const previewMerge = (regionId: string, sourceIds: string[], signal: AbortSignal) =>
  request<MergePreview>(`/regions/${regionId}/merges/preview`, 'POST', { sourceIds, mode: 'local' }, signal);
/** 请模型来提炼要点，调用一次。 */
export const distillMerge = (
  regionId: string, sourceIds: string[], previousDraftId: string, recentTurns: number[], signal: AbortSignal,
) =>
  paid((requestId) => request<MergePreview>(`/regions/${regionId}/merges/preview`, 'POST', {
    sourceIds, mode: 'model', requestId, previousDraftId, recentTurns,
  }, signal), { signal });
export interface MergeOrder { id: string; nodeId: string; draftId: string; selectedIds: string[]; question: string }
/** 生成融合节点，调用一次模型。写摘要要好几秒，别的读取不用等它。 */
export const applyMerge = (regionId: string, order: MergeOrder, signal: AbortSignal) => track(
  paid(() => request<Merge>(`/regions/${regionId}/merges/apply`, 'POST', order, signal), {
    requestId: order.id, signal, again: () => getMerge(regionId, order.id),
  }), [], [order.nodeId], true,
);
export const getMerge = (regionId: string, mergeId: string) => request<Merge>(`/regions/${regionId}/merges/${mergeId}`);
export const dissolveMerge = (regionId: string, mergeId: string, touches: string[]) =>
  track(request<Merge>(`/regions/${regionId}/merges/${mergeId}/dissolve`, 'POST'), touches);
/** 延伸：从 target 的一条回答继续，另连一条线到参考的那个节点。 */
export const extendNode = ({ id, regionId, parentId, title }: ConversationNode, forkMessageId: string, sourceId: string) => track(
  request<ConversationNode>(`/regions/${regionId}/extensions`, 'POST', { id, sourceId, targetId: parentId, forkMessageId, title }), [regionId], [id],
);
