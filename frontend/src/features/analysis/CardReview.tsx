import { useEffect, useState } from 'react';
import { proposedCards, type Proposal } from '../../shared/api/cards';
import { errorText } from '../../shared/api/core';
import type { KnowledgeCard } from '../../shared/types';
import { setObservation } from '../../shared/api/insightReader';
import type { Reader } from './useKnowledgeReader';
import { useStudyPolicy } from '../conversation/StudyDisclosure';

interface Props {
  nodeId: string;
  reader: Reader;
  rounds: number;
  cards: KnowledgeCard[];
  busy: boolean;
  filtered: boolean;
  onSource: (messageId: string) => void;
  onReview: (id: string, accept: boolean) => Promise<boolean>;
}

const operations = { CREATE: '新知识', ADD_BOUNDARY: '补充边界', ADD_EXAMPLE: '补充实例',
  EXTEND: '补充原卡', REFINE: '可能需要修订', CONFLICT: '待核对的分歧' };
const names = { new: '新知识', supplement: '补充', conflict: '可能有分歧', correction: '建议修正' };

/** 候选只取自本节点，不计入知识卡数量。关闭本区摘录后立即卸载待确认区。 */
export function CardReview(props: Props) {
  const { policy, busy, error, change } = useStudyPolicy(props.nodeId, props.reader.scope.regionId);
  const [confirm, setConfirm] = useState(false);
  const { reader } = props;
  const { reading } = reader;
  const configure = (setting: 'enabled' | 'observe', value: boolean) =>
    void reader.change(() => setObservation(reader.scope, { [setting]: value }), true);
  if (!policy && !reading) return null;
  return <aside className="card-review">
    <details className="observation-settings" onToggle={e => { if (!e.currentTarget.open) setConfirm(false); }}>
      <summary>本区的摘录与学习提示</summary>
      {policy && <>
        <label>
          <input type="checkbox" disabled={busy || props.busy} checked={policy.suggestCards}
            onChange={event => {
              if (event.target.checked) void change({ suggestCards: true });
              else setConfirm(true);
            }} />
          本区自动摘录新回答
        </label>
        {confirm && policy.suggestCards ? (
          <div className="card-tools">
            <span className="muted">关闭将清空本区全部待确认内容，保留已收录的卡片。</span>
            <button className="text-button" disabled={busy} onClick={() => setConfirm(false)}>取消</button>
            <button className="text-button error-text" disabled={busy || props.busy} onClick={() => {
              void change({ suggestCards: false }).then(() => setConfirm(false));
            }}>关闭并清空</button>
          </div>
        ) : <p className="muted">仅在本机提取，确认收录后才用于后续提问。</p>}
        {error && <p className="error-text" role="alert">{error}</p>}
      </>}
      {reading && <>
        <label><input type="checkbox" checked={reading.observe} disabled={reader.busy}
          onChange={e => configure('observe', e.target.checked)} />在本机对照学习记录</label>
        <label><input type="checkbox" checked={reading.observe && reading.enabled} disabled={reader.busy || !reading.observe}
          onChange={e => configure('enabled', e.target.checked)} />空闲时在灵感胶囊旁提示一个问题</label>
        <p className="muted">只看这条思路上的材料。关闭后保留原始记录，不改变对话发送范围。</p>
      </>}
    </details>
    {policy?.suggestCards && !props.filtered && <Pending {...props} busy={props.busy || busy || confirm} />}
  </aside>;
}

function Pending({ nodeId, rounds, reader, cards, busy, onSource, onReview }: Props) {
  const [list, setList] = useState<Proposal[]>([]);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    setReading(true);
    setError('');
    void proposedCards(nodeId, controller.signal).then(rows => {
      if (!controller.signal.aborted) setList(rows);
    }, cause => {
      if (controller.signal.aborted) return;
      setList([]);
      setError(errorText(cause, '暂时读不到待确认内容'));
    }).finally(() => { if (!controller.signal.aborted) setReading(false); });
    return () => controller.abort();
  }, [nodeId, rounds, reader.candidates]);

  const index = Math.max(0, list.findIndex(row => row.id === selected));
  const row = list[index];
  const target = row?.targetId && cards.find(card => card.id === row.targetId);
  const stale = row?.targetId && (!target || target.version !== row.targetVersion || target.locked);
  // 下一条可能出现在同一位置，双击只处理当前一条。
  const submit = async (accept: boolean, clicks: number) => {
    if (clicks > 1 || !row || busy || reading || (accept && stale)) return;
    const done = await onReview(row.id, accept);
    if (done) {
      setSelected(list[index + 1]?.id ?? list[index - 1]?.id ?? '');
      setList(current => current.filter(item => item.id !== row.id));
    }
  };
  if (!row && !error) return null;
  return <section className="pending-cards" aria-label="本节点待确认知识">
    <div className="card-tools" aria-busy={reading}>
      {row && <span className="muted" role="status">待确认 {index + 1} / {list.length}</span>}
      {list.length > 1 && <>
        <button className="text-button" aria-label="上一条候选" disabled={index === 0 || busy || reading}
          onClick={() => setSelected(list[index - 1].id)}>‹</button>
        <button className="text-button" aria-label="下一条候选" disabled={index + 1 === list.length || busy || reading}
          onClick={() => setSelected(list[index + 1].id)}>›</button>
      </>}
    </div>
    {error && <p className="error-text" role="alert">{error}，可刷新知识卡后重试。</p>}
    {row && <article key={row.id} className="proposed-card">
      <strong>{row.operation && operations[row.operation] || names[row.kind]}</strong>
      {row.reason && <p className="muted">{row.reason}</p>}
      <p className="card-content">{row.content}</p>
      {stale ? <p className="warning-banner">关联卡已更改、锁定或不可见，请刷新知识卡。</p> :
        target && <details open={row.kind === 'conflict' || row.kind === 'correction'}>
          <summary>对照原卡 · 第 {target.version} 版</summary>
          <p className="card-content">{target.content}</p>
        </details>}
      {!!row.targetId && !stale && <p className="muted">单独收录，原卡保持不变。</p>}
      <div className="card-tools">
        <button className="citation" onClick={() => onSource(row.messageId)}>看原回答 ↗</button>
        <button className="text-button" disabled={busy || reading} onClick={e => void submit(false, e.detail)}>忽略</button>
        <button className="button primary" disabled={busy || reading || !!stale}
          onClick={e => void submit(true, e.detail)}>{row.targetId ? '另存一张' : '收录'}</button>
      </div>
    </article>}
  </section>;
}
