import { LazyDetails } from '../../shared/Fold';
import type { Reference, Unit } from '../../shared/api/insightReader';
import { replayEvidence, type Reader } from './useKnowledgeReader';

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

export function UnitDetails({ unit, reader }: { unit: Unit; reader: Reader }) {
  const heading = compact(unit.claim);
  return <LazyDetails className="unit-details" title={<>{heading}
    {unit.links.length > 0 && <span> · {unit.links.length} 份材料</span>}</>}>
    <UnitBody unit={unit} reader={reader} truncated={heading !== unit.claim} />
  </LazyDetails>;
}

/** 标题列表不查找证据。展开后再匹配当前可见的记录和练习材料。 */
function UnitBody({ unit, reader, truncated }: { unit: Unit; reader: Reader; truncated: boolean }) {
  const seen = reader.reading?.observations.find(o => o.evidence.some(a => unit.evidenceSeqs.includes(a.seq)));
  return <>
    {truncated && <p>{unit.claim}</p>}
    {unit.examples.map((example, i) => <p key={i}>{example}</p>)}
    <div className="unit-actions">
      {unit.sources.map((source, index) =>
        <button className="citation" key={source.messageId + index} title={source.quote}
          onClick={() => reader.navigate(source.nodeId, source.messageId)}>
          {index === 0 ? '回到原回答' : '来源 ' + (index + 1)}
        </button>)}
    </div>
    {unit.links.map(link => <LazyDetails className="unit-evidence" title={referenceLabel(link)}
      key={[link.practiceId, link.questionId, link.caseId, link.answerSeq, link.evidenceSeq].join('/')}>
      <ReferenceBody item={link} unit={unit} reader={reader} />
    </LazyDetails>)}
    {seen && <p><span className="unit-label">同一材料下的记录　</span>{seen.observed}</p>}
  </>;
}
