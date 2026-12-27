import type { ConversationNode, Evidence, EvidenceSpan, Merge, MergeSection, Placement } from '../../shared/types';

/** 当前节点和融合的关系：正在写、由融合长出来、正作为来源被占着。 */
export type MergeSide =
  | { kind: 'writing'; count: number; onStop: () => void }
  | { kind: 'born'; merge?: Merge; aside: boolean; onVisit: (nodeId: string, messageId?: string, quote?: string, span?: EvidenceSpan) => void; onDissolve: () => void; onPlace: (to: Placement) => void }
  | { kind: 'held'; result?: ConversationNode; writing?: boolean; onOpen: (nodeId: string) => void; onRelease: () => void };

const DISSOLVE = '放开两个来源，让它们能继续聊。这个节点和后面聊的都留着';

/** 新节点的开头：从两段对话里挑出来的内容，每一段都点得回原话。 */
export function MergeCard({ merge, aside, onVisit, onDissolve, onPlace }: Omit<Extract<MergeSide, { kind: 'born' }>, 'kind' | 'merge'> & { merge: Merge }) {
  const titles = new Map(merge.sources.map((source) => [source.nodeId, source.title]));
  const cite = (quotes: Evidence[]) => quotes.length > 0 && (
    <span className="citations">
      {quotes.map((quote) => (
        <button className="citation" key={`${quote.messageId}-${quote.start}-${quote.end}`}
          onClick={() => onVisit(quote.nodeId, quote.messageId, quote.quote, { start: quote.start, end: quote.end, revision: quote.revision })}>
          {titles.get(quote.nodeId)} #{quote.seq} ↗
        </button>
      ))}
    </span>
  );
  const show = (section: MergeSection, i: number) => <li key={i}><p>{section.text}</p>{cite(section.quotes)}</li>;
  return (
    <section className="merge-card" aria-label="融合摘要">
      <h3>融合摘要</h3>
      {merge.question && <p className="merge-goal">{merge.question}</p>}
      <ul>{merge.sections.map(show)}</ul>
      {merge.disputes.length > 0 && <><h4>还没有定论</h4><ul>{merge.disputes.map(show)}</ul></>}
      <footer>
        <span>来自</span>
        {merge.sources.map((source) => (source.title === null ? <span key={source.nodeId}>已删除的来源</span> : (
          <button className="node-chip" key={source.nodeId} onClick={() => onVisit(source.nodeId)}>{source.title}</button>
        )))}
        {merge.sources.some((source) => source.title !== null) && (
          <button className="text-button" onClick={() => onPlace(aside ? 'main' : 'independent')}>{aside ? '来源放回图谱' : '来源放到独立区'}</button>
        )}
        {merge.active && <button className="text-button" title={DISSOLVE} onClick={onDissolve}>消解融合</button>}
      </footer>
    </section>
  );
}

/** 来源的底部：说明为什么不能聊，以及怎样恢复。 */
export function HeldBar({ result, writing, onOpen, onRelease }: Omit<Extract<MergeSide, { kind: 'held' }>, 'kind'>) {
  return (
    <div className="held-bar" role="status">
      <p>这段对话{writing ? '正在融合进' : '已经融合进'}{result ? <button className="text-button branch-button" onClick={() => onOpen(result.id)}>「{result.title}」</button> : '另一个节点'}，现在只能看。</p>
      <button className="button secondary" title={writing ? undefined : DISSOLVE} onClick={onRelease}>{writing ? '停止' : '消解融合'}</button>
    </div>
  );
}
