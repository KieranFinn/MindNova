import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { editView, errorText, getView, listRelations, type ViewEdit } from '../../shared/api';
import { Hint } from '../../shared/Hint';
import { Modal } from '../../shared/Modal';
import { Thinking } from '../../shared/Thinking';
import type { Lens, SavedView, SemanticRelation, Template } from '../../shared/types';
import { readEffect } from '../../shared/useRead';
import { useEvent } from '../../shared/useEvent';
import { GraphView } from '../graph/GraphView';
import { useMapBox, useScopeMotion } from '../graph/useMapBox';
import { uncovered } from '../graph/viewport';
import { prepareLens } from './lensLayout';
import { clearSpot, type Topic } from '../graph/layout';
import type { RelationsProps } from '../relations/Relations';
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
  find: ReactNode;
  onVisit: RelationsProps['onVisit'];
}

type Open = 'parents' | 'groups' | 'suggest' | 'tidy' | 'find' | 'filters' | 'links';
interface Scene { data: SavedView; relations: SemanticRelation[] }

export function LensView(props: LensProps) {
  const { regionId, nodes, view, here, revision, full, generating, covered, onSelect, find, onVisit } = props;
  const [scene, setScene] = useState<Scene>();
  const [{ panel, selected }, setOpen] = useState<{ panel?: Open; selected?: string }>({});
  const [refresh, reload] = useState(0);
  const [target, refocus] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<Filter>(() => ({
    nearby: view === 'network' && Object.keys(nodes).length > 16, anchor: here,
  }));
  const generation = useRef(0);
  const changed = useMemo(() => Object.values(nodes)
    .map(node => node.id + ':' + (node.virtual ? 'v' : node.rounds)).sort().join(), [nodes]);
  useEffect(() => {
    const current = ++generation.current;
    setLoading(true);
    setError('');
    return readEffect(signal => Promise.all([getView(regionId, view, signal), listRelations(regionId, signal)]),
      ([data, relations]) => {
        if (current === generation.current) setScene({ data, relations });
        setLoading(false);
      }, reason => {
        setError(errorText(reason, '图谱读取失败'));
        setLoading(false);
      });
  }, [regionId, view, revision, changed, refresh]);
  const drawing = useMemo(() => scene && project(nodes, scene.data, scene.relations, filter), [scene, nodes, filter]);
  const { box, size, dock, setDock } = useMapBox(!!drawing?.total, full);
  const scope = useMemo(() => JSON.stringify(filter), [filter]);
  useScopeMotion(box, scope);
  const layout = useMemo(() => drawing && scene && prepareLens(drawing, scene.data), [drawing, scene]);
  const close = () => setOpen({});
  const open = (panel: Open, selected?: string) => { setOpen({ panel, selected }); setError(''); };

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
  if (!scene || !drawing || !layout) return error ? fail : <Thinking late label="正在读取图谱…" />;
  const { data, relations } = scene;
  const viewKey = regionId + ':' + view + ':' + data.template;
  const { total, pairs } = drawing;
  const cover = covered ? (full ? 'right' : 'bottom') : null;
  const overview = layout(uncovered(size, cover));
  const hierarchy = view === 'hierarchy';
  const form = { state: data, nodes, regionId, busy, error, onClose: close, onSave: commit };
  const members = new Set(pairs.filter(p => !selected || p.id === selected).flatMap(p => p.members.map(item => item.id)));
  const unconnected = total - new Set(pairs.flatMap(pair => [pair.a, pair.b])).size;
  const filterOn = filter.nearby || (filter.direction && filter.direction !== 'any') || (filter.kind && filter.kind !== 'all');
  const select = (key: string) => {
    if (nodes[key]) {
      if (!drawing.nodes[key]) setFilter({ anchor: key });
      if (panel === 'find') refocus(n => n + 1);
      onSelect(key);
      close();
    } else open('groups', key);
  };

  return <>
    <div className="graph-actions view-tools">
      {hierarchy ? <>
        <button className="small-button" onClick={() => open('parents')} disabled={busy || !total}>生成分类树</button>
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
        {pairs.length > 0 && <button className="small-button" onClick={() => open('links')}>清单 · {members.size}</button>}
        {filterOn && <button className="small-button" onClick={() => setFilter({ anchor: here })}>看全部</button>}
      </>}
      {find}
      {total > 0 && <button className="small-button" onClick={() => open('find')}>定位</button>}
      {!!data.positions.length && <button className="small-button" onClick={() => open('tidy')} disabled={busy}>重新整理</button>}
    </div>
    {error && !panel && fail}
    {drawing.conflicts.length > 0 && <div role="alert" className="inline-error">前置关系存在冲突，请检查{drawing.conflicts.map(k => nodes[k]?.title).join('、')}</div>}
    {saving && !panel && <div className="view-saving" role="status">正在保存…</div>}
    {total > 0 && hierarchy && !data.primary.length && !data.groups.length &&
      <div className="view-summary">还没有分类树或主题组 · {total} 个正式节点</div>}
    {total > 0 && !hierarchy && <div className="view-summary">
      {filterOn && filter.anchor && nodes[filter.anchor] && (filter.nearby || (filter.direction && filter.direction !== 'any')) &&
        <>「{nodes[filter.anchor].title}」· </>}
      {pairs.length ? `${pairs.length} 对联系` : '当前范围暂无联系'}
      {!filter.nearby && unconnected > 0 && ` · ${unconnected} 个独立节点`}
      {filter.nearby && ` · 另有 ${total - Object.keys(drawing.nodes).length} 个节点`}
    </div>}
    <div ref={box} className="lens-viewport">
      {!total ? <span className="map-empty">暂无正式节点</span> :
        dock && <GraphView showResearch nodes={drawing.nodes} dock={dock}
          wires={drawing.wires?.length ? drawing.wires : undefined}
          positions={overview ? data.positions : drawing.positions} overview={overview ?? undefined}
          scene={viewKey + ':' + target + ':' + scope} viewportKey={viewKey} layoutSize={size}
          activeNodeId={here} generating={generating} onSelect={select}
          miniMap={full && total > 20 && !covered} covered={cover} onWire={pairs.length ? id => open('links', id) : undefined}
          onMove={busy ? undefined : p => {
            const at = clearSpot(p, data.positions.filter(point => point.nodeId !== p.nodeId));
            void commit({ positions: [{ nodeId: p.nodeId, x: at.x, y: at.y }] });
          }} />}
    </div>
    {total > 0 && <div ref={setDock} className="map-zoom lens-zoom" />}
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
    {panel === 'find' && <FindNode nodes={Object.values(nodes).filter(n => !n.virtual)} onClose={close} onSelect={select} />}
    {panel === 'links' && <LinkList nodes={nodes} edges={relations.filter(e => members.has(e.id))} onClose={close}
      onVisit={(...args) => { close(); onVisit(...args); }} />}
    {panel === 'tidy' && <Modal title="重新整理" onClose={close} busy={busy}>
      <p>将清除{hierarchy ? '知识层级' : '关系网'}中 {data.positions.length} 个手动位置。其他视图保持原样。</p>
      <p className="muted">{hierarchy ? (data.roots.length || total) : unconnected} 个独立主题 · {drawing.conflicts.length} 个冲突</p>
      {error && fail}
      <div className="modal-actions">
        <button className="button secondary" disabled={busy} onClick={close}>取消</button>
        <button className="button primary" disabled={busy || !data.positions.length} onClick={() => void commit('tidy')}>确认整理</button>
      </div>
    </Modal>}
  </>;
}
