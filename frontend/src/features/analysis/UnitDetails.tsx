import { useState } from 'react';
import { LazyDetails } from '../../shared/Fold';
import { setRelation, type Reference, type Relation, type Unit } from '../../shared/api/insightReader';
import { replayEvidence, type Reader } from './useKnowledgeReader';

const labels: Record<Relation, string> = {
  example: '为它补例', boundary: '补充它的边界', contrasts: '与它对照',
  supports: '支持它', depends: '以它为前提', shared: '引用同一规则',
};
const types = Object.keys(labels) as Relation[];
const statuses = { available: '图解', text: '题内解析', archived: '历史图解', missing: '原图暂不可用' };
function compact(text: string) {
  const letters = Array.from(text);
  return letters.length > 36 ? letters.slice(0, 35).join('') + '…' : text;
}

function referenceLabel(item: Reference) {
  return [item.group && '第 ' + item.group + ' 组', item.number ? '第 ' + item.number + ' 题' : '相关练习',
    item.round && item.round > 1 && '第 ' + item.round + ' 轮',
    statuses[item.status] + (item.figureVersion ? ' v' + item.figureVersion : ''),
    typeof item.caseStep === 'number' && '第 ' + (item.caseStep + 1) + ' 步'].filter(Boolean).join(' · ');
}

function ReferenceBody({ item, reader, unit }: { item: Reference; reader: Reader; unit: Unit }) {
  const { answerSeq, evidenceSeq } = item;
  const sameEvent = answerSeq === evidenceSeq && item.status !== 'text';
  const hasSource = unit.sources.some(s => s.nodeId === reader.scope.nodeId && s.messageId === item.messageId);
  const go = (seq: number) => replayEvidence(reader.scope.regionId, seq);
  const values = Object.entries(item.params ?? item.baseline ?? {});
  return <>
    {item.example && <p>{item.example}</p>}
    {item.association && <p className="muted">{item.association}</p>}
    {item.clue && <p>{item.clue}</p>}
    {item.why && <p>{item.why}</p>}
    {item.result && <p>{item.result}</p>}
    {!!values.length && <p className="muted">{values.map(([k, v]) => k + ' = ' + String(v)).join(' · ')}</p>}
    {!!item.outputs?.length && <p>{item.outputs.map(r => r.label + ' ' + r.value + (r.unit ?? '')).join(' · ')}</p>}
    {item.reason && item.status !== 'available' && <p className="muted">{item.reason}</p>}
    <div className="unit-actions">
      {!!answerSeq && <button className="citation" onClick={() => go(answerSeq)}>
        {sameEvent ? '回看作答与图解' : '看这次作答'}</button>}
      {!!evidenceSeq && item.status !== 'text' && !sameEvent && <button className="citation" onClick={() => go(evidenceSeq)}>
        {item.status === 'archived' ? '回看当时的图' : '回看案例'}</button>}
      {!hasSource && <button className="text-button" onClick={() => reader.navigate(reader.scope.nodeId, item.messageId)}>回到原回答</button>}
    </div>
  </>;
}

function RelationEditor({ unit, reader }: { unit: Unit; reader: Reader }) {
  const [target, setTarget] = useState('');
  const [kind, change] = useState<Relation>('example');
  const targets = reader.units.filter(u => u.id !== unit.id && u.cardIds.length > 0);
  const choice = targets.find(u => u.id === target);
  const editable = !unit.locked && !reader.readOnly && unit.nodeId === reader.scope.nodeId && !!unit.cardIds.length;
  const existing = unit.relations.some(r => r.type === kind && r.targetId === target);
  const update = async (other: Unit, type: Relation, remove: boolean) => {
    if (await reader.change(() => setRelation(reader.scope, unit, other, type, remove))) setTarget('');
  };
  return <>
    {unit.relations.map(edge => {
      const other = targets.find(t => t.id === edge.targetId && t.version === edge.targetVersion);
      if (!other) return null;
      return <div key={edge.targetId + '/' + edge.type} className="unit-evidence">
        <span className="muted">{edge.reason}</span>
        <p>{other.claim}</p>
        <div className="unit-actions">
          {other.sources[0] && <button className="citation" onClick={() =>
            reader.navigate(other.sources[0].nodeId, other.sources[0].messageId)}>看出处</button>}
          {editable && <button className="text-button" disabled={reader.busy}
            onClick={() => void update(other, edge.type, true)}>撤销关联</button>}
        </div>
      </div>;
    })}
    {editable && targets.length > 0 && <LazyDetails title="关联另一条知识">
      {() => <div className="unit-linker">
        <select aria-label="选择关联的知识" value={choice?.id ?? ''} onChange={e => setTarget(e.target.value)}>
          <option value="">请选择目标</option>
          {targets.map(other => <option key={other.id} value={other.id}>{compact(other.claim)}</option>)}
        </select>
        <div className="unit-actions">
          <select aria-label="本条知识如何关联目标" value={kind} onChange={e => change(e.target.value as Relation)}>
            {types.map(type => <option key={type} value={type}>{labels[type]}</option>)}
          </select>
          <button className="small-button" disabled={reader.busy || !choice || existing}
            onClick={() => choice && void update(choice, kind, false)}>{existing ? '已关联' : '关联'}</button>
        </div>
        {choice && <p className="muted">{choice.claim}</p>}
      </div>}
    </LazyDetails>}
  </>;
}

export function UnitDetails({ unit, reader, parts = false }: { unit: Unit; reader: Reader; parts?: boolean }) {
  const showClaim = parts || !unit.cardIds.length;
  const heading = showClaim ? compact(unit.claim) : [unit.kind, '出处与关联'].filter(Boolean).join(' · ');
  return <LazyDetails className="unit-details" title={<>{heading}
    {unit.links.length > 0 && <span> · {unit.links.length} 份材料</span>}</>}>
    <UnitBody unit={unit} reader={reader} showClaim={showClaim} />
  </LazyDetails>;
}

/** 标题列表不查找证据。展开后再匹配当前可见的记录和练习材料。 */
function UnitBody({ unit, reader, showClaim }: { unit: Unit; reader: Reader; showClaim: boolean }) {
  const rows = [['适用条件', unit.conditions], ['边界与对照', unit.boundaries], ['例子', unit.examples]] as const;
  const seen = reader.reading?.observations.find(o => o.evidence.some(a => unit.evidenceSeqs.includes(a.seq)));
  return <>
    {showClaim && <p>{unit.claim}</p>}
    <p className="muted">{unit.change}</p>
    {rows.map(([label, lines]) => lines.length > 0 && <div key={label}>
      <span className="unit-label">{label}</span>
      {lines.map((line, i) => <p key={i}>{line}</p>)}
    </div>)}
    <div className="unit-actions">
      {unit.sources.map((source, index) =>
        <button className="citation" key={source.messageId + index} title={source.quote}
          onClick={() => reader.navigate(source.nodeId, source.messageId)}>
          {index === 0 ? '回到原回答' : '来源 ' + (index + 1)}
          {source.cardVersion ? ' · 卡片 v' + source.cardVersion : ''}
        </button>)}
    </div>
    {unit.links.map(link => <LazyDetails className="unit-evidence" title={referenceLabel(link)}
      key={[link.practiceId, link.questionId, link.caseId, link.answerSeq, link.evidenceSeq].join('/')}>
      <ReferenceBody item={link} unit={unit} reader={reader} />
    </LazyDetails>)}
    {seen && <p><span className="unit-label">同一材料下的记录　</span>{seen.observed}</p>}
    {unit.cardIds.length > 0 && <RelationEditor reader={reader} unit={unit} />}
  </>;
}
