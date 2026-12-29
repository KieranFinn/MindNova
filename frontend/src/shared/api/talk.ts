import type { ContextEstimate, FigureIntent, Message, ReceiptExcerpt } from '../types';
import { selection } from '../studySelection';
import { readPracticeFocus } from '../../features/practice/sync';
import { ApiError, openStream, request } from './core';

export type MessageHit = {
  nodeId:string; messageId:string; regionId:string|null; regionName:string|null; title:string;
  seq:number; role:'user'|'assistant'; before:string; match:string; after:string; start:number; nodeCreatedAt:string;
};

export const searchMessages = (query:string, nodeId:string|null, regionId:string|null, offset:number, limit:number, signal:AbortSignal) =>
  request<{ items: MessageHit[]; more:boolean }>('/search/messages','POST',{ query,nodeId,regionId,offset,limit },signal);

export const getMessages = (nodeId: string, regionId?: string, signal?: AbortSignal) =>
  request<Message[]>(`/nodes/${nodeId}/messages${regionId ? `?regionId=${encodeURIComponent(regionId)}` : ''}`, 'GET', undefined, signal);
export const getReceipt = (nodeId: string, answerId: string, signal: AbortSignal) =>
  request<{entries: ReceiptExcerpt[]; unavailable: number}>(`/nodes/${nodeId}/messages/${answerId}/context`, 'GET', undefined, signal);
/** 这一问会带上什么、约占多少。不调模型，也不写任何东西。 */
export const estimateContext = (
  nodeId: string, question: string, signal: AbortSignal, intent?: FigureIntent, includePreview = false,
) => request<ContextEstimate>(`/nodes/${nodeId}/context/estimate`, 'POST', {
  question, ...intent, ...(includePreview && { includePreview }),
  practiceFocus: readPracticeFocus(nodeId), ...selection(nodeId),
}, signal);

export type ReviewBudget = {
  source:'local' | 'api'; localRevision?:string; window:number; memoryGb:number; idleSeconds:number;
  joinPrediction?: boolean;
  readAhead?: { chat:boolean; first:boolean; directions:boolean; capsule:boolean; limit:number | null };
};

export async function sendMessage(
  nodeId: string,
  content: string,
  requestId: string,
  onDelta: (text: string) => void,
  signal: AbortSignal,
  modelVersion: number,
  intent?: FigureIntent,
  inspirationToken?: string,
  nodeReview?: ReviewBudget,
): Promise<void> {
  let completed = false;
  await openStream(
    `/nodes/${nodeId}/messages?stream=v2`,
    { body: JSON.stringify({ content, request_id: requestId, modelVersion, inspirationToken, nodeReview, ...intent,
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
