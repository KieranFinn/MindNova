import { useState } from 'react';
import { changeRelation, compareRelations, saveRelation } from '../../shared/api';
import { Hint } from '../../shared/Hint';
import type { ChosenEvidence, Interpretation, Proposal, ProposalRef, RelationKind, SemanticRelation } from '../../shared/types';
import { direction, kindChoices, relationLabels } from './kinds';
import { Picker, Proof, type Comparison } from './RelationProof';

export interface Editing {
  item: Proposal | SemanticRelation;
  ref?: ProposalRef;
  saved?: SemanticRelation;
  suggestion?: Partial<Interpretation>;
}

export type Run = (label: string, work: (signal: AbortSignal) => Promise<void>) => void;

interface EditorProps extends Comparison {
  regionId: string;
  editing: Editing;
  busy: boolean;
  run: Run;
  onBack: () => void;
  onSaved: (value: SemanticRelation) => void;
}

export function RelationEditor({ regionId, editing, busy, run, onBack, onSaved, ...comparison }: EditorProps) {
  const { nodes } = comparison;
  const { saved } = editing;
  const [{ item, ref }, setProof] = useState(editing);
  const [picking, setPicking] = useState(false);
  const initial = saved ?? editing.suggestion;
  const [kind, setKind] = useState<RelationKind | ''>(initial?.kind ?? '');
  const [reversed, reverse] = useState(initial?.fromId === item.toId);
  const [reason, setReason] = useState(initial?.reason ?? '');
  const [conditions, setConditions] = useState([initial?.fromCondition ?? '', initial?.toCondition ?? '']);
  const [mechanism, setMechanism] = useState(initial?.mechanism ?? '');
  const dir = kind && direction[kind];
  const [fromId, toId] = dir && reversed ? [item.toId, item.fromId] : [item.fromId, item.toId];
  const explainConditions = kind === 'causal' || kind === 'contradiction';
  const explainMechanism = kind === 'analogy' || kind === 'causal';
  const [fromCondition, toCondition] = conditions;
  const valid = kind && reason.trim() && (!explainConditions || fromCondition.trim())
    && (kind !== 'contradiction' || toCondition.trim()) && (!explainMechanism || mechanism.trim());

  const confirm = () => {
    if (!kind || !valid) return;
    const fields = { kind, fromId, toId, reason, fromCondition, toCondition, mechanism };
    run('正在保存联系…', async () => {
      if (saved) onSaved(await changeRelation(saved, fields, ref));
      else if (ref) onSaved(await saveRelation(regionId, ref, fields));
    });
  };
  const useMessages = (from: ChosenEvidence, to: ChosenEvidence) => run('正在核对原话…', async (signal) => {
    const result = await compareRelations(regionId, item.fromId, item.toId, signal, from, to);
    if (signal.aborted) return;
    const [choice] = result.items;
    setProof({ item: choice, ref: { draftId: result.draftId, proposalId: choice.id } });
    setPicking(false);
  });

  if (picking) {
    const back = () => setPicking(false);
    return (
      <div className="relation-form">
        <div className="relation-actions">
          <button className="text-button" disabled={busy} onClick={back}>← 返回</button>
        </div>
        <Picker regionId={regionId} item={item} titles={[nodes[item.fromId].title, nodes[item.toId].title]}
          onCancel={back} onUse={useMessages} busy={busy} />
      </div>
    );
  }
  return (
    <div className="relation-form">
      <div className="relation-actions">
        <button className="text-button" disabled={busy} onClick={onBack}>← 返回</button>
        <button className="small-button" disabled={busy} onClick={() => setPicking(true)}>更换原话</button>
      </div>
      <Proof item={item} {...comparison} />
      <label>联系类型
        <select autoFocus value={kind} disabled={busy} onChange={(event) => {
          const next = event.target.value as RelationKind;
          if (next !== kind) {
            setConditions(['', '']);
            setMechanism('');
          }
          setKind(next);
        }}>
          <option value="" disabled>请选择</option>
          {kindChoices.map((key) => <option key={key} value={key}>{relationLabels[key]}</option>)}
        </select>
      </label>
      {dir && (
        <div className="relation-direction">
          <div><small>{dir[0]}</small>{nodes[fromId].title}</div>
          <button className="small-button" disabled={busy} onClick={() => reverse(!reversed)}>交换方向</button>
          <div><small>{dir[1]}</small>{nodes[toId].title}</div>
        </div>
      )}
      {explainConditions && [fromId, toId].slice(0, kind === 'causal' ? 1 : 2).map((id, i) => (
        <label key={id}>{kind === 'causal' ? '因果成立的条件' : `「${nodes[id].title}」的适用条件`}
          <input value={conditions[i]} disabled={busy} maxLength={240} onChange={(event) =>
            setConditions(conditions.map((value, index) => index === i ? event.target.value : value))} />
        </label>
      ))}
      {explainMechanism && (
        <label>{kind === 'analogy' ? '两边对应的机制' : '作用机制'}
          <input value={mechanism} disabled={busy} maxLength={500} onChange={(event) => setMechanism(event.target.value)} />
        </label>
      )}
      <label>判断理由
        <textarea rows={2} maxLength={500} disabled={busy} value={reason} onChange={(event) => setReason(event.target.value)} />
      </label>
      <Hint id="relations.save" className="panel-description">联系显示在关系网里。两边的对话仍按原来的分支分别读取。</Hint>
      <div className="relation-actions">
        <button className="button primary" disabled={busy || !valid} onClick={confirm}>
          {saved ? '保存修改' : '保留联系'}
        </button>
        <button className="text-button" disabled={busy} onClick={onBack}>取消</button>
      </div>
    </div>
  );
}
