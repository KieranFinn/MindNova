import type { ConversationNode } from '../../shared/types';
import '../../styles/knowledge-changes.css';
import { setObservation, correctObservation, type Observation } from '../../shared/api/insightReader';
import { useKnowledgeReader, replayEvidence, type Reader } from './useKnowledgeReader';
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
        correctObservation(reader.scope, item.token, rejected ? 'restore' : 'reject'))}>
        {rejected ? '恢复判断' : '判断不对'}
      </button>
    </div>
  </div>;
}

/** 学习事实和可撤回的判断独立读取。失去某一类材料时仍可回看另一类。 */
export function LearningRecords({ node, onNavigate }: { node: ConversationNode; onNavigate: Reader['navigate'] }) {
  const reader: Reader = { ...useKnowledgeReader(node), navigate: onNavigate };
  const { units, reading, note, error, busy, reload, loading, truncated } = reader;
  const observed = reading?.observations ?? [];
  const configure = (setting: 'enabled' | 'observe', value: boolean) =>
    void reader.change(() => setObservation(reader.scope, { [setting]: value }));
  const groupOlder = observed.length > 3;
  const record = (item: Observation) => <LazyDetails key={item.token} className="observation" title={<>
    <span className="unit-label">{item.rejected ? '已撤回判断' : states[item.state]}　</span>{item.topic}
  </>}><Detail item={item} reader={reader} /></LazyDetails>;
  return <section className="analysis-section knowledge-changes" aria-label="当前节点的学习记录">
    <div className="section-heading">
      <span className="change-topic">{node.title}</span>
      {!node.virtual && <button className="text-button" disabled={busy || loading} onClick={reload}
        aria-label="刷新学习记录">刷新</button>}
    </div>
    {(note || error) && <p className="muted" role="status">{error || note} 可刷新后重试。</p>}
    {loading && <p className="muted" role="status">正在读取记录…</p>}
    {!loading && !note && !observed.length && !units.length && <p className="muted">
      {node.virtual ? '开始对话后可在这里回看学习记录。' : '完成练习或图解实验后，可以在这里对照自己的判断。'}
    </p>}
    {observed.length > 0 && <div className="knowledge-recent">
      <span className="unit-label">我的记录</span>
      {(groupOlder ? observed.slice(0, 2) : observed).map(record)}
      {groupOlder && <LazyDetails title="更多记录">{() => observed.slice(2).map(record)}</LazyDetails>}
    </div>}
    {units.length > 0 && <div className="practice-references">
      <span className="unit-label">练习与实验 · {units.length}</span>
      {units.map(unit => <UnitDetails reader={reader} unit={unit} key={unit.id} />)}
    </div>}
    {truncated && <p className="muted">这里只列出近期可核对的资料，更早的尝试可通过回放查看。</p>}
    {reading && <details className="observation-settings">
      <summary>本区的学习提示</summary>
      <label><input type="checkbox" checked={reading.observe} disabled={busy}
        onChange={e => configure('observe', e.target.checked)} />在本机对照学习记录</label>
      <label><input type="checkbox" checked={reading.observe && reading.enabled} disabled={busy || !reading.observe}
        onChange={e => configure('enabled', e.target.checked)} />空闲时在灵感胶囊旁提示一个问题</label>
      <p className="muted">只看这条思路上的材料。关闭后保留原始记录，不改变对话发送范围。</p>
    </details>}
  </section>;
}
