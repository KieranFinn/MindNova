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

interface ThreadItem {
  message: Message;
  issue?: StreamState;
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
    const issue = unanswered && stream?.status === 'error' && !stream.returned &&
      stream.requestId === message.requestId && stream.nodeId === message.nodeId ? stream : undefined;
    const retryRequestId = !generating && (!issue || issue.retryable) && message.requestId && unanswered ? message.requestId : null;
    return { message, retryRequestId, issue };
  });
}

export type ModelField = 'secret' | 'model';

interface Feedback {
  reason: string;
  field?: ModelField;
  action?: string;
}

/** 只在这一轮的最后一条消息下解释一次。明确拒绝不推测费用，收到片段时不再归为拒绝。 */
export function replyFeedback(message: Message, issue: StreamState | undefined, version?: number): Feedback {
  const audit = message.context?.audit;
  const code = audit?.errorCode ?? issue?.errorCode;
  const sentWith = audit?.modelVersion ?? issue?.modelVersion;
  const stopped = code === 'stopped';
  if (issue && !issue.retryable) return { reason: issue.error ?? '正在核对原请求。' };
  if (message.status === 'interrupted' || audit?.status === 'partial') {
    return { reason: (stopped ? '已停止生成。' : '只收到部分回答。') + '已生成的内容可能计费。' };
  }
  const repair = (reason: string, action: string, field: ModelField): Feedback =>
    version !== undefined && sentWith !== undefined && sentWith !== version
      ? { reason: '模型设置已更新。', action: '重试原请求' } : { reason, action, field };
  switch (code) {
    case 'llm_not_configured': return repair('还没有填写 API 密钥。', '填写密钥', 'secret');
    case 'llm_auth_failed': return repair('服务商拒绝了这把 API 密钥。', '检查密钥', 'secret');
    case 'llm_forbidden': return repair('当前账号没有访问这个模型的权限。', '检查权限', 'secret');
    case 'llm_model_not_found': return repair('当前接口找不到这个模型。', '检查模型设置', 'model');
    case 'llm_no_balance': return repair('模型账户余额不足。', '检查模型设置', 'model');
    case 'llm_unsupported': return repair('所选模型没有启用对话。', '检查模型设置', 'model');
    case 'llm_budget': return { reason: '输入超过了模型预算，未发送。' };
    case 'llm_bad_request': return { reason: '模型服务拒绝了这次请求。' };
    case 'llm_rate_limited': return { reason: '模型服务暂时限制了请求频率。' };
  }
  if (audit?.status === 'notSent') return { reason: '这个问题没有发给模型。' };
  if (audit?.status === 'rejected') return { reason: '模型服务拒绝了这次请求。' };
  if (audit?.status === 'unknown' || issue?.checkReply || code === 'llm_timeout' || code === 'llm_unreachable') {
    const prefix = stopped ? '已停止生成。' : issue?.checkReply && !audit ? '未查到完整回答。' : '';
    return { reason: prefix + '无法确认模型是否受理，重试可能再次计费。' };
  }
  return { reason: issue?.error ?? '这个问题还没有得到完整回答。' };
}
