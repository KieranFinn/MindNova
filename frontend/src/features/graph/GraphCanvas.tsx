import { memo, useCallback, useMemo, useState, type MutableRefObject } from 'react';
import { errorText } from '../../shared/api';
import { Hint, useTip } from '../../shared/Hint';
import { Linger } from '../../shared/Linger';
import { preferences } from '../../shared/preferences';
import { LensView } from '../views/LensView';
import type { Lens, ConversationNode, LayoutPosition, Placement } from '../../shared/types';
import { useEvent } from '../../shared/useEvent';
import { RootActions, type RootAction } from '../region/RootActions';
import { Relations, type RelationsProps } from '../relations/Relations';
import type { Search } from '../relations/useRelations';
import type { MeetRules } from '../merge/useMeet';
import type { CapsuleDrag } from '../capsule/useCapsuleDrag';
import { asideRoot } from './aside';
import { GraphView, type Locate } from './GraphView';
import { ancestorPath, type Point } from './layout';

interface GraphCanvasProps {
  regionId: string;
  nodes: Record<string, ConversationNode>;
  positions: LayoutPosition[];
  activeNodeId: string | null;
  generating: Set<string>;
  landedId: string | null;
  unfolding: boolean;
  /** 手里拿着灵感胶囊时才有：这里可以放。 */
  drop: Pick<CapsuleDrag, 'enter' | 'leave'> & { over: boolean } | null;
  locate: MutableRefObject<Locate | null>;
  onRootAction: (action: RootAction) => void;
  relations: { search: Search | null; stale: boolean; revision: number; onChange: () => void };
  onFindRelations: RelationsProps['onFind'];
  onVisit: RelationsProps['onVisit'];
  onCloseRelations: () => void;
  meet: MeetRules;
  /** 不拖也能融合：给当前节点另选一个。 */
  onPartner: () => void;
  onReplay: () => void;
  onSelect: (nodeId: string) => void;
  onMove: (position: LayoutPosition) => Promise<void>;
  onTidy: () => Promise<void>;
  onPlace: (nodeIds: string[], to: Placement, at?: Point) => void;
}

/** 节点多到一屏看不全，才需要小地图。 */
const CROWDED = 20;
const FOLDED = 'mindnova_aside_folded_';

