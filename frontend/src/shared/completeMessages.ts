import type { Message } from './types';

/** 新数据按请求编号配对。没有编号的旧数据只认紧挨着的一问一答。 */
export function completeMessages(messages: Message[]): Message[] {
  const complete = (item?: Message) => item?.status === 'completed' && item.content.trim();
  const visible = messages.filter((item) => item.role !== 'system');
  const replies = new Map(visible.filter((item) => item.role === 'assistant' && item.requestId && complete(item))
    .map((item) => [item.requestId, item]));
  const result: Message[] = [];
  visible.forEach((item, index) => {
    if (item.role !== 'user' || !complete(item)) return;
    const next = visible[index + 1];
    const answer = item.requestId ? replies.get(item.requestId)
      : next?.role === 'assistant' && !next.requestId && complete(next) ? next : undefined;
    if (answer) result.push(item, answer);
  });
  return result;
}
