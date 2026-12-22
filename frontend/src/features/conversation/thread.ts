import type { Message, StreamState } from '../../shared/types';

export interface ThreadItem {
  message: Message;
  /** 这条之后可以“重新生成”：提问没有得到完整回答，而且现在也没有正在生成。 */
  retryRequestId: string | null;
}

/**
 * 决定对话里画哪些消息。
 * - 本窗口正在生成的由流来画，这里不重复；别的窗口正在生成的，留一条“正在生成”；
 * - 停止或断开后，后端可能还没来得及存下半截回答，先用手里这份补上，内容不会突然消失；
 * - 没得到完整回答的提问给出重试入口，刷新页面之后也还在。
 */
export function threadItems(messages: Message[], stream?: StreamState): ThreadItem[] {
  const generating = stream?.status === 'generating';
  const visible = messages.filter((message) => {
    const ours = Boolean(stream) && message.role === 'assistant' && message.requestId === stream?.requestId;
    if (!ours) return true;
    return !generating && !(message.status === 'generating' && stream?.content);
  });

  if (stream?.status === 'error' && stream.content) {
    const saved = visible.some((message) => message.role === 'assistant' && message.requestId === stream.requestId);
    if (!saved) {
      const after = visible.findIndex((message) => message.requestId === stream.requestId) + 1;
      visible.splice(after || visible.length, 0, {
        id: `partial-${stream.requestId}`, nodeId: stream.nodeId, role: 'assistant', content: stream.content,
        createdAt: '', seq: 0, status: 'interrupted', requestId: stream.requestId, context: null,
      });
    }
  }

  const replies = new Map(visible
    .filter((message) => message.role === 'assistant' && message.requestId)
    .map((message) => [message.requestId, message]));
  return visible.map((message) => {
    const reply = replies.get(message.requestId);
    const unanswered = message.role === 'user' ? !reply : message.status === 'interrupted';
    const retryRequestId = !generating && message.requestId && unanswered ? message.requestId : null;
    return { message, retryRequestId };
  });
}
