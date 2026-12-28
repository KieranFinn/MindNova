import { useRead } from '../../shared/useRead';
import { useMemo, useRef, useState } from 'react';
import { errorText } from '../../shared/api/core';
import { readStream, withdraw, type Reading, type Stream } from '../../shared/api/research';
import { checked, project, stamp } from './records';
import type { View, Lock } from './Workspace';
import { Timeline } from './Timeline';
import { Lookup } from './Lookup';

interface Props extends Lock {
  item: Stream;
  view: View;
  change: (view: View) => void;
  onSeek: () => void;
  readOnly: boolean;
  removed: (syncWarning?: boolean) => void;
}

export function ResearchReader({ item, view, change, onSeek, readOnly, removed, writing, lock }: Props) {
  const [at, setAt] = useState('');
  const [turn, setTurn] = useState<number>();
  const [options, toggle] = useState(false);
  const [selected, choose] = useState('');
  const [available, setAvailable] = useState<string[]>([]);
  const [intent, write] = useState('');
  const [topic, pick] = useState('');
  const seek = (next: string, through?: number) => {
    onSeek();
    setAt(next);
    setTurn(through);
    choose('');
    pick('');
  };

  const { data: reading, error, retry } = useRead([item.id, at], async signal => {
    const data = checked(await readStream(item.id, at, signal), at);
    const { document: source } = data;
    if (!at && !signal.aborted) setAvailable(source.batches.map(batch => batch.batchId));
    return data;
  }, '读取失败，未显示其他时点的资料。');
  const source = reading?.document;
  const head = source?.batches[source.batches.length - 1]?.batchId;
  const original = useMemo(() => source && project(source), [source]);
  const windowed = useMemo(() => turn && source ? project(source, turn) : original, [source, original, turn]);
  const historic = Boolean(at || turn);
  const visit = (id: string) => { choose(id); change('timeline'); };

  if (!source || !reading || !original || !windowed) {
    return error ? <div className="inline-error" role="alert">
      <span>{error}</span>
      <button onClick={retry}>重试</button>
      {at && <button onClick={() => seek('')}>回到最新</button>}
    </div> : <p className="panel-state">正在读取这一时点的资料…</p>;
  }

  if (view === 'receipts') return <Receipts {...{ item, reading, readOnly, writing, lock, removed }}
    at={at} turn={turn} revisit={id => { seek(id); change('timeline'); }} latest={() => seek('')} />;

  return <>
    <div className="rs-small-range rs-row">
      <button className="small-button" type="button" aria-expanded={options} onClick={() => toggle(!options)}>
        {options ? '收起时点与主题 ↑' : '时点与主题 ↓'}
      </button>
      <span className="rs-caption">
        {at ? '截至 ' + at : '最新提交'} · {turn ? '第 ' + turn + ' 轮' : '全部轮次'} · {windowed.topics.get(topic) ?? '全部主题'}
      </span>
    </div>
    <div className="rs-ranges" data-expanded={options}>
      <label>接入截至
        <select value={at} onChange={event => seek(event.target.value)}>
          <option value="">最新提交</option>
          {available.map(id => <option key={id} value={id}>批次 {id}</option>)}
        </select>
      </label>
      <label>讨论截至
        <select value={turn ?? ''} onChange={event => seek(at, Number(event.target.value) || undefined)}>
          <option value="">全部轮次</option>
          {[...original.turns].map(([n, when]) => <option key={n} value={n}>第 {n} 轮 · {stamp(when)}</option>)}
        </select>
      </label>
      <label>主题
        <select value={topic} onChange={event => { pick(event.target.value); choose(''); }}>
          <option value="">全部主题</option>
          {[...windowed.topics].map(([id,name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
      {historic && <button type="button" className="small-button" onClick={() => seek('')}>回到最新</button>}
    </div>
    <div className="rs-row rs-caption">
      <span>{historic ? '历史范围' : '当前脉络'} · {windowed.rows.length} 条 · {windowed.links} 个关联</span>
      <span className="rs-range-note">接入批次 {head || '暂无'} · 时间按原讨论各轮开始计算</span>
      {historic && !options && <button type="button" className="small-button rs-reset" onClick={() => seek('')}>回到最新</button>}
    </div>
    {view === 'timeline' ?
      <Timeline key={JSON.stringify([head, turn, topic, selected])} data={windowed} topic={topic}
        selected={selected} release={() => choose('')} /> :
      <Lookup key={JSON.stringify([head, turn, topic])} stream={item.id} at={head}
        {...{ topic, turn, intent, write, visit }} />}
  </>;
}

interface ReceiptProps extends Lock {
  item: Stream;
  reading: Reading;
  at: string;
  turn?: number;
  readOnly: boolean;
  revisit: (id: string) => void;
  latest: () => void;
  removed: (syncWarning?: boolean) => void;
}
function Receipts({ item, reading, at, turn, revisit, latest, removed, readOnly, writing, lock }: ReceiptProps) {
  const [confirm, ask] = useState(false);
  const [error, report] = useState('');
  const running = useRef(false);
  const { document: content } = reading;
  const remove = async () => {
    if (writing || !confirm || at || turn || readOnly || running.current) return;
    running.current = true;
    lock(true); report('');
    try { const result = await withdraw(item.id, reading.revision); removed(result.syncWarning); }
    catch (cause) { report(errorText(cause, '未收到撤回确认，请刷新后核对。')); }
    finally { lock(false); running.current = false; ask(false); }
  };
  return <div className="rs-scroll">
    <div className="rs-notice">
      <strong>私有来源 · {content.streamId}</strong>
      <p>本机编号 {item.id} · 版本 {reading.revision}</p>
      <p>当前批次顺序由接入记录决定。下次接入同一来源时，选中这条脉络并衔接最新批次。</p>
      {turn && <p>凭据按整批提交统计，不按原讨论轮次拆分。</p>}
      {(at || turn) && <button className="small-button" onClick={latest}>{at ? '仅显示截至 ' + at + ' 的凭据 · ' : ''}查看最新</button>}
    </div>
    {[...reading.receipts].sort((a,b) => b.revision - a.revision).map(entry => <article className="rs-row-entry" key={entry.batchId}>
      <div className="rs-row">
        <strong>{entry.batchId} · 版本 {entry.revision}</strong>
        <button type="button" disabled={writing} className="small-button" onClick={() => revisit(entry.batchId)}>回到这次提交</button>
      </div>
      <p>{stamp(entry.appliedAt)} · 新增 {entry.accepted} 条 · 共 {entry.total} 条 · {entry.links} 个关联</p>
      <details><summary>查看回执编号</summary><code>{entry.receipt}</code></details>
    </article>)}
    {!at && !turn && !readOnly && <div className="rs-foot">
      {error && <p role="alert" className="inline-error">{error}</p>}
      {confirm ? <div role="group" aria-label="确认撤回" className="rs-confirm">
        <strong>撤回「{item.title}」的全部外部记录？</strong>
        <p>本机将移除这条脉络、连接及绑定节点专门保留的原文。普通对话保留。MTL 文件只能恢复其中收录的内容。已交给外部的副本无法收回。</p>
        <div className="rs-actions">
          <button disabled={writing} className="button secondary" onClick={() => ask(false)}>取消</button>
          <button disabled={writing} className="button danger-button" onClick={() => void remove()}>确认撤回整条脉络</button>
        </div>
      </div> : <button disabled={writing} type="button" className="text-button rs-danger" onClick={() => ask(true)}>撤回整条脉络</button>}
    </div>}
  </div>;
}
