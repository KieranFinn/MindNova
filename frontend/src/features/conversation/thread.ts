import type { Message, StreamState } from '../../shared/types';

/** 对话流中断只说明窗口没有收到回执。按原编号读回已经落盘的问答，不能借用上轮的回答。 */
export function checkReply(stream: StreamState, messages: Message[]): StreamState | null {
  const own = messages.filter(item => item.nodeId === stream.nodeId && item.requestId === stream.requestId);
  const question = own.find(item => item.role === 'user');
  const answer = own.find(item => item.role === 'assistant');
  if (question?.content === stream.prompt && answer?.status === 'completed') return null;
  // 停止与最后一次提交可能同时到达。未完成时保留原来的停止或业务错误提示。
  if (!stream.checkReply) return stream;
  if ((question && question.content !== stream.prompt) || (answer && !question)) {
    return { ...stream, retryable: false, error: '读到的提问与原请求不符，请重新打开对话核对。' };
  }
  if (answer?.status === 'generating') {
    return { ...stream, retryable: false, error: '连接中断，原回答还在生成。完成后会自动显示。' };
  }
  if (stream.checkReply === 'saved') {
    return { ...stream, retryable: false, error: '回答已经保存，请重新打开对话核对。' };
  }
  return {
    ...stream, retryable: true,
    error: question ? '这次回答没有完成，可以用原问题重试。' : '没有查到这次提问。可以用原编号重试。',
  };
}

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
    const checking = stream?.checkReply && stream.requestId === message.requestId;
    const retryRequestId = !generating && !checking && message.requestId && unanswered ? message.requestId : null;
    return { message, retryRequestId };
  });
}
