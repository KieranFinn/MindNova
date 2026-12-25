import type { ContextTrace } from '../../shared/types';

/** 把“小票”写成一句人话：这条回答生成时，模型看到了什么。 */
export function receiptText(trace: ContextTrace): string {
  const seen: string[] = [];
  if (trace.mergeIds?.length) seen.push('融合摘要');
  if (trace.ownMessages) seen.push(`本节点 ${trace.ownMessages} 条消息`);
  if (trace.inheritedMessages) seen.push(`来源路径 ${trace.inheritedMessages} 条消息`);
  if (trace.summarizedNodes.length) {
    seen.push(`${trace.summarizedNodes.map((title) => `「${title}」`).join('')}较早内容的摘要`);
  }
  if (trace.knowledgeIds.length) seen.push(`${trace.knowledgeIds.length} 条相关知识`);
  return seen.length ? `依据：${seen.join('、')}` : '依据：只有这个问题本身，没有带上文';
}
