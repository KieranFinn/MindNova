import type { ContextEstimate, Message } from '../types';
import { ApiError, openStream, request } from './core';

export const getMessages = (nodeId: string) => request<Message[]>(`/nodes/${nodeId}/messages`);
/** 这一问会带上什么、约占多少。不调模型，也不写任何东西。 */
export const estimateContext = (nodeId: string, question: string, signal: AbortSignal) =>
  request<ContextEstimate>(`/nodes/${nodeId}/context/estimate`, 'POST', { question }, signal);

export async function sendMessage(
  nodeId: string,
  content: string,
  requestId: string,
  onDelta: (text: string) => void,
  signal: AbortSignal,
): Promise<void> {
  let completed = false;
  await openStream(
    `/nodes/${nodeId}/messages?stream=v2`,
    { body: JSON.stringify({ content, request_id: requestId }), signal },
    '发送失败',
    (event, payload) => {
      if (event === 'delta' && payload.text) onDelta(payload.text);
      if (event === 'done') completed = true;
    },
  );
  // 没收到 done 就不算完成，不能把半截回答当成完整的
  if (!completed) throw new ApiError('响应中断，未收到完成确认', 200, 'incomplete');
}
