import { memo, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { errorText } from '../../shared/api';
import { isComposingKey, singlePress } from '../../shared/keyboard';
import { ShelfDivider } from '../../shared/ShelfDivider';
import { Hint, useTip } from '../../shared/Hint';
import { Replay } from '../panels';
import type { LayoutPosition } from '../../shared/types';
import { useEvent } from '../../shared/useEvent';
import { useTravel } from '../../shared/useTravel';
import { RootActions, type RegionNavigation } from '../region/RootActions';
import type { MeetRules } from '../merge/useMeet';
import { FreeShelf } from '../space/FreeShelf';
import { dragOrders } from '../space/model';
import type { Locate } from './GraphView';
import { forgetMap } from './viewMemory';
import { ExploreMap } from './ExploreMap';
import { StarMap } from './StarMap';
import { onPhone } from '../../shared/shell';
import type { BranchPad } from '../intent/useIntentEngine';
import { ancestorPath } from './layout';
import { choose as settleOn } from '../companion/roam';

interface GraphCanvasProps extends RegionNavigation {
  prediction?: BranchPad;
  positions: LayoutPosition[];
  landedId: string | null;
  unfolding: boolean;
  locate: MutableRefObject<Locate | null>;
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

export const GraphCanvas = memo(function GraphCanvas({
  regionId, nodes, positions, activeNodeId, generating, landedId, unfolding, actions, drag, locate, prediction,
  onRootAction, meet, onPartner, onReplay, full, onFull, onSelect, onTidy,
}: GraphCanvasProps) {
  const [overview, showAll] = useState(false);
  const [tidy, reset] = useState(0);
  const mapKey = regionId + ':explore';
  useLayoutEffect(() => {
    if (prediction?.key) showAll(false);
  }, [prediction?.key, prediction?.focus]);
  const drop = drag.held?.phase === 'held';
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
  const [choice, setChoice] = useState<{ region: string; cards: boolean }>();
  const cards = onPhone && (choice?.region === regionId ? choice.cards : nodeCount > CROWDED);
  const here = activeNodeId && nodes[activeNodeId] ? activeNodeId : null;
  const forecasting = prediction && prediction.anchor.nodeId === here && (prediction.rows.length || prediction.mapping)
    && !drop && !actions.drag.held ? prediction : undefined;
  const preview = !overview && forecasting;
  const LiveMap = cards && !preview ? ExploreMap : StarMap;
  const steps = useMemo(() => ancestorPath(nodes, activeNodeId).length, [nodes, activeNodeId]);
  const tip = useTip();
  const [layout, setLayout] = useState<HTMLDivElement | null>(null);
  const [more, setMore] = useState<HTMLDivElement | null>(null);
  const canTidy = !preview && (nodeCount > 1 || positions.length > 0);
  const tidyUp = () => {
    forgetMap(regionId);
    reset(count => count + 1);
    if (positions.length) void attempt(onTidy);
  };

  const drawn = actions.spaces.onMap;
  const over = actions.drag.held?.over === 'graph' || (drop && drag.held?.over?.kind === 'graph');
  const controls = useMemo<MeetRules>(() => ({
    ...meet,
    orders: (id, target) => dragOrders(drawn, id, target, actions.spaces.parents),
    onOrder: actions.connect,
    onQuick: actions.showMenu,
  }), [drawn, meet, actions.connect, actions.showMenu, actions.spaces.parents]);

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
    settleOn('node:'+(actions.spaces.owners.get(nodeId) ?? nodeId));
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
        if (event.key !== 'Escape' || isComposingKey(event.nativeEvent) || !full) return;
        event.preventDefault();
        setFull(false);
      }}
    >
      <div className="map-toolbar"><div className="map-row">
        <div className="map-slot" ref={setLayout} />
        <div className="map-actions">
          {nodeCount > 0 && (
            <div className="graph-actions">
              <span className="map-roots"><RootActions onOpen={onRootAction} /></span>
              {nodeCount > 1 && <button className="small-button" disabled={!here} title={tip('把当前节点和另一个放在一起，长出新节点')} aria-label="⋎ 融合" onClick={onPartner}>{onPhone ? '融合' : '⋎ 融合'}</button>}
              {cards && canTidy && <button className="small-button" aria-label="重新整理" onClick={tidyUp}>整理</button>}
            </div>
          )}
        </div>
        <div className="map-window">
          {onPhone && !preview && nodeCount > 0 &&
            <button className="small-button" aria-label={cards ? '切回星图' : '聚焦卡片'}
              onClick={() => { setChoice({ region:regionId, cards:!cards }); setError(''); }}>
              <svg aria-hidden="true" viewBox="0 0 24 24">
                {cards ? <>
                  <path d="M11 7 6 16m7-9 5 9"/>
                  <circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="18" r="2.5"/><circle cx="19" cy="18" r="2.5"/>
                </> : <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z"/>}
              </svg>
            </button>}
          {nodeCount > 0 && <button className="small-button" {...Replay.intent} title={tip('从头看这个区域是怎么一步步长成这样的')} onClick={onReplay}
            aria-label="回放">{onPhone ? <svg aria-hidden="true" viewBox="0 0 24 24">
              <path d="M3.5 10a8.75 8.75 0 1 1 1.9 8M3.5 4.75v5.5H9M11 8.5l5 3.5-5 3.5z" />
            </svg> : '回放'}</button>}
          <button className="small-button" aria-label={full ? '退出全屏' : '全屏'} onKeyDown={singlePress} onClick={event => {
            // WebKit 点击按钮可能让光标仍停在被盖住的输入框里。
            event.currentTarget.focus({ preventScroll: true });
            setFull(!full);
          }}>{onPhone ? <svg aria-hidden="true" viewBox="0 0 24 24">
            <path d={full ? 'M4 9h5V4m6 0v5h5m0 6h-5v5m-6 0v-5H4' : 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5'} />
          </svg> : full ? '退出全屏' : '全屏'}</button>
          <div className="map-slot" ref={setMore} />
        </div>
      </div></div>
      {error && <div className="inline-error" role="alert"><span>{error}</span></div>}
      <div className="graph-place">
        <div className="star-map" data-space="graph">
        <LiveMap key={regionId} full={full} showResearch followSelection={!preview} transferring={drop || actions.drag.held?.origin === 'list'}
          toolSlots={{layout, more}} onTidy={canTidy ? tidyUp : undefined}
          leaveFull={()=>setFull(false)}
          {...(preview && here ? { pad:preview, parent:nodes[here], hidePredictions:()=>showAll(true) } : {})}
          scene={regionId} viewportKey={mapKey} tidy={tidy}
          nodes={drawn}
          positions={positions}
          activeNodeId={activeNodeId}
          generating={generating}
          landedId={landedId}
          unfolding={unfolding}
          locate={locate}
          miniMap={full && nodeCount > CROWDED}
          onSelect={select}
          onMove={move}
          spaces={actions}
          meet={controls}
        />
        {!preview && !Object.keys(drawn).length && <span className="map-empty">{onPhone ? '暂无节点' : '把思路拖回这里展开'}</span>}
        </div>
        <ShelfDivider slot={full ? 'full' : 'map'} />
        <FreeShelf actions={actions} drag={drag} active={activeNodeId} onSelect={select} />
      </div>
      {(!onPhone || (!preview && forecasting)) && (drop || nodeCount > 0) && <div className="graph-help">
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
