import { useState } from 'react';
import { Hint } from '../../shared/Hint';
import { useLeaving } from '../../shared/Linger';
import { Thinking } from '../../shared/Thinking';
import type { ConversationNode, Evidence, Proposal, RelationPreview } from '../../shared/types';
import { excerpt } from './excerpt';
import type { Search } from './useRelations';

/** 先列这么多，剩下的点一下再看。 */
const FIRST = { focus: 3, region: 20 };

export interface RelationsProps {
  search: Search;
  stale: boolean;
  nodes: Record<string, ConversationNode>;
  onFind: (focusId: string | null) => void;
  onVisit: (nodeId: string, messageId: string, quote: string) => void;
  /** 把找到的两个放在一起，走融合的那一套。 */
  onMerge: (fromId: string, toId: string) => void;
  /** 现在不能融合的原因，能就是空。 */
  why: (nodeId: string, otherId: string) => string;
  onClose: () => void;
}

export function Relations({ search, stale, nodes, onFind, onVisit, onMerge, why, onClose }: RelationsProps) {
  const { focusId, preview, error } = search;
  const focus = focusId ? nodes[focusId] : undefined;
  return (
    <section className={`relations ${useLeaving() ? 'leaving' : ''}`} aria-label="寻找联系">
      <div className="section-heading">
        <span>{focus ? `和「${focus.title}」有关的` : '整个区域里有关的'}</span>
        <button className="icon-button" onClick={onClose} aria-label="关闭寻找联系">×</button>
      </div>
      {error ? (
        <div className="inline-error" role="alert"><span>{error}</span><button onClick={() => onFind(focusId)}>重试</button></div>
      ) : !preview ? <Thinking label="正在比对原话…" /> : (
        <Found key={`${focusId}${preview.revision}`} {...{ preview, focus, stale, nodes, onFind, onVisit, onMerge, why }} />
      )}
    </section>
  );
}

type FoundProps = Pick<RelationsProps, 'stale' | 'nodes' | 'onFind' | 'onVisit' | 'onMerge' | 'why'> & {
  preview: RelationPreview;
  focus?: ConversationNode;
};

function Found({ preview, focus, stale, nodes, onFind, onVisit, onMerge, why }: FoundProps) {
  const [all, setAll] = useState(false);
  // 找完之后又被删掉的，不再列
  const items = preview.items.filter((item) => nodes[item.fromId] && nodes[item.toId]);
  const first = focus ? FIRST.focus : FIRST.region;
  const silent = focus && (focus.virtual || !focus.rounds);
  return (
    <div className="relations-body">
      {stale && (
        <div className="notice-banner">
          之后又聊了新内容。<button className="text-button" onClick={() => onFind(focus?.id ?? null)}>重新找</button>
        </div>
      )}
      {items.length > 0 ? (
        <>
          <Hint id="relations.what" className="panel-description">两边的原话里有相同的说法，可能有关。点原话，就能跳到它在的地方。</Hint>
          <ul className="relation-list">
            {(all ? items : items.slice(0, first)).map((item) => (
              <Card key={item.id} item={item} nodes={nodes} paired={!focus} onVisit={onVisit} onMerge={onMerge} why={why} />
            ))}
          </ul>
          {!all && items.length > first && (
            <button className="text-button" onClick={() => setAll(true)}>再看 {items.length - first} 条</button>
          )}
        </>
      ) : (
        <div className="empty-panel">
          {silent ? '这个节点还没有完整的问答，没有原话可以比。'
            : preview.coverage.eligible < 2 ? '聊过的节点还不到两个，没有可以比的。' : (
              <>没有找到可靠的线索。<Hint id="relations.limits" inline>现在只认得出相同的说法，意思相近、用词不同的还找不到。</Hint></>
            )}
        </div>
      )}
      <p className="panel-description relations-coverage">{coverageText(preview.coverage)}</p>
      {focus && <button className="text-button" onClick={() => onFind(null)}>看整个区域</button>}
    </div>
  );
}

interface CardProps {
  item: Proposal;
  nodes: Record<string, ConversationNode>;
  /** 看整个区域时，两边都要写出名字。 */
  paired: boolean;
  onVisit: RelationsProps['onVisit'];
  onMerge: RelationsProps['onMerge'];
  why: RelationsProps['why'];
}

function Card({ item, nodes, paired, onVisit, onMerge, why }: CardProps) {
  const reason = why(item.fromId, item.toId);
  const [more, setMore] = useState(false);
  const { from, to } = item.evidence;
  const quote = (evidence: Evidence) => (
    <button className="relation-quote" onClick={() => onVisit(evidence.nodeId, evidence.messageId, evidence.quote)}>
      <span>{nodes[evidence.nodeId].title} #{evidence.seq} ↗</span>
      <q>{excerpt(evidence.quote, item.words).map((piece, index) => (
        piece.hit ? <mark key={index}>{piece.text}</mark> : piece.text
      ))}</q>
    </button>
  );
  return (
    <li className="relation-card">
      <h4>{paired && `${nodes[item.fromId].title} 和 `}{nodes[item.toId].title}</h4>
      <p>{item.reason}</p>
      {from.slice(0, more ? 2 : 1).map((evidence, index) => (
        <div className="relation-pair" key={evidence.messageId + evidence.start}>{quote(evidence)}{quote(to[index])}</div>
      ))}
      {from.length > 1 && !more && <button className="text-button" onClick={() => setMore(true)}>还有一处</button>}
      <button className="text-button branch-button" disabled={Boolean(reason)} title={reason || undefined} onClick={() => onMerge(item.fromId, item.toId)}>融合这两个</button>
    </li>
  );
}

function coverageText({ eligible, unconfirmed, unanswered, connected }: RelationPreview['coverage']): string {
  const skipped = [unconfirmed && `${unconfirmed} 个还没确认`, unanswered && `${unanswered} 个还没有完整的问答`].filter(Boolean);
  return [
    `看过 ${eligible} 个聊过的节点。`,
    skipped.length > 0 && `没看的：${skipped.join('，')}。`,
    connected > 0 && `有 ${connected} 个本来就和它连着，没有再列。`,
    '全在本机比对，没有用到模型。',
  ].filter(Boolean).join('');
}
