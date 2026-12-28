import type { EvidenceSpan, Message } from '../../shared/types';

const MAX = 400;
export type Slice = { text: string; span: EvidenceSpan };

/** 从完整消息中挑原话。用码点计位置，与引擎一致，重复句子也有不同的起止点。 */
export function choices(message: { content: string; revision?: string }, preferred?: EvidenceSpan): Slice[] {
  const { content, revision } = message;
  if (!revision) return [];
  const units = Array.from(content);
  const visited = new Set<string>();
  const result: Slice[] = [];
  function keep(start: number, end: number) {
    while (start < end && !units[start].trim()) start++;
    while (start < end && !units[end - 1].trim()) end--;
    const key = start + '-' + end;
    if (start >= end || visited.has(key)) return;
    visited.add(key);
    result.push({ text: units.slice(start, end).join(''), span: { start, end, revision: message.revision! } });
  }
  if (preferred?.revision === revision && preferred.start >= 0 && preferred.end <= units.length
    && preferred.end - preferred.start <= MAX) keep(preferred.start, preferred.end);
  const start = units.findIndex(character => character.trim());
  if (start === -1) return [];
  keep(start, Math.min(start + MAX, units.length));
  let first = start;
  for (let index = first; index < units.length; index++) {
    const stop = /[。！？；!?\n]/u.test(units[index]) || (units[index] === '.' && !units[index + 1]?.trim());
    if (stop || index + 1 - first === MAX) {
      keep(first, index + 1);
      first = index + 1;
    }
  }
  keep(first, units.length);
  return result;
}

/** 关系线可摘整句、仅高亮其中一段。融合原文还要逐字核对区间。 */
export function evidenceSource(messages: Message[], nodeId: string, messageId: string, span?: EvidenceSpan, exact?: string) {
  const message = messages.find(item => item.nodeId === nodeId && item.id === messageId);
  if (!message || message.status !== 'completed' || !span?.revision || span.revision !== message.revision) return;
  const { start, end } = span;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= end) return;
  const units = Array.from(message.content);
  if (end > units.length || (exact !== undefined && exact !== units.slice(start, end).join(''))) return;
  return message;
}
