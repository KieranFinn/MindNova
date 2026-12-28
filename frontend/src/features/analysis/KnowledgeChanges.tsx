import { correctObservation, type Observation } from '../../shared/api/insightReader';
import { replayEvidence, type Reader } from './useKnowledgeReader';
import { EvidenceLinks } from '../inspiration/EvidenceLinks';
import { LazyDetails } from '../../shared/Fold';
import { UnitDetails } from './UnitDetails';

const states = {
  unknown: '待验证', assisted: '有过提示或复练', contrast: '可对照', review: '先核对材料',
  resolved: '新的独立尝试', transfer: '换了情境',
};

function Detail({ item, reader }: { item: Observation; reader: Reader }) {
  const { followUp, rejected } = item;
  const replay = (seq: number) => replayEvidence(reader.scope.regionId, seq);
  const go = (messageId: string) => reader.navigate(reader.scope.nodeId, messageId);
  const refs = new Set([...item.evidence, ...item.counter].map(r => r.seq));
  const more = followUp?.evidence.filter(r => !refs.has(r.seq)) ?? [];
  return <div className="observation-body">
    <p>{item.observed}</p>
    <EvidenceLinks replay={replay} rows={item.evidence} />
    {item.counter.length > 0 && <>
      <span className="unit-label">还需对照</span>
      <EvidenceLinks rows={item.counter} replay={replay} />
    </>}
    {followUp && <div className="unit-evidence">
      <button className="citation" onClick={() => go(followUp.messageId)}>
        {followUp.edited ? '回到改写后的追问' : '回到灵感追问'} ↗
      </button>
      <p>{followUp.result}</p>
      {more.length > 0 && <EvidenceLinks rows={more} replay={replay} />}
    </div>}
    {item.inference && <p><span className="unit-label">暂时的判断　</span>{item.inference}</p>}
    {item.check && <p><span className="unit-label">下次可以试　</span>{item.check}</p>}
    <div className="unit-actions">
      <button className="text-button" onClick={() => go(item.messageId)}>看原回答</button>
      <button className="text-button" disabled={reader.busy} onClick={() => void reader.change(() =>
        correctObservation(reader.scope, item.token, rejected ? 'restore' : 'reject'), true)}>
        {rejected ? '恢复判断' : '判断不对'}
      </button>
    </div>
  </div>;
}

export function KnowledgeChanges({ reader, title, filtered }: { reader: Reader; title: string; filtered: boolean }) {
  const { units, reading, note, error } = reader;
  const observed = reading?.observations ?? [];
  const practice = units.filter(u => u.cardIds.length === 0);
  const groupOlder = observed.length > 3;
  const record = (item: Observation) => <LazyDetails key={item.token} className="observation" title={<>
    <span className="unit-label">{item.rejected ? '已撤回判断' : states[item.state]}　</span>{item.topic}
  </>}><Detail item={item} reader={reader} /></LazyDetails>;
  return <section className="knowledge-changes" aria-label="知识变化和我的记录">
    {!filtered && <>
      {(observed.length > 0 || practice.length > 0) &&
        <div className="change-topic">{title}</div>}
      {observed.length > 0 && <div className="knowledge-recent">
        <span className="unit-label">我的记录</span>
        {(groupOlder ? observed.slice(0, 2) : observed).map(record)}
        {groupOlder && <LazyDetails title="更多记录">{() => observed.slice(2).map(record)}</LazyDetails>}
      </div>}
      {practice.length > 0 && <LazyDetails className="practice-references" title={'练习中的材料 · ' + practice.length}>
        {() => practice.map(u => <UnitDetails reader={reader} unit={u} key={u.id} />)}
      </LazyDetails>}
      {reader.truncated && <p className="muted">这里列出近期可核对的资料。更早的尝试可通过回放查看。</p>}
    </>}
    {(note || error) && <p className="muted" role="status">{error || note} 可刷新知识卡后重试。</p>}
  </section>;
}
