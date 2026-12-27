import { useEffect, useRef, useState } from 'react';
import { errorText, getModelProfiles, judgeRelations, profileFor } from '../../shared/api';
import { Modal } from '../../shared/Modal';
import { localAddress } from '../../shared/profileTemplate';
import { Thinking } from '../../shared/Thinking';
import type { Dimension, Judgment, ModelProfiles, Proposal, SearchOrder } from '../../shared/types';
import type { Editing } from './RelationEditor';
import { Proof, type Comparison } from './RelationProof';
import { direction, relationLabels } from './kinds';

const names: Record<Dimension | 'cross', string> = { T: '主题', C: '概念', M: '机制', Q: '问题', K: '知识', cross: '互补' };
const score = (value?: number | null) => value == null ? '缺少依据' : value.toFixed(2);
const dimensions = Object.keys(names) as (Dimension | 'cross')[];

export function SearchPicker({ value, onChange, busy }: {
  value: SearchOrder; onChange: (order: SearchOrder) => void; busy: boolean;
}) {
  return <label className="relation-order">
    <span>寻找方式</span>
    <select aria-label="寻找方式" value={value} disabled={busy} onChange={e => onChange(e.target.value as SearchOrder)}>
      <option value="local">共同词句 · 默认</option>
      <optgroup label="本机向量 · 实验">
        <option value="general">综合联系</option>
        <option value="topic">相近主题</option>
        <option value="analogy">跨主题类比</option>
      </optgroup>
    </select>
  </label>;
}

export function Scores({ item, ...comparison }: Comparison & { item: Proposal }) {
  if (!item.dimensions) return null;
  return <details className="group-proof match-proof">
    <summary>比较依据 · 覆盖权重 {Math.round((item.coverageWeight ?? 0) * 100)}%</summary>
    <p>综合 {score(item.s)} · 主题 {score(item.sTopic)} · 类比 {score(item.x)}</p>
    {dimensions.map(key => {
      const evidence = item.sources?.[key];
      if (key === 'cross' && !evidence) return null;
      const title = names[key] + (key === 'cross' ? '' : ' · ' + (item.missing?.[key] ?? score(item.dimensions?.[key])));
      return evidence?.from.length ? <details key={key}>
        <summary>{title}</summary><Proof item={{ ...item, evidence }} {...comparison} />
      </details> : <p key={key}>{title}</p>;
    })}
  </details>;
}

interface Props extends Comparison {
  regionId: string;
  draftId: string;
  item: Proposal;
  stale: boolean;
  onEdit: (next: Editing) => void;
  onClose: () => void;
}

export function Judge({ regionId, draftId, item, stale, nodes, onEdit, onClose }: Props) {
  const [settings, setSettings] = useState<ModelProfiles>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Judgment>();
  const job = useRef<AbortController | null>(null);
  useEffect(() => {
    const mine = new AbortController();
    void getModelProfiles(mine.signal).then(data => { if (!mine.signal.aborted) setSettings(data); })
      .catch(e => { if (!mine.signal.aborted) setError(errorText(e, '无法读取模型设置')); });
    return () => { mine.abort(); job.current?.abort(); };
  }, []);
  const model = settings && profileFor(settings, 'relation');
  const enabled = model && model.provider !== 'fake' && model.ready && model.capabilities.includes('structured');
  const remote = model && !localAddress(model.baseUrl);
  const proofs = [...item.evidence.from, ...item.evidence.to];
  const decide = async () => {
    if (!settings || !model || job.current || stale || !enabled) return;
    const mine = new AbortController();
    job.current = mine;
    setBusy(true);
    setError('');
    try {
      const response = await judgeRelations(regionId, draftId, [item.id], model.id, settings.version, mine.signal);
      if (!mine.signal.aborted) setResult(response);
    } catch (error) {
      setError(mine.signal.aborted ? '已请求停止。若模型已经开始处理，仍可能产生费用。' : errorText(error, '未能判断这对联系'));
    } finally {
      setBusy(false);
      job.current = null;
    }
  };
  const row = result?.items.find(entry => entry.proposalId === item.id);
  return <Modal title={result ? '关系建议' : '判断联系类型'} busy={busy} onClose={onClose} wide>
    {!settings && !error && <Thinking label="正在核对模型…" />}
    {settings && (!enabled || !model ? <p role="status">
      当前没有可用于关系判断的结构化模型。可以手动标注，或在设置中为关系判断选择模型。
    </p> : !result && <p className={remote ? 'warning-banner' : 'notice-banner'}>
      只将下列 {proofs.length} 段原话交给{remote ? '远程' : '本机'}模型「{model.name} · {model.model}」。
      最多调用 1 次{remote && '，可能收费'}。判断后仍需你确认。
    </p>)}
    <div className="judge-quotes">{proofs.map((part, i) => <div key={i}>
      <b>{nodes[part.nodeId]?.title} · #{part.seq}</b><p>{part.quote}</p>
    </div>)}</div>
    {busy && <Thinking label="正在核对两端出处…" />}
    {result && !row?.relations.length && <p className="notice-banner" role="status">{row?.reason || '证据不足，未给出类型判断。'}</p>}
    {row?.relations.map(suggestion => {
      const { fromId, toId, proposalId, evidence, kind, reason } = suggestion;
      const next = { ...item, id: proposalId, fromId, toId, evidence, reason, method: 'model-v1' };
      return <article key={proposalId} className="judged-relation">
        <b>{relationLabels[kind]} · {nodes[fromId]?.title} {direction[kind] ? '→' : '与'} {nodes[toId]?.title}</b>
        <p>{reason}</p>
        {!!suggestion.mechanism && <p>对应机制 · {suggestion.mechanism}</p>}
        <button className="button secondary" disabled={stale} onClick={() => result && onEdit({
          item: next, ref: { draftId: result.draftId, proposalId }, suggestion,
        })}>核对并编辑{relationLabels[kind]}关系</button>
      </article>;
    })}
    {stale && <p className="warning-banner">节点已有新对话，请关闭后重新查找。</p>}
    {error && <div className="inline-error" role="alert">{error}</div>}
    <div className="modal-actions">
      {busy ? <button className="button secondary" onClick={() => job.current?.abort()}>停止</button> :
        <>
          <button className="button secondary" onClick={onClose}>返回线索</button>
          {!enabled && settings && <button className="button primary" disabled={stale}
            onClick={() => onEdit({ item, ref: { draftId, proposalId: item.id } })}>手动标注</button>}
          {!result && enabled && !error && <button className="button primary" disabled={stale}
            onClick={() => void decide()}>确认判断一次</button>}
        </>}
    </div>
  </Modal>;
}
