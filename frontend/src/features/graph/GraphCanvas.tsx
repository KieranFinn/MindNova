import { memo, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { errorText } from '../../shared/api';
import { isComposingKey, singlePress } from '../../shared/keyboard';
import { Rail } from '../../shared/Rail';
import { ShelfDivider } from '../../shared/ShelfDivider';
import { Hint, useTip } from '../../shared/Hint';
import { Linger } from '../../shared/Linger';
import { LensView, Relations, Replay } from '../panels';
import type { Lens, LayoutPosition } from '../../shared/types';
import { useEvent } from '../../shared/useEvent';
import { useTravel } from '../../shared/useTravel';
import { Induct, RootActions, type RegionNavigation } from '../region/RootActions';
import type { RelationsProps } from '../relations/Relations';
import type { Search } from '../relations/useRelations';
import type { MeetRules } from '../merge/useMeet';
import { FreeShelf } from '../space/FreeShelf';
import { dragOrders } from '../space/model';
import type { Locate } from './GraphView';
import { forgetMap } from './viewMemory';
import { ExploreMap } from './ExploreMap';
import { StarMap } from './StarMap';
import { onPhone } from '../../shared/shell';
import { IntentMap } from './IntentMap';
import type { BranchPad } from '../intent/useIntentEngine';
import { ancestorPath } from './layout';

interface GraphCanvasProps extends RegionNavigation {
  prediction?: BranchPad;
  positions: LayoutPosition[];
  landedId: string | null;
  unfolding: boolean;
  locate: MutableRefObject<Locate | null>;
  relations: { search: Search | null; stale: boolean; revision: number; onChange: () => void };
  onFindRelations: RelationsProps['onFind'];
  onVisit: RelationsProps['onVisit'];
  onCloseRelations: () => void;
  meet: MeetRules;
  /** 不拖也能融合：给当前节点另选一个。 */
  onPartner: () => void;
  onReplay: () => void;
  full: boolean;
  onFull: (active: boolean) => void;
  onTidy: () => Promise<void>;
}

/** 节点多到一屏看不全，才需要小地图。 */
const CROWDED = 20;
const LiveMap = onPhone ? ExploreMap : StarMap;

export const GraphCanvas = memo(function GraphCanvas({
  regionId, nodes, positions, activeNodeId, generating, landedId, unfolding, actions, drag, locate, relations, prediction,
  onRootAction, onFindRelations, onVisit, onCloseRelations, meet, onPartner, onReplay, full, onFull, onSelect, onTidy,
}: GraphCanvasProps) {
  const [chosen, setView] = useState<Lens | 'explore'>('explore');
  const [overview, showAll] = useState(false);
  const [tools, dockTools] = useState<HTMLDivElement | null>(null);
  const [tidy, reset] = useState(0);
  const mapKey = regionId + ':explore';
  useLayoutEffect(() => {
    if (prediction?.key) { setView('explore'); showAll(false); }
  }, [prediction?.key, prediction?.focus]);
  // 胶囊拖入始终是一个真实的探索起点，临时显示原图来接住它。
  const drop = drag.held?.phase === 'held';
  const view = drop || actions.drag.held ? 'explore' : chosen;
  // 横向滚过工具行后切换视图，从新工具的第一项开始，避免模板左侧被截断。
  useLayoutEffect(() => { if (tools) tools.scrollLeft = 0; }, [tools, view]);
  const section = useRef<HTMLElement>(null);
  const capture = useTravel(section, full);
  const setFull = (next: boolean) => {
    if (next === full) return;
    capture();
    onFull(next);
  };
  useLayoutEffect(() => () => onFull(false), [onFull]);
  const [error, setError] = useState('');
  const nodeCount = Object.keys(nodes).length;
  const here = activeNodeId && nodes[activeNodeId] ? activeNodeId : null;
  const forecasting = prediction && prediction.anchor.nodeId === here && (prediction.rows.length || prediction.mapping)
    && !drop && !actions.drag.held && !relations.search ? prediction : undefined;
  const preview = !overview && forecasting;
  const steps = useMemo(() => ancestorPath(nodes, activeNodeId).length, [nodes, activeNodeId]);
  const tip = useTip();

  const drawn = actions.spaces.onMap;
  const over = actions.drag.held?.over === 'graph' || (drop && drag.held?.over?.kind === 'graph');
  const visit: RelationsProps['onVisit'] = (...spot) => { setFull(false); onVisit(...spot); };
  const find = nodeCount > 1 && <button className="small-button" {...Relations.intent} title={tip('在这个区域里，找找谁和当前节点说到了同样的东西')}
    onClick={() => onFindRelations(here)}>寻找联系</button>;
  const controls = useMemo<MeetRules>(() => ({
    ...meet,
    orders: (id, target) => dragOrders(drawn, id, target),
    onOrder: actions.connect,
    onQuick: actions.showMenu,
  }), [drawn, meet, actions.connect, actions.showMenu]);

  const attempt = async (work: () => Promise<void>) => {
    setError('');
    try {
      await work();
    } catch (cause) {
      setError(errorText(cause, '位置保存失败'));
    }
  };
  const select = useEvent((nodeId: string) => {
    if (nodes[nodeId]?.virtual) setFull(false);
    onSelect(nodeId);
  });
  const move = useEvent((position: LayoutPosition) => actions.move(position.nodeId, 'main', position));

  return (
    <section
      ref={section}
      aria-label="知识图谱"
      className={['graph-section', full && 'graph-full', drop && 'receiving', over && 'over'].filter(Boolean).join(' ')}
      data-region-id={regionId}
      onKeyDown={(event) => {
        if ((event.target as HTMLElement).closest('dialog')) return;
        if (event.key !== 'Escape' || isComposingKey(event.nativeEvent) || (!full && !relations.search)) return;
        event.preventDefault();
        if (relations.search) onCloseRelations();
        else setFull(false);
      }}
    >
      <div className="map-toolbar" data-view={view}>
        {!nodeCount && <strong>知识图谱</strong>}
        {nodeCount > 0 && <Rail className="view-switch" role="group" aria-label="图谱视图">
          {([['explore', '思维星图'], ['hierarchy', '知识层级'], ['network', '关系网']] as const).map(([key, label]) => (
            <button type="button" key={key} {...(key !== 'explore' && LensView.intent)} aria-pressed={view === key} onClick={() => {
              if (key === view) return;
              setView(key);
              setError('');
              if (relations.search) onCloseRelations();
            }}>{label}</button>
          ))}
        </Rail>}
        <div className="map-actions" ref={dockTools}>
        {nodeCount > 0 && view === 'explore' && (
          <div className="graph-actions">
            <span className="map-roots"><RootActions onOpen={onRootAction} /></span>
            {nodeCount > 1 && <button className="small-button" disabled={!here} title={tip('把当前节点和另一个放在一起，长出新节点')} onClick={onPartner}>⋎ 融合</button>}
            {find}
            {!preview && (nodeCount > 1 || positions.length > 0) && <button className="small-button" onClick={() => {
              forgetMap(regionId);
              reset(count => count + 1);
              if (positions.length) void attempt(onTidy);
            }}>重新整理</button>}
          </div>
        )}
        </div>
        <div className="map-window">
          {nodeCount > 0 && <button className="small-button" {...Replay.intent} title={tip('从头看这个区域是怎么一步步长成这样的')} onClick={onReplay}>回放</button>}
          <button className="small-button" onKeyDown={singlePress} onClick={event => {
            // WebKit 点击按钮可能让光标仍停在被盖住的输入框里。
            event.currentTarget.focus({ preventScroll: true });
            setFull(!full);
          }}>{full ? '退出全屏' : '全屏'}</button>
        </div>
      </div>
      {error && <div className="inline-error" role="alert"><span>{error}</span></div>}
      <div className="graph-place">
        {view !== 'explore' ? <LensView
          key={regionId + ':' + view} {...{ regionId, view, nodes, here, full, generating, tools }}
          organize={<Induct onOpen={() => onRootAction('organize')} />}
          revision={relations.revision} onSelect={select} find={find} onVisit={visit} covered={Boolean(relations.search)}
        /> : <>
        <div className="star-map" data-space="graph">
        {onPhone && preview && here ? <IntentMap key={preview.key} parent={nodes[here]} pad={preview} full={full}
          leaveFull={() => setFull(false)} showAll={() => showAll(true)} /> :
        <LiveMap key={regionId} full={full} showResearch transferring={drop || actions.drag.held?.origin === 'list'}
          {...(!onPhone && preview && here ? { pad:preview, parent:nodes[here], leaveFull:()=>setFull(false), hidePredictions:()=>showAll(true) } : {})}
          scene={regionId} viewportKey={mapKey} tidy={tidy}
          nodes={drawn}
          positions={positions}
          activeNodeId={activeNodeId}
          generating={generating}
          landedId={landedId}
          unfolding={unfolding}
          locate={locate}
          miniMap={full && nodeCount > CROWDED && !relations.search}
          covered={relations.search && (full ? 'right' : 'bottom')}
          onSelect={select}
          onMove={move}
          spaces={actions}
          meet={controls}
        />}
        {!preview && !Object.keys(drawn).length && <span className="map-empty">把思路拖回这里展开</span>}
        </div>
        <ShelfDivider slot={full ? 'full' : 'map'} />
        <FreeShelf actions={actions} drag={drag} active={activeNodeId} onSelect={select} />
        </>}
        <Linger key={regionId}>
          {relations.search && (
            <Relations
              {...relations}
              search={relations.search}
              nodes={nodes}
              onFind={onFindRelations}
              onVisit={visit}
              onMerge={(fromId, toId) => meet.onMeet(fromId, toId, 'merge')}
              why={meet.why}
              onClose={onCloseRelations}
            />
          )}
        </Linger>
      </div>
      {view === 'explore' && (drop || nodeCount > 0) && <div className="graph-help">
        {preview ? <span>点击虚节点预览首问，原图保持不变。</span> : forecasting ?
          <button className="text-button" onClick={() => showAll(false)}>查看预测分支</button> :
        drop ? <Hint id="graph.drop">拖进星图开启新思路，或放进自由区暂存。</Hint> : (
          <>
            <Hint id="graph.moves">{nodeCount === 1 ? '拖动节点调整位置，双击放大。' : '拖到另一节点上调整层级，稍停可融合或延伸。'}</Hint>
            {steps > 1 && <Hint id="graph.path">高亮路径共 {steps} 步。</Hint>}
          </>
        )}
      </div>}
    </section>
  );
});
