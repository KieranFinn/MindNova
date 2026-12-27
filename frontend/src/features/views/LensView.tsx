import { useEffect, useMemo, useRef, useState } from 'react';
import { editView, errorText, getView, listRelations, type ViewEdit } from '../../shared/api';
import { Hint } from '../../shared/Hint';
import { Modal } from '../../shared/Modal';
import { Thinking } from '../../shared/Thinking';
import type { Lens, SavedView, SemanticRelation, Template } from '../../shared/types';
import { useEvent } from '../../shared/useEvent';
import { GraphView } from '../graph/GraphView';
import { clearSpot, type Topic } from '../graph/layout';
import { GroupEditor, Parents } from './EditHierarchy';
import { GroupSuggestions } from './GroupSuggestions';
import { Filters, FindNode, LinkList, templates } from './ViewLinks';
import { project, type Filter } from './projection';

interface LensProps {
  regionId: string;
  view: Lens;
  nodes: Record<string, Topic>;
  here: string | null;
  revision: number;
  generating: Set<string>;
  full: boolean;
  covered: boolean;
  onSelect: (id: string) => void;
  onFind: () => void;
  onVisit: (nodeId: string, messageId: string, quote: string) => void;
}

type Open = 'parents' | 'groups' | 'suggest' | 'tidy' | 'find' | 'filters' | 'links';
interface Scene { data: SavedView; relations: SemanticRelation[] }

