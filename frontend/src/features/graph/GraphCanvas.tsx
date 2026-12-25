import { memo, useMemo, useState } from 'react';
import { errorText } from '../../shared/api';
import type { ConversationNode, LayoutPosition } from '../../shared/types';
import { useEvent } from '../../shared/useEvent';
import { RootActions, type RootAction } from '../region/RootActions';
import { GraphView } from './GraphView';
import { ancestorPath } from './layout';

interface GraphCanvasProps {
  regionId: string;
  nodes: Record<string, ConversationNode>;
  positions: LayoutPosition[];
  activeNodeId: string | null;
  generating: Set<string>;
  onRootAction: (action: RootAction) => void;
  onReplay: () => void;
  onSelect: (nodeId: string) => void;
  onMove: (position: LayoutPosition) => Promise<void>;
  onTidy: () => Promise<void>;
}

/** 节点多到一屏看不全，才需要小地图。 */
const CROWDED = 20;

export const GraphCanvas = memo(function GraphCanvas({
  regionId, nodes, positions, activeNodeId, generating, onRootAction, onReplay, onSelect, onMove, onTidy,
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
      className={`graph-section ${full ? 'graph-full' : ''}`}
      data-region-id={regionId}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !full) return;
        event.preventDefault();
        setFull(false);
      }}
    >
      <div className="section-heading">
        <span>分支图谱</span>
        <span>
          {nodeCount > 0 && <RootActions onOpen={onRootAction} />}
          <button className="small-button" onClick={() => void attempt(onTidy)}>重新整理</button>
          {nodeCount > 0 && <button className="small-button" title="从头看这个区域是怎么一步步长成这样的" onClick={onReplay}>回放</button>}
          <button className="small-button" onClick={() => setFull(!full)}>{full ? '退出全屏' : '全屏'}</button>
        </span>
      </div>
      {error && <div className="inline-error" role="alert"><span>{error}</span></div>}
      <GraphView
        scene={regionId}
        nodes={nodes}
        positions={positions}
        activeNodeId={activeNodeId}
        generating={generating}
        miniMap={full && nodeCount > CROWDED}
        onSelect={select}
        onMove={move}
      />
      <p className="graph-help">点一下切换过去，双击放大，拖动可以自己摆。亮着的是你走到这里的路，共 {steps} 步。</p>
    </section>
  );
});
