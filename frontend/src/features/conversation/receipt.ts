import type { ContextEstimate, ContextTrace, Message } from '../../shared/types';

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
  ].filter(Boolean).join('。');
}

/** 数值始终对应下一问的正式输入预算，与上一轮响应时间分开。 */
export function previewLine({used, limit}: ContextEstimate) {
  return `${amount(used)} / ${amount(limit)}`;
}

export function scopeNotice({missing, parts, audit}: ContextEstimate) {
  if (missing) return `超出约 ${amount(missing)} token，无法发送`;
  if (audit?.task === 'missing') return '未找到指定轮次，未附上历史原文';
  if (audit?.filteredTurns && parts.every(p=>p.kind === 'question')) {
    return audit.task === 'new' ? '新话题，这一问不带上文' : '本次已排除历史材料';
  }
  const study = parts.find(p=>p.kind === 'study')?.count;
  return study ? `参考 ${study} 条学习记录` : '';
}

export function duration(ms?:number) {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return '';
  if (ms > 0 && ms < 1) return '<1 ms';
  return ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(2) + ' 秒';
}

/** 给人看的整轮用时，一位小数就够。新的一问还没答完，或者没有记录，就不显示。 */
export function answerTime(messages:Message[], nodeId:string) {
  const last = messages.filter(message => message.nodeId === nodeId).pop();
  if (last?.role !== 'assistant' || last.status !== 'completed') return '';
  const ms = lastTiming(messages,nodeId)?.audit.elapsedMs;
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return '';
  const seconds = Math.max(.1, Math.round(ms / 100) / 10);
  if (seconds < 60) return seconds.toFixed(1) + ' 秒';
  const whole = Math.round(ms / 1000);
  return Math.floor(whole / 60) + ' 分 ' + whole % 60 + ' 秒';
}

/** 用量条只读完成回执。明细也显示最近一次实际调用的中断或拒绝，未发送不计。 */
export function lastTiming(messages:Message[], nodeId:string, includeInterrupted=false) {
  for (let i=messages.length-1; i>=0; i--) {
    const message = messages[i];
    if (message.nodeId !== nodeId || message.status === 'generating') continue;
    const audit = message.context?.audit;
    // 没收到正文时，失败回执保存在本次用户问题上。
    const issue = includeInterrupted && audit?.chatCalls ? (
      audit.status === 'partial' ? '已中断' : audit.status === 'rejected' ? '已拒绝' :
      audit.status === 'unknown' ? '未确认完成' : ''
    ) : '';
    if (!issue && (message.role !== 'assistant' || message.status !== 'completed')) continue;
    if (!audit || (!issue && audit.status && audit.status !== 'completed')) return;
    const first = duration(audit.firstTokenMs), elapsed = duration(audit.elapsedMs);
    if (first || elapsed) return {first, elapsed, seq:message.seq, audit, issue};
    return;
  }
}