export function LensView(props: LensProps) {
  const { regionId, nodes, view, here, revision, full, generating, covered, onSelect, onFind, onVisit } = props;
  const [scene, setScene] = useState<Scene>();
  const [panel, setPanel] = useState<Open>();
  const [selected, setSelected] = useState('');
  const [refresh, reload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<Filter>(() => ({
    nearby: view === 'network' && Object.keys(nodes).length > 16, anchor: here,
  }));
  const generation = useRef(0);
  const changed = Object.values(nodes).map(node => node.id + ':' + (node.virtual ? 'v' : node.rounds)).sort().join();
  useEffect(() => {
    const stop = new AbortController();
    const current = ++generation.current;
    setLoading(true);
    setError('');
    void Promise.all([getView(regionId, view, stop.signal), listRelations(regionId, stop.signal)])
      .then(([data, relations]) => {
        if (!stop.signal.aborted && current === generation.current) setScene({ data, relations });
      }).catch(reason => { if (!stop.signal.aborted) setError(errorText(reason, '图谱读取失败')); })
      .finally(() => { if (!stop.signal.aborted) setLoading(false); });
    return () => stop.abort();
  }, [regionId, view, revision, changed, refresh]);
  const drawing = useMemo(() => scene && project(nodes, scene.data, scene.relations, filter), [scene, nodes, filter]);
  const close = () => { setPanel(undefined); setSelected(''); };
  const open = (name: Open, id = '') => { setPanel(name); setSelected(id); setError(''); };

  const commit = useEvent(async (change: ViewEdit) => {
    if (saving || !scene || loading) return;
    setSaving(true);
    setError('');
    const marker = ++generation.current;
    try {
      const data = await editView(regionId, scene.data, change);
      if (marker === generation.current) setScene({ ...scene, data });
      else reload(n => n + 1);
      if (change !== 'tidy' && 'template' in change) setFilter({ anchor: here });
      close();
    } catch (reason) {
      setError(errorText(reason, '没有保存，请重试'));
      // 挪动失败后重新下发原坐标，让卡片回到原位。
      setScene(current => current && { ...current });
    } finally {
      setSaving(false);
    }
  });
  const busy = saving || loading;
  const fail = <div className="inline-error" role="alert"><span>{error}</span>
    <button onClick={() => { close(); reload(n => n + 1); }}>刷新</button></div>;
  if (!scene || !drawing) return error ? fail : <Thinking label="正在读取图谱…" />;
  const { data, relations } = scene;
  const hierarchy = view === 'hierarchy';
  const form = { state: data, nodes, regionId, busy, error, onClose: close, onSave: commit };
  const members = new Set(drawing.pairs.filter(p => !selected || p.id === selected).flatMap(p => p.members.map(item => item.id)));
  const unconnected = drawing.total - new Set(drawing.pairs.flatMap(pair => [pair.a, pair.b])).size;
  const filterOn = filter.nearby || (filter.direction && filter.direction !== 'any') || (filter.kind && filter.kind !== 'all');
  const official = Object.values(nodes).filter(n => !n.virtual);
  const select = (key: string) => {
    if (nodes[key]) {
      if (!drawing.nodes[key]) setFilter({ anchor: key });
      onSelect(key);
      close();
    } else open('groups', key);
  };

  return <>
    <div className="graph-actions view-tools">
      {hierarchy ? <>
        <button className="small-button" onClick={() => open('parents')} disabled={busy || !official.length}>生成分类树</button>
        <button className="small-button" onClick={() => open('groups')} disabled={busy}>管理分组</button>
        {data.primary.length > 0 && <button className="small-button" aria-pressed={filter.tree !== false}
          onClick={() => setFilter({ ...filter, tree: filter.tree === false })}>分类线</button>}
        {data.groups.length > 0 && <button className="small-button" aria-pressed={filter.groups !== false}
          onClick={() => setFilter({ ...filter, groups: filter.groups === false })}>主题组</button>}
      </> : <>
        <select aria-label="关系网模板" value={data.template} disabled={busy}
          onChange={e => void commit({ template: e.target.value as Template })}>
          {Object.entries(templates).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select>
        <button className="small-button" aria-pressed={Boolean(filterOn)} onClick={() => open('filters')}>筛选</button>
        <button className="small-button" onClick={() => open('links')}>清单 · {members.size}</button>
        {filterOn && <button className="small-button" onClick={() => setFilter({ anchor: here })}>看全部</button>}
      </>}
      <button className="small-button" onClick={onFind}>寻找联系</button>
      <button className="small-button" onClick={() => open('find')}>定位</button>
      <button className="small-button" onClick={() => open('tidy')} disabled={busy}>重新整理</button>
    </div>
    {error && !panel && fail}
    {drawing.conflicts.length > 0 && <div role="alert" className="inline-error">前置关系存在冲突，请检查{drawing.conflicts.map(k => nodes[k]?.title).join('、')}</div>}
    {saving && !panel && <div className="view-saving" role="status">正在保存…</div>}
    {hierarchy && !data.primary.length && !data.groups.length &&
      <div className="view-summary">还没有分类树或主题组 · {drawing.total} 个正式节点</div>}
    {!hierarchy && <div className="view-summary">
      {filterOn && filter.anchor && nodes[filter.anchor] && (filter.nearby || (filter.direction && filter.direction !== 'any')) &&
        <>「{nodes[filter.anchor].title}」· </>}
      {drawing.pairs.length ? `${drawing.pairs.length} 对联系` : '当前范围暂无联系'}
      {!filter.nearby && unconnected > 0 && ` · ${unconnected} 个独立节点`}
      {filter.nearby && ` · 另有 ${drawing.total - Object.keys(drawing.nodes).length} 个节点`}
    </div>}
    <GraphView
      scene={regionId + view + data.template} viewportKey={regionId + ':' + view + ':' + data.template}
      nodes={drawing.nodes} positions={drawing.positions} wires={drawing.wires}
      activeNodeId={here} generating={generating} onSelect={select}
      miniMap={full && drawing.total > 20 && !covered} covered={covered ? (full ? 'right' : 'bottom') : null}
      onWire={id => open('links', id)}
      onMove={busy ? undefined : p => {
        const at = clearSpot(p, data.positions.filter(point => point.nodeId !== p.nodeId));
        void commit({ positions: [{ nodeId: p.nodeId, x: at.x, y: at.y }] });
      }}
    />
    <div className="graph-help">
      {hierarchy
        ? <Hint id="graph.hierarchy">分类树只使用已确认的包含关系。主题组只改变展示，不会改变原分支。</Hint>
        : <Hint id="graph.network">点连线可以核对原话。没有连线的节点单独排放，待复核的联系暂时隐藏。</Hint>}
    </div>
    {panel === 'parents' && <Parents {...form} />}
    {panel === 'groups' && <GroupEditor {...form} selected={selected} onSuggest={() => open('suggest')}
      onSource={(nodeId, messageId) => { close(); onVisit(nodeId, messageId, ''); }} />}
    {panel === 'suggest' && <GroupSuggestions {...form} onBack={() => open('groups')} />}
    {panel === 'filters' && <Filters filter={filter} template={data.template} onClose={close}
      focus={here ? nodes[here]?.title : undefined} onChange={next => { setFilter({ ...next, anchor: here }); close(); }} />}
    {panel === 'find' && <FindNode nodes={Object.fromEntries(official.map(n => [n.id, n]))} onClose={close} onSelect={select} />}
    {panel === 'links' && <LinkList nodes={nodes} edges={relations.filter(e => members.has(e.id))} onClose={close}
      onVisit={(...args) => { close(); onVisit(...args); }} />}
    {panel === 'tidy' && <Modal title="重新整理" onClose={close} busy={busy}>
      <p>将清除{hierarchy ? '知识层级' : '关系网'}中 {data.positions.length} 个手动位置。其他视图保持原样。</p>
      <p className="muted">{hierarchy ? (data.roots.length || drawing.total) : unconnected} 个独立主题 · {drawing.conflicts.length} 个冲突</p>
      {error && fail}
      <div className="modal-actions">
        <button className="button secondary" disabled={busy} onClick={close}>取消</button>
        <button className="button primary" disabled={busy || !data.positions.length} onClick={() => void commit('tidy')}>确认整理</button>
      </div>
    </Modal>}
  </>;
}
