import { memo, useMemo, useState, type MutableRefObject } from 'react';
import { errorText } from '../../shared/api';
import { Linger } from '../../shared/Linger';
import type { ConversationNode, LayoutPosition } from '../../shared/types';
import { useEvent } from '../../shared/useEvent';
import { RootActions, type RootAction } from '../region/RootActions';
import { Relations, type RelationsProps } from '../relations/Relations';
import type { Search } from '../relations/useRelations';
import type { CapsuleDrag } from '../capsule/useCapsuleDrag';
import { GraphView, type Locate } from './GraphView';
import { ancestorPath } from './layout';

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
  relations: { search: Search | null; stale: boolean };
  onFindRelations: RelationsProps['onFind'];
  onVisit: RelationsProps['onVisit'];
  onCloseRelations: () => void;
  onReplay: () => void;
  onSelect: (nodeId: string) => void;
  onMove: (position: LayoutPosition) => Promise<void>;
  onTidy: () => Promise<void>;
}

/** 节点多到一屏看不全，才需要小地图。 */
const CROWDED = 20;

export const GraphCanvas = memo(function GraphCanvas({
  regionId, nodes, positions, activeNodeId, generating, landedId, unfolding, drop, locate, relations,
  onRootAction, onFindRelations, onVisit, onCloseRelations, onReplay, onSelect, onMove, onTidy,
}: GraphCanvasProps) {
  const [full, setFull] = useState(false);
  const [error, setError] = useState('');
  const nodeCount = Object.keys(nodes).length;
  const steps = useMemo(() => ancestorPath(nodes, activeNodeId).length, [nodes, activeNodeId]);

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
        if (event.key !== 'Escape' || (!full && !relations.search)) return;
        event.preventDefault();
        if (relations.search) onCloseRelations();
        else setFull(false);
      }}
    >
      <div className="section-heading">
        <span>分支图谱</span>
        <span>
          {nodeCount > 0 && <RootActions onOpen={onRootAction} />}
          {nodeCount > 0 && (
            <button
              className="small-button"
              title="在这个区域里，找找谁和当前节点说到了同样的东西"
              onClick={() => onFindRelations(activeNodeId && nodes[activeNodeId] ? activeNodeId : null)}
            >
              寻找联系
            </button>
          )}
          <button className="small-button" onClick={() => void attempt(onTidy)}>重新整理</button>
          {nodeCount > 0 && <button className="small-button" title="从头看这个区域是怎么一步步长成这样的" onClick={onReplay}>回放</button>}
          <button className="small-button" onClick={() => setFull(!full)}>{full ? '退出全屏' : '全屏'}</button>
        </span>
      </div>
      {error && <div className="inline-error" role="alert"><span>{error}</span></div>}
      <div
        className="graph-place"
        onPointerEnter={drop ? (event) => drop.enter({ kind: 'graph' }, event.currentTarget) : undefined}
        onPointerLeave={drop ? drop.leave : undefined}
      >
        <GraphView
          scene={regionId}
          nodes={nodes}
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
        />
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
              onClose={onCloseRelations}
            />
          )}
        </Linger>
      </div>
      <p className="graph-help">
        {drop ? '松手，它就变成这里的一个独立起点。' : `点一下切换过去，双击放大，拖动可以自己摆。${steps ? `亮着的是你走到这里的路，共 ${steps} 步。` : ''}`}
      </p>
    </section>
  );
});
