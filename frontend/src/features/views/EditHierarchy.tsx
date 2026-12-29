import { useState } from 'react';
import { useRead } from '../../shared/useRead';
import { editView, errorText, getView, previewTree, type ViewEdit } from '../../shared/api';
import { onPhone } from '../../shared/shell';
import { Hint } from '../../shared/Hint';
import { Modal } from '../../shared/Modal';
import { Thinking } from '../../shared/Thinking';
import type { Parent, SavedView } from '../../shared/types';
import type { Topic } from '../graph/layout';
import { ChoiceRows, TopicSelection } from './ChoiceRows';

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

type HierarchyProps = Pick<EditProps, 'regionId' | 'nodes' | 'onClose'> & { onAbstract: () => void; onChange: () => void };

export function HierarchyDialog({ regionId, nodes, onClose, onAbstract, onChange }: HierarchyProps) {
  const { data, error, retry } = useRead([regionId], signal => getView(regionId, 'hierarchy', signal), '没有读到已有层级');
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  if (!data) return <Modal title="向上归纳" onClose={onClose}>
    {error ? <p role="alert">{error} <button className="text-button" onClick={retry}>重试</button></p>
      : <Thinking label="正在读取层级…" />}
  </Modal>;
  const save = async (change: ViewEdit) => {
    if (busy) return;
    setBusy(true);
    setIssue('');
    try {
      await editView(regionId, data, change);
      onChange();
      onClose();
    } catch (cause) {
      setIssue(errorText(cause, '没有保存，请刷新后再试。'));
      setBusy(false);
    }
  };
  return <Parents state={data} {...{ regionId, nodes, onClose, onAbstract, busy }} error={issue} onSave={save} />;
}

function Parents({ regionId, nodes, state, busy, error, onSave, onClose, onAbstract }: EditProps & {onAbstract: () => void}) {
  const [vectors, setVectors] = useState(false);
  const [pins, setPins] = useState(state.pinned);
  const { data: draft, error: problem } = useRead([regionId, state.version, pins, vectors], async signal => {
    const value = await previewTree(regionId, pins, signal, vectors);
    if (value.version !== state.version) throw new Error('另一个窗口修改了这张图。请关闭后刷新。');
    return value;
  }, '未能整理层级');

  const children = new Map<string, { id: string; best?: Parent; options: Parent[] }>();
  const add = (edge: Parent, primary: boolean) => {
    const found = children.get(edge.child);
    if (found) found.options.push(edge);
    else children.set(edge.child, { id: edge.child, best: primary ? edge : undefined, options: [edge] });
  };
  draft?.primaryEdges.forEach(edge => add(edge, true));
  draft?.secondaryEdges.forEach(edge => add(edge, false));
  return <Modal title="向上归纳" onClose={onClose} busy={busy} wide>
    <button className="text-button" disabled={busy} onClick={onAbstract}>用模型归纳新主题</button>
    <Hint id="graph.treePreview">先按已确认的包含关系在本机整理。可以固定上层主题或保持独立，原对话和分支不变。</Hint>
    <label className="view-member">
      <input type="checkbox" checked={vectors} disabled={busy}
        onChange={e => setVectors(e.target.checked)} />使用本机向量辅助选父
    </label>
    {draft?.note && <p className="muted" role="status">{draft.note}</p>}
    {!draft && !problem && <Thinking label="正在核对包含关系…" />}
    {draft && <>
      <p className="notice-banner">{draft.primaryEdges.length} 条主线 · {draft.roots.length} 个独立主题 · {draft.secondaryEdges.length} 条其他包含关系</p>
      {!children.size && <p>还没有可用的包含关系。先在「寻找联系」里选出上位概念和下位概念。</p>}
      <ChoiceRows rows={[...children.values()]} parents>
        {({ id: child, best, options }) => {
          const value = child in pins ? pins[child] ?? 'root' : '';
          return <label className="view-parent">
            <strong>{nodes[child]?.title}</strong>
            <select aria-label={`${nodes[child]?.title}的上位主题`} value={value} disabled={busy}
              onChange={e => {
                const choice = e.target.value;
                const next = { ...pins };
                if (!choice) delete next[child];
                else next[child] = choice === 'root' ? null : choice;
                setPins(next);
              }}>
              <option value="">自动{!value && best ? ` · ${nodes[best.parent]?.title}` : ''}</option>
              <option value="root">独立成根</option>
              {options.map(edge => <option key={edge.id} value={edge.parent}>固定为 {nodes[edge.parent]?.title}</option>)}
            </select>
            <small>{best ? `${best.direct ? '直接' : '间接'}包含 · 层级分 ${best.score.toFixed(2)}${best.similarity == null ? ' · 未使用向量' : ''}` : '独立主题'}</small>
          </label>;
        }}
      </ChoiceRows>
    </>}
    {Object.keys(pins).length > 0 && <button className="text-button" onClick={() => setPins({})}>恢复自动选择</button>}
    <Actions label="应用层级" unavailable={!draft || (!children.size && !state.primary.length)}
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
    ...Object.values(nodes).filter(node => !node.virtual),
    ...others.map(group => ({ id: group.id, title: '主题组 · ' + group.name })),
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
    <div className="group-entry">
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
        {!remove && <label>主题名称<input data-modal-focus={onPhone ? undefined : true} value={name} maxLength={40} onChange={e => setName(e.target.value)} /></label>}
      </div>
    </div>
    {remove ? <p className="warning-banner">解散「{original?.name}」会移除分组。所有对话和原有的包含关系都会保留。</p> :
      <>
        <TopicSelection rows={choices} picked={picked} onChange={setPicked} disabled={busy} />
        <p className="muted">已选 {picked.length} 项，至少两项</p>
      </>}
    {original && <button className="text-button" onClick={() => setRemove(!remove)}>{remove ? '继续编辑' : '解散这个组'}</button>}
    <Actions label={remove ? '确认解散' : '保存分组'} unavailable={!remove && (!name.trim() || picked.length < 2)}
      busy={busy} error={error} onClose={onClose} onSave={commit} />
  </Modal>;
}
