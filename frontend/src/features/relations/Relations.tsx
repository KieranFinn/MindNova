import { useLayoutEffect, useRef, useState } from 'react';
import { dismissRelation, errorText, findRelations, getMessages } from '../../shared/api';
import { completeMessages } from '../../shared/completeMessages';
import { Rail } from '../../shared/Rail';
import { Hint } from '../../shared/Hint';
import { inertRef, useLeaving } from '../../shared/Linger';
import { Thinking } from '../../shared/Thinking';
import type { ConversationNode, EvidenceSpan, Proposal, RelationPreview, SearchOrder, SemanticRelation } from '../../shared/types';
import { Judge, Scores, SearchPicker } from './Discovery';
import { RelationEditor, type Editing, type Run } from './RelationEditor';
import { ComparePair, Library } from './RelationLibrary';
import { Proof } from './RelationProof';
import { evidenceSource } from './spans';
import type { Search } from './useRelations';

const FIRST = { focus: 3, region: 20 };
const pages = { found: '线索', kept: '已确认', ignored: '已忽略' };
type Page = keyof typeof pages;

export interface RelationsProps {
  search: Search;
  stale: boolean;
  nodes: Record<string, ConversationNode>;
  onFind: (focusId: string | null, order?: SearchOrder) => void;
  onVisit: (nodeId: string, messageId: string, quote: string, span?: EvidenceSpan) => void;
  onMerge: (fromId: string, toId: string) => void;
  why: (nodeId: string, otherId: string) => string;
  onClose: () => void;
  onChange: () => void;
}

export function Relations(props: RelationsProps) {
  const { search, nodes, onFind, onClose } = props;
  const { focusId, preview, error } = search;
  const focus = focusId ? nodes[focusId] : undefined;
  const leaving = useLeaving();
  return (
    <section ref={inertRef(leaving)} className={`relations ${leaving ? 'leaving' : ''}`} aria-label="寻找联系">
      <div className="section-heading">
        <span>{focus ? `和「${focus.title}」有关的` : '整个区域里有关的'}</span>
        <button className="icon-button" onClick={onClose} aria-label="关闭寻找联系">×</button>
      </div>
      {error ? (
        <div className="inline-error" role="alert"><span>{error}</span><button onClick={() => onFind(focusId, search.order)}>重试</button></div>
      ) : !preview ? <Thinking late label="正在比对原话…" /> : (
        <Panel key={preview.draftId} {...props} preview={preview} focus={focus} />
      )}
    </section>
  );
}

type PanelProps = RelationsProps & { preview: RelationPreview; focus?: ConversationNode };

