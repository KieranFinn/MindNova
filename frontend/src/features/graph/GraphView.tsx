import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background, Controls, MiniMap, ReactFlow, ReactFlowProvider, applyNodeChanges, useReactFlow, useStore,
  type Edge, type NodeChange,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { LayoutPosition } from '../../shared/types';
import { GraphNode, type TopicNode } from './GraphNode';
import { NODE_SIZE, ancestorPath, placeNodes, type Topic } from './layout';
import { graphClass, reconcile } from './reconcile';
import { useGlide } from './useGlide';
import { chooseViewport, focusViewport, isInView } from './viewport';

interface GraphViewProps {
  /** 换了场景就重新决定看哪里；同一个场景里，只有当前节点看不见时才挪过去。 */
  scene: string;
  nodes: Record<string, Topic>;
  positions: LayoutPosition[];
  activeNodeId: string | null;
  generating?: Set<string>;
  miniMap?: boolean;
  /** 位置变化时滑过去要多久，毫秒。平时不滑，自己摆的时候才跟手。 */
  glide?: number;
  onSelect: (nodeId: string) => void;
  /** 不给就不能拖动。 */
  onMove?: (position: LayoutPosition) => void;
}

const nodeTypes = { topic: GraphNode };
const NONE = new Set<string>();

/** 图谱的画布。平时和回放时用的是同一个，看到的样子才一致。 */
export function GraphView(props: GraphViewProps) {
  return <ReactFlowProvider><Canvas {...props} /></ReactFlowProvider>;
}

function Canvas({
  scene, nodes, positions, activeNodeId, generating = NONE, miniMap = false, glide = 0, onSelect, onMove,
}: GraphViewProps) {
  const [flowNodes, setFlowNodes] = useState<TopicNode[]>([]);
  const flow = useReactFlow();
  const width = useStore((state) => state.width);
  const height = useStore((state) => state.height);
  const compact = useStore((state) => state.transform[2] < 0.76);
  const viewed = useRef('');

  const placed = useMemo(() => placeNodes(Object.values(nodes), positions), [nodes, positions]);
  const shown = useGlide(placed, (id) => nodes[id]?.parentId ?? null, glide);
  const path = useMemo(() => new Set(ancestorPath(nodes, activeNodeId).map((node) => node.id)), [nodes, activeNodeId]);

  useEffect(() => {
    const next = Object.values(nodes).map((node): TopicNode => ({
      id: node.id,
      type: 'topic',
      position: shown.get(node.id) ?? placed.get(node.id) ?? { x: 0, y: 0 },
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
  }, [nodes, placed, shown, path, activeNodeId, generating]);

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
    const current = `${scene}:${nodeCount}:${width}x${height}`;
    if (viewed.current !== current) {
      const first = !viewed.current;
      viewed.current = current;
      void flow.setViewport(chooseViewport([...placed.values()], focus, size), { duration: first ? 0 : glide });
    } else if (focus && !isInView(focus, flow.getViewport(), size)) {
      void flow.setViewport(focusViewport(focus, size, flow.getZoom()), { duration: 250 });
    }
  }, [flow, scene, nodeCount, width, height, activeNodeId, placed, glide]);

  const onNodesChange = useCallback((changes: NodeChange<TopicNode>[]) => {
    // 只接受移动和尺寸；选中由当前节点决定，节点也不能在这里被按键删掉
    const allowed = changes.filter((change) => change.type === 'position' || change.type === 'dimensions');
    if (allowed.length) setFlowNodes((current) => applyNodeChanges(allowed, current));
  }, []);

  return (
    <div className={`graph-canvas${compact ? ' compact' : ''}`} data-testid="graph-canvas">
      <ReactFlow
        nodes={flowNodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onNodeClick={(_, node) => onSelect(node.id)}
        onNodeDoubleClick={(_, node) => {
          void flow.setViewport(focusViewport(node.position, { width, height }), { duration: 250 });
        }}
        onNodeDragStop={(_, node) => onMove?.({ nodeId: node.id, x: node.position.x, y: node.position.y })}
        nodesDraggable={Boolean(onMove)}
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
        {miniMap && <MiniMap pannable zoomable />}
      </ReactFlow>
    </div>
  );
}
