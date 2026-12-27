import { useEffect, useState } from 'react';
import { errorText, previewTree, type ViewEdit } from '../../shared/api';
import { Hint } from '../../shared/Hint';
import { Modal } from '../../shared/Modal';
import { Thinking } from '../../shared/Thinking';
import type { SavedView, TreeDraft } from '../../shared/types';
import type { Topic } from '../graph/layout';

export interface EditProps {
  regionId: string;
  nodes: Record<string, Topic>;
  state: SavedView;
  busy: boolean;
  error: string;
  onSave: (change: ViewEdit) => void;
  onClose: () => void;
}

function Actions({ busy, label, unavailable, error, onSave, onClose }: Pick<EditProps, 'busy' | 'error' | 'onClose'> & {
  label: string; unavailable?: boolean; onSave: () => void;
}) {
  return <>
    {error && <div role="alert" className="inline-error">{error}</div>}
    <div className="modal-actions">
      <button className="button secondary" disabled={busy} onClick={onClose}>取消</button>
      <button className="button primary" disabled={busy || unavailable} aria-busy={busy} onClick={onSave}>{label}</button>
    </div>
  </>;
}

export function Parents({ regionId, nodes, state, busy, error, onSave, onClose }: EditProps) {
  const [vectors, setVectors] = useState(false);
  const [pins, setPins] = useState(state.pinned);
  const [draft, setDraft] = useState<TreeDraft>();
  const [problem, setProblem] = useState('');
  useEffect(() => {
    const stop = new AbortController();
    setProblem('');
    void previewTree(regionId, pins, stop.signal, vectors).then(value => {
      if (stop.signal.aborted) return;
      if (value.version !== state.version) setProblem('另一个窗口修改了这张图。请关闭后刷新。');
      else setDraft(value);
    }).catch(reason => { if (!stop.signal.aborted) setProblem(errorText(reason, '没有生成分类树')); });
    return () => stop.abort();
  }, [regionId, state.version, pins, vectors]);

  const edges = [...(draft?.primaryEdges ?? []), ...(draft?.secondaryEdges ?? [])];
  const children = [...new Set(edges.map(item => item.child))];
  return <Modal title="预览分类树" onClose={onClose} busy={busy} wide>
    <Hint id="graph.treePreview">只从保留的包含关系中选择上位主题。可固定某一个，也可以让它独立显示。原来的对话和分支不变。</Hint>
    <label className="view-member">
      <input type="checkbox" checked={vectors} disabled={busy}
        onChange={e => { setDraft(undefined); setVectors(e.target.checked); }} />使用本机向量辅助选父
    </label>
    {draft?.note && <p className="muted" role="status">{draft.note}</p>}
    {!draft && !problem && <Thinking label="正在核对包含关系…" />}
    {draft && <>
      <p className="notice-banner">{draft.primaryEdges.length} 条主线 · {draft.roots.length} 个独立主题 · {draft.secondaryEdges.length} 条其他包含关系</p>
      {!edges.length && <p>还没有可用的包含关系。先在「寻找联系」里选出上位概念和下位概念。</p>}
      <div className="view-choices">
        {children.map(child => {
          const best = draft.primaryEdges.find(edge => edge.child === child);
          const options = edges.filter(edge => edge.child === child);
          const value = child in pins ? pins[child] ?? 'root' : '';
          return <label className="view-parent" key={child}>
            <strong>{nodes[child]?.title}</strong>
            <select aria-label={`${nodes[child]?.title}的上位主题`} value={value} disabled={busy}
              onChange={e => {
                const choice = e.target.value;
                const next = { ...pins };
                if (!choice) delete next[child];
                else next[child] = choice === 'root' ? null : choice;
                setDraft(undefined);
                setPins(next);
              }}>
              <option value="">自动{!value && best ? ` · ${nodes[best.parent]?.title}` : ''}</option>
              <option value="root">独立成根</option>
              {options.map(edge => <option key={edge.id} value={edge.parent}>固定为 {nodes[edge.parent]?.title}</option>)}
            </select>
            <small>{best ? `${best.direct ? '直接' : '间接'}包含 · 层级分 ${best.score.toFixed(2)}${best.similarity == null ? ' · 未使用向量' : ''}` : '独立主题'}</small>
          </label>;
        })}
      </div>
    </>}
    {Object.keys(pins).length > 0 && <button className="text-button" onClick={() => { setPins({}); setDraft(undefined); }}>恢复自动选择</button>}
    <Actions label="采用分类树" unavailable={!draft || Boolean(problem) || (!edges.length && !state.primary.length)}
      busy={busy} error={problem || error} onClose={onClose} onSave={() => draft && onSave({ draftId: draft.draftId })} />
  </Modal>;
}