export const GraphCanvas = memo(function GraphCanvas({
  regionId, nodes, positions, activeNodeId, generating, landedId, unfolding, drop, locate, relations,
  onRootAction, onFindRelations, onVisit, onCloseRelations, meet, onPartner, onReplay, onSelect, onMove, onTidy, onPlace,
}: GraphCanvasProps) {
  const [chosen, setView] = useState<Lens | 'explore'>('explore');
  // 胶囊拖入始终是一个真实的探索起点，临时显示原图来接住它。
  const view = drop ? 'explore' : chosen;
  const [full, setFull] = useState(false);
  const [error, setError] = useState('');
  const nodeCount = Object.keys(nodes).length;
  const here = activeNodeId && nodes[activeNodeId] ? activeNodeId : null;
  const steps = useMemo(() => ancestorPath(nodes, activeNodeId).length, [nodes, activeNodeId]);
  const tip = useTip();

  // 独立区可以收起。正在看的就在里面时，总是展开
  const [folded, setFolded] = useState(() => preferences.getItem(FOLDED + regionId) === '1');
  const fold = useCallback((next: boolean) => {
    preferences.setItem(FOLDED + regionId, next ? '1' : '0');
    setFolded(next);
  }, [regionId]);
  const away = useMemo(() => new Set(Object.keys(nodes).filter((id) => asideRoot(nodes, id))), [nodes]);
  const home = here && asideRoot(nodes, here);
  const hiding = folded && away.size > 0 && !home;
  const drawn = useMemo(
    () => (hiding ? Object.fromEntries(Object.entries(nodes).filter(([id]) => !away.has(id))) : nodes), [hiding, nodes, away],
  );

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
  const move = useEvent((position: LayoutPosition) => void attempt(() => onMove(position)));

  return (
    <section
      className={['graph-section', full && 'graph-full', drop && 'receiving', drop?.over && 'over'].filter(Boolean).join(' ')}
      data-region-id={regionId}
      onKeyDown={(event) => {
        if ((event.target as HTMLElement).closest('dialog')) return;
        if (event.key !== 'Escape' || (!full && !relations.search)) return;
        event.preventDefault();
        if (relations.search) onCloseRelations();
        else setFull(false);
      }}
    >
      <div className="section-heading">
        <span>分支图谱</span>
        <span>
          {view === 'explore' && <button className="small-button" onClick={() => void attempt(onTidy)}>重新整理</button>}
          {nodeCount > 0 && <button className="small-button" title={tip('从头看这个区域是怎么一步步长成这样的')} onClick={onReplay}>回放</button>}
          <button className="small-button" onClick={() => setFull(!full)}>{full ? '退出全屏' : '全屏'}</button>
        </span>
      </div>
      {nodeCount > 0 && <div className="view-switch" role="group" aria-label="图谱视图">
        {([['explore', '探索路径'], ['hierarchy', '知识层级'], ['network', '关系网']] as const).map(([key, label]) => (
          <button type="button" key={key} aria-pressed={view === key} onClick={() => {
            setView(key); setError(''); onCloseRelations();
          }}>{label}</button>
        ))}
      </div>}
      {nodeCount > 0 && view === 'explore' && (
        <div className="graph-actions">
          <RootActions onOpen={onRootAction} />
          <button className="small-button" disabled={!here} title={tip('把当前节点和另一个放在一起，长出新节点')} onClick={onPartner}>⋎ 融合</button>
          <button
            className="small-button"
            title={tip('在这个区域里，找找谁和当前节点说到了同样的东西')}
            onClick={() => onFindRelations(here)}
          >
            寻找联系
          </button>
          <button
            className="small-button"
            disabled={!here || Boolean(nodes[here].virtual)}
            title={tip('单独摆在右边。归属、连线和能看到的对话都不变')}
            onClick={() => onPlace([home ?? here!], home ? 'main' : 'independent')}
          >
            {home ? '放回图谱' : '放到独立区'}
          </button>
        </div>
      )}
      {error && <div className="inline-error" role="alert"><span>{error}</span></div>}
      <div
        className="graph-place"
        onPointerEnter={drop ? (event) => drop.enter({ kind: 'graph' }, event.currentTarget) : undefined}
        onPointerLeave={drop ? drop.leave : undefined}
      >
        {view !== 'explore' ? <LensView
          key={regionId + ':' + view} {...{ regionId, view, nodes, here, full, generating }}
          revision={relations.revision} onSelect={select} onFind={() => onFindRelations(here)}
          onVisit={(...args) => { setFull(false); onVisit(...args); }} covered={Boolean(relations.search)}
        /> : <GraphView
          scene={regionId} viewportKey={regionId + ':explore'}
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
          onPlace={(nodeId, to, at) => onPlace([nodeId], to, at)}
          onFold={() => fold(true)}
          meet={meet}
        />}
        {view === 'explore' && hiding && (
          <button type="button" className="aside-tab" aria-expanded="false" onClick={() => fold(false)}>独立区 {away.size} ▸</button>
        )}
        <Linger duration={320}>
          {relations.search && (
            <Relations
              {...relations}
              search={relations.search}
              nodes={nodes}
              onFind={onFindRelations}
              onVisit={(...spot) => {
                setFull(false);
                onVisit(...spot);
              }}
              onMerge={(fromId, toId) => meet.onMeet(fromId, toId, 'merge')}
              why={meet.why}
              onClose={onCloseRelations}
            />
          )}
        </Linger>
      </div>
      {view === 'explore' && <div className="graph-help">
        {drop ? <Hint id="graph.drop">松手，它就变成这里的一个独立起点。</Hint> : (
          <>
            <Hint id="graph.moves">点一下切换过去，双击放大。拖动可以自己摆，拖到另一个节点上停一下，可以融合。</Hint>
            {steps > 0 && <Hint id="graph.path">亮着的是你走到这里的路，共 {steps} 步。</Hint>}
            {away.size > 0 && !hiding && <Hint id="graph.aside">独立区里的只是先放一边，还能照常打开。拖出来就回到图谱。</Hint>}
          </>
        )}
      </div>}
    </section>
  );
});
