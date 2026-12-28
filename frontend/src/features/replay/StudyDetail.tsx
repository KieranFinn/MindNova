import { useRead } from '../../shared/useRead';
import { useMemo } from 'react';
import { studyRecord, type StudyRecord } from '../../shared/api/study';
import { ErrorBoundary } from '../../shared/ErrorBoundary';
import type { TimelineStep } from '../../shared/types';
import { Board } from '../interactive/Board';
import { startingState, validateSpec } from '../interactive/state';

export type Activity = { entry?: StudyRecord; error?: string };
export function useActivity(regionId: string, step: TimelineStep): Activity | undefined {
  const hidden = step.kind !== 'study' || step.data.activity === 'unavailable';
  const { data: entry, error } = useRead([regionId, step],
    signal => studyRecord(regionId, step.seq, signal), '这一刻的材料暂时无法读取。', hidden);
  if (step.kind !== 'study') return;
  return hidden ? { error: '当时的资料已撤回或删除。' } : { entry, error };
}

export function ArchiveBoard({ figure, pause }: {
  figure: NonNullable<StudyRecord['figure']>; pause: () => void;
}) {
  const copy = useMemo(() => {
    const spec = validateSpec(figure.spec);
    if (!spec) return;
    const raw = startingState(spec, figure.state);
    const focus = figure.focus;
    const state = focus !== undefined && Number.isInteger(focus) && focus >= 0 && focus < raw.tour.path.length
      ? startingState(spec, { ...raw, tour: { ...raw.tour, index: focus, mode: 'guide', elapsed: 0 } }) : raw;
    return { spec, state };
  }, [figure]);
  if (!copy) return <p>图解版本无法还原，请查看当时的文字与参数。</p>;
  return <section className="archive-board" onPointerDownCapture={pause} onKeyDownCapture={pause}>
    <ErrorBoundary fallback={<div className="muted">无法重现画面，仍可核对当时的记录。</div>}>
      <Board spec={copy.spec} state={copy.state} prepaint badge={<span>历史副本 · 版本 {figure.version}</span>} />
    </ErrorBoundary>
  </section>;
}

const assists: Record<string, string> = {
  none: '本次未使用题内提示', hint: '已看提示', revealed: '已看过答案', retry: '复练', unknown: '辅助情况未记录',
};

function parameters(e: Record<string, unknown>) {
  const baseline = e.baseline as Record<string, unknown> | undefined;
  const values = e.params as Record<string, unknown> | undefined;
  const after = values && typeof values === 'object' ? Object.entries(values) : [];
  const changes = Array.isArray(e.changes) ? e.changes : [];
  return <>
    {!!after.length && <div className="record-values">
      {after.map(([key, value]) => <div key={key}>
        <span>{key}</span>
        <strong>{changes.includes(key) && <>{String(baseline?.[key])} → </>}{String(value)}</strong>
      </div>)}
    </div>}
    {Array.isArray(e.outputs) && e.outputs.length > 0 && <>
      <div className="muted">当时记录的读数</div>
      <div className="record-values">{e.outputs.map((row, i) => row && <div key={i}>
        <span>{String(row.label)}</span><strong>{Number.isFinite(row.value) ? +row.value.toPrecision(7) : '—'} {String(row.unit ?? '')}</strong>
      </div>)}</div>
    </>}
  </>;
}
export function StudyDetail({ activity, onOpen, nodeId }: {
  activity?: Activity; onOpen?: (nodeId:string, messageId?:string) => void; nodeId:string;
}) {
  if (activity?.error) return <p role="status">{activity.error}</p>;
  if (!activity?.entry) return <p className="muted">正在读取当时的材料…</p>;
  const { evidence: e, messageId, figure, kind, version } = activity.entry;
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
    {Array.from(new Set([e.clue, e.explanation, e.answerWhy, e.caseClue, e.caseWhy, e.caseResult]))
      .map((v, i) => typeof v === 'string' && v ? <p key={i}>{v}</p> : null)}
    {kind.startsWith('figure.') && parameters(e)}
    {kind.startsWith('card.') && <>
      <span className="muted">知识卡 · 版本 {version}</span>
      {typeof e.before === 'string' && <details><summary>原来的表述</summary>{e.before}</details>}
      {typeof e.content === 'string' && <p>{e.content}</p>}
    </>}
    {figure === null && <p className="muted">当时的图解或案例版本不可用，已有文字仍可查看。</p>}
    {figure && <p className="muted">画面使用当时的结构和参数。此处试调只影响历史副本。</p>}
    {onOpen && <button className="button secondary" onClick={() => onOpen(nodeId, messageId)}>回到这条回答</button>}
  </>;
}
