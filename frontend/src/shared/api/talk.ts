import type { ContextEstimate, FigureIntent, Message, ReferencePreview, SelectedReferences } from '../types';
import { selection } from '../studySelection';
import { readPracticeFocus } from '../../features/practice/sync';
import { ApiError, openStream, request } from './core';

export const getMessages = (nodeId: string, regionId?: string, signal?: AbortSignal) =>
  request<Message[]>(`/nodes/${nodeId}/messages${regionId ? `?regionId=${encodeURIComponent(regionId)}` : ''}`, 'GET', undefined, signal);
export const selectedReferences = (picked?: SelectedReferences) => (
  picked && { referenceDraftId: picked.referenceDraftId, selectedIds: picked.selectedIds }
);
export const previewReferences = (id: string, regionId: string, question: string, starting: boolean, signal: AbortSignal) =>
  request<ReferencePreview>(`/capsules/${id}/references/preview`, 'POST', { regionId, question, starting }, signal);
/** 这一问会带上什么、约占多少。不调模型，也不写任何东西。 */
export const estimateContext = (
  nodeId: string, question: string, signal: AbortSignal, picked?: SelectedReferences, starting?: boolean, requestId?: string, intent?: FigureIntent,
) => request<ContextEstimate>(`/nodes/${nodeId}/context/estimate`, 'POST', {
  question, ...selectedReferences(picked), starting, requestId, ...intent,
  practiceFocus: readPracticeFocus(nodeId), ...selection(nodeId),
}, signal);

export async function sendMessage(
  nodeId: string,
  content: string,
  requestId: string,
  onDelta: (text: string) => void,
  signal: AbortSignal,
  modelVersion: number,
  picked?: SelectedReferences,
  intent?: FigureIntent,
  inspirationToken?: string,
): Promise<void> {
  let completed = false;
  await openStream(
    `/nodes/${nodeId}/messages?stream=v2`,
    { body: JSON.stringify({ content, request_id: requestId, modelVersion, inspirationToken, ...selectedReferences(picked), ...intent,
      practiceFocus: readPracticeFocus(nodeId), ...selection(nodeId) }), signal },
    '发送失败',
    (event, payload) => {
      if (event === 'delta' && payload.text) onDelta(payload.text);
      if (event === 'done') completed = true;
    },
  );
  // 没收到 done 就不算完成，不能把半截回答当成完整的
  if (!completed) throw new ApiError('响应中断，未收到完成确认', 200, 'incomplete');
}
