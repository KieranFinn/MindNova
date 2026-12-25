import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background, Controls, MiniMap, ReactFlow, ReactFlowProvider, applyNodeChanges, useReactFlow, useStore,
  type Edge, type NodeChange,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { errorText } from '../../shared/api';
import type { ConversationNode, LayoutPosition } from '../../shared/types';
import { useEvent } from '../../shared/useEvent';
import { RootActions, type RootAction } from '../region/RootActions';
import { GraphNode, type TopicNode } from './GraphNode';
import { NODE_SIZE, ancestorPath, placeNodes } from './layout';
import { graphClass, reconcile } from './reconcile';
import { chooseViewport, focusViewport, isInView } from './viewport';

interface GraphCanvasProps {
  regionId: string;
  nodes: Record<string, ConversationNode>;
  positions: LayoutPosition[];
  activeNodeId: string | null;
  generating: Set<string>;
  onRootAction: (action: RootAction) => void;
  onSelect: (nodeId: string) => void;
  onMove: (position: LayoutPosition) => Promise<void>;
  onTidy: () => Promise<void>;
}

const nodeTypes = { topic: GraphNode };
/** 节点多到一屏看不全，才需要小地图。 */
const CROWDED = 20;

export const GraphCanvas = memo(function GraphCanvas(props: GraphCanvasProps) {
  return <ReactFlowProvider><Graph {...props} /></ReactFlowProvider>;
});

function Graph({ regionId, nodes, positions, activeNodeId, generating, onRootAction, onSelect, onMove, onTidy }: GraphCanvasProps) {
  const [flowNodes, setFlowNodes] = useState<TopicNode[]>([]);
  const [full, setFull] = useState(false);
  const [error, setError] = useState('');
  const flow = useReactFlow();
  const width = useStore((state) => state.width);
  const height = useStore((state) => state.height);
  const compact = useStore((state) => state.transform[2] < 0.76);
  const viewed = useRef('');

  const placed = useMemo(() => placeNodes(Object.values(nodes), positions), [nodes, positions]);
  const path = useMemo(() => new Set(ancestorPath(nodes, activeNodeId).map((node) => node.id)), [nodes, activeNodeId]);

  useEffect(() => {
    const next = Object.values(nodes).map((node): TopicNode => ({
      id: node.id,
      type: 'topic',
      position: placed.get(node.id) ?? { x: 0, y: 0 },
      width: NODE_SIZE.width,
      height: NODE_SIZE.height,
      selected: node.id === activeNodeId,
      className: graphClass(path.has(node.id), node.virtual),
      data: {
        title: node.title, rounds: node.rounds, knowledge: node.knowledgeCount,
        generating: generating.has(node.id), virtual: Boolean(node.virtual),
        root: !node.parentId,
      },
    }));
    setFlowNodes((current) => reconcile(current, next));
  }, [nodes, placed, path, activeNodeId, generating]);

  const edges = useMemo<Edge[]>(() => Object.values(nodes).filter((node) => node.parentId && nodes[node.parentId]).map((node) => ({
    id: `${node.parentId}-${node.id}`,
    source: node.parentId!,
    target: node.id,
    className: graphClass(path.has(node.id), node.virtual),
    zIndex: path.has(node.id) ? 1 : 0,
  })), [nodes, path]);

  // 换区域、节点增减、画布大小变了：重新决定看哪里。只是换当前节点：看不见时才挪过去
  const nodeCount = placed.size;
  useEffect(() => {
    if (!width || !height || !nodeCount) return;
    const size = { width, height };
    const focus = activeNodeId ? placed.get(activeNodeId) : undefined;
    const scene = `${regionId}:${nodeCount}:${width}x${height}`;
    if (viewed.current !== scene) {
      viewed.current = scene;
      void flow.setViewport(chooseViewport([...placed.values()], focus, size));
    } else if (focus && !isInView(focus, flow.getViewport(), size)) {
      void flow.setViewport(focusViewport(focus, size, flow.getZoom()), { duration: 250 });
    }
  }, [flow, regionId, nodeCount, width, height, activeNodeId, placed]);

  const onNodesChange = useCallback((changes: NodeChange<TopicNode>[]) => {
    // 只接受移动和尺寸；选中由当前节点决定，节点也不能在这里被按键删掉
    const allowed = changes.filter((change) => change.type === 'position' || change.type === 'dimensions');
    if (allowed.length) setFlowNodes((current) => applyNodeChanges(allowed, current));
  }, []);

  const attempt = useEvent(async (work: () => Promise<void>) => {
    setError('');
    try {
      await work();
    } catch (cause) {
      setError(errorText(cause, '位置保存失败'));
    }
  });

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
          <button className="small-button" onClick={() => setFull(!full)}>{full ? '退出全屏' : '全屏'}</button>
        </span>
      </div>
      {error && <div className="inline-error" role="alert"><span>{error}</span></div>}
      <div className={`graph-canvas${compact ? ' compact' : ''}`} data-testid="graph-canvas">
        <ReactFlow
          nodes={flowNodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onNodeClick={(_, node) => {
            if (node.data.virtual) setFull(false);
            onSelect(node.id);
          }}
          onNodeDoubleClick={(_, node) => {
            void flow.setViewport(focusViewport(node.position, { width, height }), { duration: 250 });
          }}
          onNodeDragStop={(_, node) => {
            void attempt(() => onMove({ nodeId: node.id, x: node.position.x, y: node.position.y }));
          }}
          nodesConnectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          deleteKeyCode={null}
          selectionKeyCode={null}
          multiSelectionKeyCode={null}
          zoomOnDoubleClick={false}
          minZoom={0.2}
          maxZoom={1.8}
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={22} size={1.5} />
          <Controls showInteractive={false} orientation="horizontal" />
          {full && nodeCount > CROWDED && <MiniMap pannable zoomable />}
        </ReactFlow>
      </div>
      <p className="graph-help">点一下切换过去，双击放大，拖动可以自己摆。亮着的是你走到这里的路，共 {path.size} 步。</p>
    </section>
  );
}
