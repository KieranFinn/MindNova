import { useEffect, useRef, useState } from 'react';
import { errorText, nameGroups, previewGroups } from '../../shared/api';
import { Hint } from '../../shared/Hint';
import { Modal } from '../../shared/Modal';
import { Thinking } from '../../shared/Thinking';
import type { GroupDraft, GroupMethod } from '../../shared/types';
import type { EditProps } from './EditHierarchy';
import { groupChoices } from './groupChoices';

const toggle = (list: string[], id: string) => list.includes(id) ? list.filter(key => key !== id) : [...list, id];

export function GroupSuggestions({ regionId, state, nodes, busy, onClose, onSave, onBack, error }: EditProps & { onBack: () => void }) {
  const held = new Set([...state.primary.map(item => item.child), ...state.groups.flatMap(item => item.members)]);
  const free = Object.values(nodes).filter(n => !n.virtual && !held.has(n.id));
  const [scope, pick] = useState<string[]>(() => free.length <= 160 ? free.map(n => n.id) : []);
  const [method, setMethod] = useState<GroupMethod>('terms');
  const [threshold, setThreshold] = useState(60);
  const [depth, setDepth] = useState(3);
  const [draft, setDraft] = useState<GroupDraft>();
  const [names, rename] = useState<Record<string, string>>({});
  const [checked, check] = useState<string[]>([]);
  const [edits, edit] = useState<Record<string, string[]>>({});
  const [confirm, setConfirm] = useState(false);
  const [problem, setProblem] = useState('');
  const [working, setWorking] = useState('');
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => operation.current?.abort(), []);
  const locked = busy || !!working;
  const { items, selected, members, leaves, limited, conflict } = groupChoices(draft, checked, edits);
  const ready = !conflict && checked.length > 0 && checked.every(key => names[key]?.trim());
  const model = draft?.model;
  const task = (label: string, fn: (signal: AbortSignal) => Promise<GroupDraft>, naming = false) => {
    if (locked || operation.current) return;
    const mine = new AbortController();
    operation.current = mine;
    setWorking(label);
    setProblem('');
    void fn(mine.signal).then(result => {
      if (mine.signal.aborted) return;
      if (state.version !== result.version) throw new Error('这张图刚刚有变化，请关闭后刷新。');
      setDraft(result);
      setConfirm(false);
      if (!naming) {
        check(result.items.filter(g => g.final).map(g => g.id));
        rename({});
        edit({});
      } else {
        const changes = { ...names };
        for (const item of result.items) {
          if (!checked.includes(item.id)) continue;
          const old = draft?.items.find(g => g.id === item.id)?.name;
          if (!changes[item.id]?.trim() || old === changes[item.id]) changes[item.id] = item.name;
        }
        rename(changes);
        edit(Object.fromEntries(Object.entries(edits).filter(([id]) => !checked.includes(id))));
      }
    }).catch(e => {
      if (!mine.signal.aborted) {
        setProblem(errorText(e, '没有生成，仍可以自行命名'));
        setConfirm(false);
      }
    }).finally(() => {
      if (operation.current === mine) {
        setWorking('');
        operation.current = null;
      }
    });
  };
  const preview = () => task('正在逐对比较…', signal => previewGroups(regionId, scope, method, threshold / 100, depth, signal));
  const generate = () => draft && task('正在为选中的组命名…', signal => nameGroups(regionId, draft, checked, members, signal), true);
  const save = () => draft && onSave({ groupDraftId: draft.draftId, members,
    names: Object.fromEntries(checked.map(key => [key, names[key].trim()])) });

  return <Modal title={confirm ? '确认命名范围' : '根据问答自动分组'} onClose={onClose} busy={locked} wide>
    {!draft ? <>
      <Hint id="graph.suggestions">只比较选中的完整子树。同一标题下的分类不会拆开。分组只影响知识层级，不创建新对话。</Hint>
      <div className="field-group group-params">
        <label>比较方式
          <select disabled={locked} value={method} onChange={e => {
            setMethod(e.target.value as GroupMethod);
            setThreshold(e.target.value === 'terms' ? 60 : 35);
          }}>
            <option value="terms">共同词句 · 本机</option>
            <option value="semantic">主题相似度 · 本机向量</option>
          </select>
        </label>
        <label>最多合并层数
          <select disabled={locked} value={depth} onChange={e => setDepth(Number(e.target.value))}>
            {[1, 2, 3, 4, 5, 6, 7, 8].map(n => <option key={n}>{n}</option>)}
          </select>
        </label>
        <label>最大距离 · {(threshold / 100).toFixed(2)}　越小越严格
          <input type="range" min="0" max="100" step="1" disabled={locked} value={threshold}
            onChange={e => setThreshold(Number(e.target.value))} />
        </label>
      </div>
      <div className="section-heading"><span>未分组主题 · 已选 {scope.length} / {free.length}</span>
        {free.length <= 160 && <button className="text-button" disabled={locked}
          onClick={() => pick(scope.length === free.length ? [] : free.map(n => n.id))}>
          {scope.length === free.length ? '清空' : '全选'}
        </button>}</div>
      <div className="view-choices">
        {free.map(n => <label key={n.id} className="view-member">
          <input type="checkbox" disabled={locked} checked={scope.includes(n.id)}
            onChange={() => pick(toggle(scope, n.id))} />{n.title}
        </label>)}
        {free.length < 2 && <p className="muted">需要至少两个未分组的上层主题。</p>}
      </div>
    </> : confirm && model ? <>
      <p className={model.remote ? 'warning-banner' : 'notice-banner'}>
        仅将下列 {leaves.length} 段提问和 {checked.length} 组成员编号发给{model.remote ? '远程' : '本机'}模型
        「{model.name} · {model.model}」，调用 1 次{model.remote ? '，可能收费' : ''}。返回的名称可以修改。
      </p>
      <div className="view-details">
        {selected.map((item, i) => <p key={item.id}>第 {i + 1} 组 · {item.leaves.map(k => nodes[k]?.title).join('、')}</p>)}
        {leaves.map(key => <article key={key}><b>{nodes[key]?.title}</b><p>{draft.sources[key].text}</p></article>)}
      </div>
    </> : <>
      <p className="notice-banner">{draft.method === 'terms' ? '共同词句' : '主题相似度'} · 最大距离 {(threshold / 100).toFixed(2)}
        {' · '}{draft.items.length} 个候选组 · 已选 {checked.length} 个</p>
      {draft.note && <p className="muted">{draft.note}</p>}
      {!draft.items.length ? <p>没有满足条件的分组。可以调整距离、补充问答，或返回手动分组。</p> :
        <div className="group-list">
          {items.map((idea, index) => {
            const chosen = checked.includes(idea.id);
            return <article key={idea.id}>
              <label className="view-member">
                <input type="checkbox" disabled={locked} checked={chosen} onChange={() => check(toggle(checked, idea.id))} />
                第 {index + 1} 组 · {idea.included.map(key => nodes[key]?.title).join('、')}
              </label>
              <p className="muted">第 {idea.depth} 层 · 初始平均距离 {idea.distance.toFixed(2)}
                {!!idea.terms.length && ' · 共同词 ' + idea.terms.join('、')}</p>
              {chosen && idea.members.length > 2 && <details className="group-proof group-edit">
                <summary>调整成员 · 已选 {idea.included.length} / {idea.members.length}</summary>
                {idea.members.map(key => {
                  const keep = idea.included.includes(key);
                  const total = draft.trees[key].length;
                  return <label className="view-member" key={key}>
                    <input type="checkbox" checked={keep} disabled={locked} onChange={() => {
                      edit({ ...edits, [idea.id]: toggle(idea.included, key) });
                      setProblem('');
                    }} />
                    {nodes[key]?.title}{total > 1 && '（含 ' + (total - 1) + ' 个下级）'}
                  </label>;
                })}
                {idea.included.length !== idea.members.length && <button className="text-button" disabled={locked}
                  onClick={() => edit({ ...edits, [idea.id]: idea.members })}>恢复本组成员</button>}
              </details>}
              {chosen && <input aria-label={`第${index + 1}组名称`} placeholder="填写具体主题" maxLength={40}
                value={names[idea.id] ?? ''} disabled={locked} onChange={e => rename({ ...names, [idea.id]: e.target.value })} />}
              {(idea.warning || idea.excluded.length > 0) && <p className="warning-banner" role="status">
                {idea.warning}{idea.excluded.length > 0 && '　已移出 ' + idea.excluded.map(k => nodes[k]?.title).join('、')}
              </p>}
              {idea.name && idea.name !== names[idea.id] && <button className="text-button" disabled={locked}
                onClick={() => rename({ ...names, [idea.id]: idea.name })}>使用建议「{idea.name}」</button>}
              <details className="group-proof">
                <summary>原文与依据 · {idea.leaves.length}</summary>
                {idea.leaves.map(key => <div key={key}><b>{nodes[key]?.title}</b><p>{draft.sources[key].text}</p>
                  {idea.reasons[key] && <p className="muted">{idea.reasons[key]}</p>}</div>)}
              </details>
            </article>;
          })}
        </div>}
      {conflict && <p className="warning-banner" role="alert">{conflict}</p>}
      {model?.available && draft.items.length > 0 ? <>
        <button className="text-button" disabled={locked || !checked.length || limited || !!conflict} onClick={() => setConfirm(true)}>请模型建议名称</button>
        {limited && <p className="muted">请选至多 6 组、18 个节点和 30 处归组理由，或自行命名。</p>}
      </> : !!draft.items.length && <p className="muted">可以自行命名。设置中为联系判断选择结构化模型后，还可请求命名建议。</p>}
    </>}
    {working && <Thinking label={working} />}
    {(problem || error) && <div className="inline-error" role="alert">{problem || error}</div>}
    <div className="modal-actions">
      {working ? <button className="button secondary" onClick={() => operation.current?.abort()}>停止</button> :
        <>
          <button className="button secondary" disabled={busy} onClick={() => {
            if (confirm) setConfirm(false);
            else if (draft) { setProblem(''); setDraft(undefined); }
            else onBack();
          }}>{confirm ? '返回候选' : draft ? '调整范围' : '手动分组'}</button>
          {confirm ? <button className="button primary" disabled={busy} onClick={generate}>确认调用一次</button> :
            draft ? <button className="button primary" disabled={busy || !ready} onClick={save}>采用分组</button> :
            <button className="button primary" disabled={busy || scope.length < 2 || scope.length > 160} onClick={preview}>预览分组</button>}
        </>}
    </div>
  </Modal>;
}
