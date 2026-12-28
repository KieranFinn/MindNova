import { useRead } from '../../shared/useRead';
import { useMemo, useState } from 'react';
import { getMessages } from '../../shared/api';
import { completeMessages } from '../../shared/completeMessages';
import { Thinking } from '../../shared/Thinking';
import type { ChosenEvidence, Evidence, EvidencePair, Message, Proposal } from '../../shared/types';
import { excerpt } from './excerpt';
import type { RelationsProps } from './Relations';
import { choices } from './spans';

type Pair = EvidencePair | Proposal;
export type Comparison = Pick<RelationsProps, 'nodes' | 'onVisit'>;

export function Proof({ item, nodes, onVisit }: Pick<Comparison, 'onVisit'> & {
  item: Pair; nodes: Record<string, { title: string }>;
}) {
  const [more, setMore] = useState(false);
  const { from, to } = item.evidence;
  const words = 'words' in item ? item.words : [];
  const quote = (evidence: Evidence) => (
    <button className="relation-quote" onClick={() => onVisit(evidence.nodeId, evidence.messageId, evidence.quote,
      { start: evidence.start, end: evidence.end, revision: evidence.revision })}>
      <span>{nodes[evidence.nodeId]?.title} #{evidence.seq} ↗</span>
      <q>{excerpt(evidence.quote, words).map((piece, index) => (
        piece.hit ? <mark key={index}>{piece.text}</mark> : piece.text
      ))}</q>
    </button>
  );
  // 两边可能只有一边的原话还在。过期的原话绝不能跳到新版本的同一位置。
  const available = (entry: Evidence) => nodes[entry.nodeId] && entry.revision
    && (entry.nodeId === item.fromId || entry.nodeId === item.toId);
  if (!from.length || !to.length || !from.every(available) || !to.every(available)) {
    return <div className="warning-banner">原话有变化，请重新选择出处。</div>;
  }
  const rows = Math.max(from.length, to.length);
  return (
    <>
      {Array.from({ length: more ? rows : 1 }, (_, index) => (
        <div className="relation-pair" key={index}>
          {from[index] && quote(from[index])}
          {to[index] && quote(to[index])}
        </div>
      ))}
      {rows > 1 && (
        <button className="text-button" aria-expanded={more} onClick={() => setMore(!more)}>
          {more ? '收起原话' : rows === 2 ? '还有一处' : '展开更多原话'}
        </button>
      )}
    </>
  );
}

interface PickerProps {
  regionId: string;
  item: Pair;
  titles: string[];
  busy: boolean;
  onUse: (a: ChosenEvidence, b: ChosenEvidence) => void;
  onCancel: () => void;
}

/** 只列出成对的完整问答。实际的消息归属、范围、版本仍由引擎重新核对。 */
function options(messages: Message[]) {
  return completeMessages(messages).filter((item) => item.role === 'user'
    || !item.content.endsWith('这是离线演示的占位内容，不是大模型的回答。在「设置」里接入模型后，就能得到真正的回答。'))
    .map(({ id, seq, role, content, revision }) => ({
      id, content, revision, label: `#${seq} ${role === 'user' ? '问' : '答'} · ${Array.from(content).slice(0, 62).join('')}`,
    }));
}

export function Picker({ regionId, item, titles, busy, onUse, onCancel }: PickerProps) {
  const { data: lists = [], error } = useRead([regionId, item.fromId, item.toId], async signal => {
    const messages = await Promise.all([item.fromId, item.toId].map(id => getMessages(id, regionId, signal)));
    const valid = messages.map(options);
    if (valid.some(list => !list.length)) throw new Error('至少一端缺少完整问答，请先补充原话。');
    return valid;
  }, '没能读到原话');
  const [chosen, choose] = useState([item.evidence.from[0]?.messageId, item.evidence.to[0]?.messageId]);
  const [indexes, setIndexes] = useState([0, 0]);
  const candidates = useMemo(() => lists.map((items, index) => {
    const current = items.find(message => message.id === chosen[index]) ?? items[0];
    const prior = (index ? item.evidence.to : item.evidence.from)[0];
    const parts = choices(current, prior?.messageId === current.id && Array.from(prior.quote).length === prior.end - prior.start
      ? prior : undefined);
    return { items, messageId: current.id, parts };
  }), [lists, chosen, item]);
  const pair = candidates.map(({ messageId, parts }, index) => ({ messageId, span: parts[indexes[index]]?.span }));

  return (
    <div className="relation-form">
      {error ? <div className="inline-error" role="alert">{error}</div> : !lists.length ? (
        <Thinking label="正在读取原话…" />
      ) : candidates.map(({ items, messageId, parts }, index) => (
        <div className="relation-choices" key={index}>
          <label>
            {index === 0 ? '第一段原话' : '第二段原话'} · {titles[index]}
            <select autoFocus={!index} disabled={busy} value={messageId} onChange={(event) => {
              choose(chosen.map((id, i) => index === i ? event.target.value : id));
              setIndexes(indexes.map((value, i) => index === i ? 0 : value));
            }}>
              {items.map((m) => (
                <option value={m.id} key={m.id}>{m.label}</option>
              ))}
            </select>
          </label>
          {parts.length > 1 && (
            <label>
              {index === 0 ? '第一段引用范围' : '第二段引用范围'}
              <select value={indexes[index]} disabled={busy}
                onChange={(event) => setIndexes(indexes.map((value, i) => index === i ? Number(event.target.value) : value))}>
                {parts.map(({ span, text }, i) => (
                  <option value={i} key={i}>第 {span.start + 1}–{span.end} 字 · {Array.from(text).slice(0, 46).join('')}</option>
                ))}
              </select>
            </label>
          )}
          <blockquote tabIndex={0}>{parts[indexes[index]]?.text}</blockquote>
        </div>
      ))}
      <div className="relation-actions">
        <button className="small-button" disabled={busy || pair.length !== 2 || pair.some((choice) => !choice.span)}
          onClick={() => onUse(pair[0], pair[1])}>比较这两段</button>
        <button className="text-button" disabled={busy} onClick={onCancel}>取消更换</button>
      </div>
    </div>
  );
}
