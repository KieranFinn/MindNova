import type { ContextEstimate, ContextTrace } from '../../shared/types';

export const amount = (tokens: number): string => Math.round(tokens).toLocaleString('en-US');

const named = (titles: string[]) => titles.map((title) => `「${title}」`).join('');

/** 把“小票”写成一句人话：这条回答生成时，模型看到了什么。以前的小票没记用量，就不提。 */
export function receiptText(trace: ContextTrace): string {
  const seen: string[] = [];
  if (trace.mergeIds?.length) seen.push('融合摘要');
  if (trace.ownMessages) seen.push(`本节点 ${trace.ownMessages} 条消息`);
  if (trace.inheritedMessages) seen.push(`来源路径 ${trace.inheritedMessages} 条消息`);
  if (trace.summarizedNodes.length) seen.push(`${named(trace.summarizedNodes)}${trace.audit ? '的原句摘录' : '较早内容的摘要'}`);
  if (trace.knowledgeIds.length) seen.push(`${trace.knowledgeIds.length} 条相关知识`);
  if (trace.studySeqs?.length) seen.push(`${trace.studySeqs.length} 条学习记录`);
  if (trace.figureId) seen.push('本轮指定的图示参数');
  if (trace.referenceIds?.length) seen.push(`${trace.referenceIds.length} 张手动参考卡`);
  return [
    seen.length ? `依据：${seen.join('、')}` : '依据：只有这个问题本身，没有带上文',
    trace.shortened?.length ? `${named(trace.shortened)}还有较早的内容放不下，没有全带上` : '',
    trace.used && trace.limit ? `估算用了 ${amount(trace.used)} / ${amount(trace.limit)}` : '',
  ].filter(Boolean).join('。');
}

/** 发出去之前的那一行：会带多少、要不要压缩、放不放得下。 */
export function describeLoad({ used, limit, missing, parts, audit }: ContextEstimate): string {
  if (missing && parts.some((part) => part.kind === 'reference')) {
    return `超出约 ${amount(missing)}。把问题写短些，或者少选几张参考卡`;
  }
  if (missing) return `放不下，超出约 ${amount(missing)}。把问题写短些，或者拆开问`;
  if (audit?.task === 'missing') return '未找到指定的轮次，这次没有附上历史原文';
  if (parts.every((part) => part.kind === 'question') && audit?.filteredTurns) {
    return audit.task === 'new' ? '识别为新话题，这一问不带上文' : '本次只带问题，历史材料已排除';
  }
  if (parts.every((part) => part.kind === 'question')) return '这一问只带问题本身，没有上文';
  const unwritten = parts.filter((part) => part.kind === 'summary' && !part.ready).length;
  const folded = parts.some((part) => part.kind === 'summary' || part.kind === 'left_out');
  const note = audit && folded ? (parts.some(p => p.kind === 'summary') ? '，部分上文仅带原句摘录' : '，部分上文未带入')
    : unwritten ? `，较早的先压成摘要，会多调用 ${unwritten} 次模型` : folded ? '，较早的用摘要' : '';
  const study = parts.find(part => part.kind === 'study')?.count;
  return `会带上约 ${amount(used)} / ${amount(limit)}${study ? ` · 参考 ${study} 条学习记录` : ''}${note}`;
}
