import { useRead } from '../../shared/useRead';
import { studyRecord, type StudyRecord } from '../../shared/api/study';
import type { TimelineStep } from '../../shared/types';

export type Activity = { entry?: StudyRecord; error?: string };
export function useActivity(regionId: string, step: TimelineStep): Activity | undefined {
  const hidden = step.kind !== 'study' || step.data.activity === 'unavailable';
  const { data: entry, error } = useRead([regionId, step],
    signal => studyRecord(regionId, step.seq, signal), '这一刻的材料暂时无法读取。', hidden);
  if (step.kind !== 'study') return;
  return hidden ? { error: '当时的资料已撤回或删除。' } : { entry, error };
}

const assists: Record<string, string> = {
  none: '本次未使用题内提示', hint: '已看提示', revealed: '已看过答案', retry: '复练', unknown: '辅助情况未记录',
};

export function StudyDetail({ activity, onOpen, nodeId }: {
  activity?: Activity; onOpen?: (nodeId:string, messageId?:string) => void; nodeId:string;
}) {
  if (activity?.error) return <p role="status">{activity.error}</p>;
  if (!activity?.entry) return <p className="muted">正在读取当时的材料…</p>;
  const { evidence: e, messageId, kind, version } = activity.entry;
  const options = Array.isArray(e.options) && e.options.every(o => typeof o === 'string') ? e.options : [];
  return <>
    {typeof e.title === 'string' && <strong>{e.title}</strong>}
    {typeof e.concept === 'string' && <span className="status-badge">{e.concept}</span>}
    {typeof e.prompt === 'string' && <p>{e.prompt}</p>}
    {!!options.length && <div className="record-values">{options.map((opt, i) => <div key={i}
      data-mark={e.choice === i ? 'choice' : e.correct === i ? 'answer' : ''}>
      <span>{String.fromCharCode(65+i)} · {opt}</span>
      <strong>{e.choice === i && '当时选择 '}{i === e.correct && '参考答案'}</strong>
    </div>)}</div>}
    {typeof e.assistance === 'string' && <span className="muted">{assists[e.assistance] ?? assists.unknown}</span>}
    {Array.from(new Set([e.clue, e.explanation, e.answerWhy]))
      .map((v, i) => typeof v === 'string' && v ? <p key={i}>{v}</p> : null)}
    {kind.startsWith('studio.') && <>
      <strong>{String(e.look ?? '')}</strong><p>{String(e.why ?? '')}</p>
      {Array.isArray(e.fields) && e.fields.length>0 && <p>{e.fields.join(' · ')}</p>}
      {e.question && typeof e.question==='string' ? <p>{e.question}　当时选了「{String(e.chosen)}」 · {String(e.reason)}</p> : null}
    </>}
    {kind.startsWith('card.') && <>
      <span className="muted">知识卡 · 版本 {version}</span>
      {typeof e.before === 'string' && <details><summary>原来的表述</summary>{e.before}</details>}
      {typeof e.content === 'string' && <p>{e.content}</p>}
    </>}
    {onOpen && <button className="button secondary" onClick={() => onOpen(nodeId, messageId)}>回到这条回答</button>}
  </>;
}