export function GroupEditor({ nodes, state, busy, error, onSave, onClose, selected, onSuggest, onSource }: EditProps & {
  selected?: string; onSuggest: () => void; onSource: (nodeId: string, messageId: string) => void;
}) {
  const [id, setId] = useState(selected ?? '');
  const original = state.groups.find(item => item.id === id);
  const [name, setName] = useState(original?.name ?? '');
  const [picked, setPicked] = useState(original?.members ?? []);
  const [remove, setRemove] = useState(false);
  const others = state.groups.filter(group => group.id !== id);
  const nested = new Set([...state.primary.map(edge => edge.child), ...others.flatMap(group => group.members)]);
  const forbidden = new Set([id]);
  // 祖组不能移进自己的下级，现有成员可以原样保留。
  for (let layer = 0; layer < 8; layer++) {
    for (const group of others) if (group.members.some(item => forbidden.has(item))) forbidden.add(group.id);
  }
  const choices = [
    ...Object.values(nodes).filter(node => !node.virtual).map(n => ({ id: n.id, label: n.title })),
    ...others.map(group => ({ id: group.id, label: '主题组 · ' + group.name })),
  ].filter(item => !nested.has(item.id) && !forbidden.has(item.id));
  function commit() {
    if (remove && original) {
      const groups = others.map(group => ({
        ...group, members: group.members.flatMap(key => key === id ? original.members : [key]),
      }));
      onSave({ groups });
    } else {
      onSave({ groups: [...others, { id: id || crypto.randomUUID(), name: name.trim(), members: picked }] });
    }
  }
  return <Modal title="管理主题组" busy={busy} onClose={onClose}>
    <Hint id="graph.groups">把相关节点放在一起。选择上位主题时，下面的内容会一起加入。分组只影响知识层级。</Hint>
    {!original && !name && picked.length === 0 && <button className="text-button" onClick={onSuggest} disabled={busy}>
      根据问答自动分组
    </button>}
    {!!original?.refs && Object.keys(original.refs).length > 0 && <details className="group-proof">
      <summary>查看分组依据 · {Object.keys(original.refs).length}</summary>
      {Object.entries(original.refs).map(([key, messageId]) => <div key={key}>
        <button className="text-button" onClick={() => onSource(key, messageId)}>{nodes[key]?.title} ↗</button>
        {original.reasons?.[key] && <p>{original.reasons[key]}</p>}
      </div>)}
    </details>}
    <div className="field-group">
      {state.groups.length > 0 && <label>选择主题组
        <select value={id} onChange={e => {
          const group = state.groups.find(item => item.id === e.target.value);
          setId(group?.id ?? ''); setName(group?.name ?? ''); setPicked(group?.members ?? []); setRemove(false);
        }}>
          <option value="">新建主题组</option>
          {state.groups.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
        </select>
      </label>}
      {!remove && <label>主题名称<input data-modal-focus value={name} maxLength={40} onChange={e => setName(e.target.value)} /></label>}
    </div>
    {remove ? <p className="warning-banner">解散「{original?.name}」会移除分组。所有对话和原有的包含关系都会保留。</p> :
      <div className="view-choices">
        {choices.map(item => <label key={item.id} className="view-member">
          <input type="checkbox" checked={picked.includes(item.id)} onChange={e => setPicked(e.target.checked ?
            [...picked, item.id] : picked.filter(key => key !== item.id))} />{item.label}</label>)}
        <p className="muted">已选 {picked.length} 项，至少两项</p>
      </div>}
    {original && <button className="text-button" onClick={() => setRemove(!remove)}>{remove ? '继续编辑' : '解散这个组'}</button>}
    <Actions label={remove ? '确认解散' : '保存分组'} unavailable={!remove && (!name.trim() || picked.length < 2)}
      busy={busy} error={error} onClose={onClose} onSave={commit} />
  </Modal>;
}