function Panel(props: PanelProps) {
  const { search: { regionId, focusId, order }, focus, preview, onVisit, onChange, nodes, stale, onMerge, why } = props;
  const onFind = (id: string | null) => props.onFind(id, order);
  const [page, setPage] = useState<Page>('found');
  const [editing, setEditing] = useState<Editing | null>(null);
  const [waiting, setWaiting] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [changed, update] = useState(0);
  const [all, setAll] = useState(!focusId);
  const [hidden, setHidden] = useState<string[]>([]);
  const active = useRef<AbortController | null>(null);
  const busy = Boolean(waiting);
  const [choose, setChoose] = useState(false);
  const [more, setMore] = useState(false);
  const [windows, append] = useState([preview]);
  const items = windows.flatMap(({ draftId, items }) => items.map((item) => ({ draftId, item })))
    .filter(({ item }) => nodes[item.fromId] && nodes[item.toId] && !hidden.includes(item.id));
  const first = focus ? FIRST.focus : FIRST.region;
  const loaded = windows.reduce((n, part) => n + part.items.length, 0);
  const silent = focus && (focus.virtual || !focus.rounds);

  // 清单留在屏幕上做退场动画时已经关闭，不能让迟到的核对结果切换正在看的节点。
  const leaving = useLeaving();
  useLayoutEffect(() => () => active.current?.abort(), [leaving]);
  const run: Run = (label, work) => {
    if (active.current) return;
    const mine = new AbortController();
    active.current = mine;
    setError('');
    setNotice('');
    setWaiting(label);
    work(mine.signal).catch((e) => {
      if (!mine.signal.aborted) setError(errorText(e, '没有做成，请重试'));
    }).finally(() => {
      if (active.current === mine) {
        active.current = null;
        setWaiting('');
      }
    });
  };

  const edit = (value: Editing | null) => {
    setError('');
    setNotice('');
    setEditing(value);
  };
  const switchPage = (next: Page) => {
    edit(null);
    if (next === 'found' && changed) onFind(focusId);
    else setPage(next);
  };
  const done = (message: string) => {
    setNotice(message);
    update((count) => count + 1);
    onChange();
  };
  const saved = (value: SemanticRelation) => {
    // 允许指定其他节点。保存后要能看见刚才的判断。
    if (focusId && focusId !== value.fromId && focusId !== value.toId) setAll(true);
    done(value.status === 'review' ? '这组原话有两种不相容的判断，请复核。' : editing?.saved ? '已修改联系。' : '已保留联系，可在关系网中查看。');
    setEditing(null);
    setPage('kept');
  };
  const dismiss = (draftId: string, item: Proposal) => run('正在忽略这组原话…', async () => {
    await dismissRelation(regionId, { draftId, proposalId: item.id });
    setHidden((ids) => [...ids, item.id]);
    setNotice('已忽略这组原话，可在「已忽略」中恢复。');
    update((count) => count + 1);
  });
  const loadNext = () => run('正在比对下一页…', async (signal) => {
    const extra = await findRelations(regionId, focusId, signal, loaded, order);
    if (extra.revision !== preview.revision || extra.total !== preview.total) {
      throw new Error('列表有变化，请重新寻找联系。');
    }
    append((parts) => [...parts, extra]);
  });

  const verify: RelationsProps['onVisit'] = (nodeId, messageId, quote, span) => run('正在核对出处…', async (signal) => {
    const messages = completeMessages(await getMessages(nodeId, regionId, signal));
    if (signal.aborted) return;
    if (!evidenceSource(messages, nodeId, messageId, span)) throw new Error('原消息有变化，请重新核对出处。');
    onVisit(nodeId, messageId, quote, span);
  });
  const row = editing?.item;
  const library = { regionId, focusId, nodes, onVisit: verify, busy, run, onEdit: edit, onDone: done };
  return (
    <>
      {!editing && (
        <Rail className="relation-tabs" role="group" aria-label="联系列表">
          {(Object.keys(pages) as Page[]).map((key) => (
            <button key={key} disabled={busy} aria-pressed={page === key} onClick={() => switchPage(key)}>{pages[key]}</button>
          ))}
        </Rail>
      )}
      {waiting && <Thinking label={waiting} />}
      {error && (
        <div className="inline-error" role="alert">
          <span>{error}</span><button onClick={() => onFind(focusId)}>重新找</button>
        </div>
      )}
      <div className="relations-body" key={row ? JSON.stringify([regionId, row.id, row.fromId, row.toId]) : page}>
        {notice && <div className="notice-banner" role="status">{notice}</div>}
        {editing ? (
          !nodes[editing.item.fromId] || !nodes[editing.item.toId]
            ? <button className="text-button" onClick={() => onFind(null)}>节点已删除，重新找</button>
            : <RelationEditor {...library} editing={editing} onSaved={saved} onBack={() => switchPage(page)} />
        ) : page !== 'found' ? (
          <Library {...library} key={changed} ignored={page === 'ignored'} all={all} setAll={setAll} />
        ) : (
          <>
            <SearchPicker value={order} busy={busy} onChange={next => props.onFind(focusId, next)} />
            {Object.values(nodes).filter(n => !n.virtual && n.rounds > 0).length >= 2 && <>
              <button className="text-button" disabled={busy} aria-expanded={choose} onClick={() => setChoose(!choose)}>
                {choose ? '收起选择' : '指定两个节点'}
              </button>
              {choose && <ComparePair {...library} />}
            </>}
            {preview.note && <p className="notice-banner" role="status">{preview.note}</p>}
            {stale && (
              <div className="notice-banner">
                之后又聊了新内容。<button className="text-button" onClick={() => onFind(focusId)}>重新找</button>
              </div>
            )}
            {items.length > 0 ? (
              <>
                {order !== 'local' && !preview.note
                  ? <Hint id="relations.semantic" className="panel-description">本机向量只用来排序。打开比较依据，可以核对每个维度的原话。</Hint>
                  : <Hint id="relations.what" className="panel-description">两边的原话里有相同的说法，可能有关。点原话，就能跳到它在的地方。</Hint>}
                <ul className="relation-list">
                  {(more ? items : items.slice(0, first)).map(({ item, draftId }) => (
                    <Card key={item.id} {...library} item={item} draftId={draftId} paired={!focus} stale={stale}
                      onMerge={onMerge} why={why} onDismiss={() => dismiss(draftId, item)} />
                  ))}
                </ul>
                {!more && items.length > first ? (
                  <button className="text-button" onClick={() => setMore(true)}>再看 {items.length - first} 条</button>
                ) : loaded < preview.total && (
                  <button className="text-button" disabled={busy} onClick={loadNext}>继续查看 · 还有 {preview.total - loaded} 条</button>
                )}
              </>
            ) : (
              <div className="empty-panel">
                {silent ? '这个节点还没有完整的问答，没有原话可以比。'
                  : preview.coverage.eligible < 2 ? '聊过的节点还不到两个，没有可以比的。' : (
                    <>没有找到可靠的线索。{order === 'local' && <Hint id="relations.limits" inline>默认只查共同说法。已设置本机向量时，可换一种寻找方式。</Hint>}</>
                  )}
              </div>
            )}
            <p className="panel-description relations-coverage">{coverageText(preview.coverage, order !== 'local' && !preview.note)}</p>
            {focus && <button className="text-button" onClick={() => onFind(null)}>看整个区域</button>}
          </>
        )}
      </div>
    </>
  );
}

