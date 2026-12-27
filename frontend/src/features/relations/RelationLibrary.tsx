import { useEffect, useState } from 'react';
import { compareRelations, errorText, listDismissals, listRelations, removeRelation, restoreRelation } from '../../shared/api';
import { Hint } from '../../shared/Hint';
import { Thinking } from '../../shared/Thinking';
import type { EvidencePair, SemanticRelation } from '../../shared/types';
import type { Editing, Run } from './RelationEditor';
import { Proof, type Comparison } from './RelationProof';
import { relationLabels, symmetric } from './kinds';

interface LibraryProps extends Comparison {
  regionId: string;
  focusId: string | null;
  busy: boolean;
  run: Run;
  onEdit: (value: Editing) => void;
  onDone: (message: string) => void;
}

export function Manual({ regionId, focusId, nodes, busy, run, onEdit }: LibraryProps) {
  const options = Object.values(nodes).filter((node) => !node.virtual && node.rounds > 0);
  const [first, setFirst] = useState(() => options.find((node) => node.id === focusId)?.id ?? options[0]?.id);
  const [second, setSecond] = useState(() => options.length === 2 ? options.find((n) => n.id !== first)?.id ?? '' : '');
  if (options.length < 2) return <div className="empty-panel">还需要两个有完整问答的正式节点。</div>;
  const compare = () => run('正在比对原话…', async (signal) => {
    const { draftId, items: [item] } = await compareRelations(regionId, first, second, signal);
    onEdit({ item, ref: { draftId, proposalId: item.id } });
  });
  return (
    <div className="relation-form">
      <Hint id="relations.manual" className="panel-description">选择两个节点，先看原话再判断。已经分过支的两个节点也可以比较。</Hint>
      <label>第一个节点
        <select autoFocus disabled={busy} value={first} onChange={(event) => {
          setFirst(event.target.value);
          if (event.target.value === second) setSecond(options.length === 2 ? first : '');
        }}>
          {options.map((node) => <option key={node.id} value={node.id}>{node.title}</option>)}
        </select>
      </label>
      <label>第二个节点
        <select disabled={busy} value={second} onChange={(event) => setSecond(event.target.value)}>
          <option value="" disabled>请选择</option>
          {options.filter((node) => node.id !== first).map((node) => <option key={node.id} value={node.id}>{node.title}</option>)}
        </select>
      </label>
      <button className="button secondary" disabled={busy || !nodes[first] || !nodes[second]} onClick={compare}>比较原话</button>
    </div>
  );
}

type Details = LibraryProps & { item: SemanticRelation };

function Saved({ item, busy, run, regionId, nodes, onEdit, onDone, onVisit }: Details) {
  const [confirm, setConfirm] = useState(false);
  const { fromId, toId, kind, status, fromCondition, toCondition, mechanism } = item;
  const a = nodes[fromId].title;
  const b = nodes[toId].title;
  const remove = () => run('正在撤下联系…', async () => {
    await removeRelation(item);
    onDone('已撤下这条联系，原来的分支和对话都还在。');
  });
  const compare = (again: boolean) => run('正在核对原话…', async (signal) => {
    const draft = await compareRelations(regionId, fromId, toId, signal);
    const [choice] = draft.items;
    onEdit({ item: choice, ref: { draftId: draft.draftId, proposalId: choice.id }, saved: again ? item : undefined });
  });
  return (
    <li className="relation-card">
      <h4><span>{relationLabels[kind]}</span>{a}{symmetric.has(kind) ? ' 和 ' : ' → '}{b}</h4>
      {status === 'review' && <div className="warning-banner">待复核 · 原话有变动或判断有分歧，暂不参与排图。</div>}
      <p>{item.reason}</p>
      {fromCondition && <p>{toCondition ? `「${a}」的条件` : '条件'} · {fromCondition}</p>}
      {toCondition && <p>「{b}」的条件 · {toCondition}</p>}
      {mechanism && <p>机制 · {mechanism}</p>}
      <Proof item={item} nodes={nodes} onVisit={onVisit} />
      {confirm ? (
        <>
          <div className="warning-banner">撤下这条联系？原来的分支、对话和其他联系都会保留。</div>
          <div className="relation-actions">
            <button className="text-button" disabled={busy} onClick={() => setConfirm(false)}>取消</button>
            <button className="text-button relation-danger" disabled={busy} onClick={remove}>确认撤下</button>
          </div>
        </>
      ) : (
        <div className="relation-actions">
          {status === 'review'
            ? <button className="small-button" disabled={busy} onClick={() => compare(true)}>复核原话</button>
            : <button className="small-button" disabled={busy} onClick={() => onEdit({ item, saved: item })}>修改联系</button>}
          <button className="text-button" disabled={busy} onClick={() => compare(false)}>再加一种</button>
          <button className="text-button" disabled={busy} onClick={() => setConfirm(true)}>撤下</button>
        </div>
      )}
    </li>
  );
}

export function Library({ ignored, all, setAll, ...props }: LibraryProps & {
  ignored: boolean; all: boolean; setAll: (value: boolean) => void;
}) {
  const { regionId, focusId, nodes, busy, run, onDone } = props;
  const [items, setItems] = useState<Array<EvidencePair | SemanticRelation> | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const loading = new AbortController();
    const load = ignored ? listDismissals : listRelations;
    load(regionId, loading.signal).then((data) => {
      if (!loading.signal.aborted) setItems(data);
    }).catch((e) => { if (!loading.signal.aborted) setError(errorText(e, '没有读到联系')); });
    return () => loading.abort();
  }, [regionId, ignored]);

  if (error) return <div className="inline-error" role="alert">{error}</div>;
  if (!items) return <Thinking label="正在读取联系…" />;
  const visible = items.filter(({ fromId, toId }) => nodes[fromId] && nodes[toId]
    && (all || fromId === focusId || toId === focusId));
  const restore = (id: string) => run('正在恢复…', async () => {
    await restoreRelation(regionId, id);
    onDone('已恢复。下次寻找联系时会再比较这组原话。');
  });
  return (
    <>
      {focusId && (
        <div className="relation-scope">
          <span>{all ? '整个区域' : '当前节点'} · {visible.length} 条</span>
          <button className="small-button" onClick={() => setAll(!all)}>{all ? '只看当前节点' : '看整个区域'}</button>
        </div>
      )}
      {!visible.length ? (
        <div className="empty-panel">{ignored ? '没有已忽略的线索。' : '这里还没有保留的联系。'}</div>
      ) : (
        <ul className="relation-list">
          {[...visible].reverse().map((item) => ('kind' in item
            ? <Saved key={item.id} {...props} item={item} />
            : (
              <li key={item.id} className="relation-card">
                <h4>{nodes[item.fromId].title} 和 {nodes[item.toId].title}</h4>
                <Proof item={item} nodes={nodes} onVisit={props.onVisit} />
                <button className="small-button" disabled={busy} onClick={() => restore(item.id)}>恢复线索</button>
              </li>
            )
          ))}
        </ul>
      )}
    </>
  );
}