interface CardProps extends Pick<RelationsProps, 'nodes' | 'onVisit' | 'onMerge' | 'why' | 'stale'> {
  item: Proposal;
  draftId: string;
  regionId: string;
  paired: boolean;
  busy: boolean;
  onEdit: (editing: Editing) => void;
  onDismiss: () => void;
}

function Card({ item, draftId, regionId, nodes, paired, busy, stale, onEdit, onVisit, onMerge, why, onDismiss }: CardProps) {
  const [judging, setJudging] = useState(false);
  const reason = why(item.fromId, item.toId);
  return (
    <li className="relation-card">
      <h4>{paired && `${nodes[item.fromId].title} 和 `}{nodes[item.toId].title}</h4>
      <p>{item.reason}</p>
      <Proof {...{ item, nodes, onVisit }} />
      <Scores {...{ item, nodes, onVisit }} />
      <div className="relation-actions">
        <button className="text-button branch-button" disabled={busy || stale}
          onClick={() => onEdit({ item, ref: { draftId, proposalId: item.id } })}>标注联系</button>
        <button className="text-button" disabled={busy || stale} onClick={() => setJudging(true)}>判断类型</button>
        <button className="text-button" disabled={busy || Boolean(reason)} title={reason || undefined}
          onClick={() => onMerge(item.fromId, item.toId)}>融合这两个</button>
        <button className="text-button" disabled={busy || stale} onClick={onDismiss}>忽略本条</button>
      </div>
      {judging && <Judge {...{ regionId, draftId, item, stale, nodes, onEdit, onVisit }} onClose={() => setJudging(false)} />}
    </li>
  );
}

function coverageText({ eligible, unconfirmed, unanswered, connected }: RelationPreview['coverage'], vectors: boolean): string {
  const skipped = [unconfirmed && `${unconfirmed} 个还没确认`, unanswered && `${unanswered} 个还没有完整的问答`].filter(Boolean);
  return [
    `看过 ${eligible} 个聊过的节点。`,
    skipped.length > 0 && `没看的：${skipped.join('，')}。`,
    connected > 0 && `有 ${connected} 个本来就和它连着，没有再列。`,
    vectors ? '仅在本机计算向量，尚未判断关系类型。' : '全在本机比对，没有用到模型。',
  ].filter(Boolean).join('');
}
