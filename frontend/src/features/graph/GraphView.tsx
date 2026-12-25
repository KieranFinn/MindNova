import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import {
  Background, Controls, MiniMap, ReactFlow, ReactFlowProvider, ViewportPortal, applyNodeChanges, useReactFlow, useStore,
  type Edge, type NodeChange,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { calm } from '../../shared/motion';
import { MeetZones } from '../merge/MeetZones';
import { useMeet, type MeetRules } from '../merge/useMeet';
import type { LayoutPosition, Placement } from '../../shared/types';
import { arrange, asideRoot, contains } from './aside';
import { GraphNode, type TopicNode } from './GraphNode';
import { NODE_SIZE, ancestorPath, clearSpot, type Point, type Size, type Topic } from './layout';
import { graphClass, reconcile } from './reconcile';
import { EMPTY_STAGE, advance, growsFrom, isBusy, settle } from './stage';
import { useGlide } from './useGlide';
import { chooseViewport, focusViewport, isInView, uncovered, type Covered, type Viewport } from './viewport';

/** 屏幕上的一点对应图谱里的哪个空位，以及落下后在屏幕上占的那一块。 */
export type Locate = (x: number, y: number) => { place: Point; rect: Point & Size };

interface GraphViewProps {
  /** 换了场景就重新决定看哪里；同一个场景里，只有当前节点看不见时才挪过去。 */
  scene: string;
  /** 演的是哪一台戏：同一台里的增减有登场和退场，换一台就整个换掉。不写就和 scene 一样。 */
  cast?: string;
  nodes: Record<string, Topic>;
  positions: LayoutPosition[];
  activeNodeId: string | null;
  generating?: Set<string>;
  /** 刚从外面落进来的节点。 */
  landedId?: string | null;
  /** 刚建好的区域，画布先展开。 */
  unfolding?: boolean;
  miniMap?: boolean;
  /** 位置变化时滑过去要多久，毫秒。 */
  glide?: number;
  onSelect: (nodeId: string) => void;
  /** 哪一边被清单盖住了。盖着的时候只在露出来的地方看，拿掉以后回到原来的视角。 */
  covered?: Covered | null;
  /** 不给就不能拖动。 */
  onMove?: (position: LayoutPosition) => void;
  /** 拖进独立区，或者从那里拖出来。at 是在主图上放手的地方。 */
  onPlace?: (nodeId: string, to: Placement, at?: Point) => void;
  /** 收起独立区。 */
  onFold?: () => void;
  locate?: MutableRefObject<Locate | null>;
  /** 拖到另一个节点上能做什么。不给就只是拖动。 */
  meet?: MeetRules;
}

const nodeTypes = { topic: GraphNode };
const NONE = new Set<string>();
/** 位置变化走多久，和 tokens.css 的 --t-move 一致。 */
const GLIDE = 320;
/** 退场、转实放完再清掉。 */
const SETTLE = 340;

/** 图谱的画布。平时和回放时用的是同一个，看到的样子才一致。 */
export function GraphView(props: GraphViewProps) {
  return <ReactFlowProvider><Canvas {...props} /></ReactFlowProvider>;
}

function Canvas({
  scene, cast = scene, nodes, positions, activeNodeId, generating = NONE, landedId = null,
  unfolding = false, miniMap = false, glide = GLIDE, covered = null, onSelect, onMove, onPlace, onFold, locate, meet,
}: GraphViewProps) {
  const [flowNodes, setFlowNodes] = useState<TopicNode[]>([]);
  const flow = useReactFlow();
  const width = useStore((state) => state.width);
  const height = useStore((state) => state.height);
  const compact = useStore((state) => state.transform[2] < 0.76);
  const viewed = useRef({ cast: '', view: '', moved: false });
  const before = useRef<{ view: string; nodeId: string | null; viewport: Viewport } | null>(null);

  // 画出来之前就要知道谁是新来的，否则第一帧会先闪一下
  const [stored, setStage] = useState(EMPTY_STAGE);
  let stage = stored;
  if (stored.nodes !== nodes || stored.cast !== cast) {
    stage = advance(stored, nodes, cast, landedId);
    setStage(stage);
  }
  const busy = isBusy(stage);
  useEffect(() => {
    if (!busy) return;
    const timer = setTimeout(() => setStage(settle), SETTLE);
    return () => clearTimeout(timer);
  }, [busy, stage.nodes]);

  // 加一，就从手松开的地方滑回原位
  const [returns, setReturns] = useState(0);
  const { places: placed, area, inside } = useMemo(() => {
    void returns;
    return arrange(Object.values(nodes), positions);
  }, [nodes, positions, returns]);
  const { shown, place } = useGlide(placed, {
    births: stage.births, parentOf: (id) => (nodes[id] ? growsFrom(nodes[id], nodes) : null), duration: glide,
  });
  const lastSeen = useRef(new Map<string, Point>());
  const path = useMemo(() => {
    const steps = ancestorPath(nodes, activeNodeId);
    // 走到融合长出来的节点，两个来源也算走过
    const joined = steps.flatMap((node) => node.sources.filter((source) => source.kind === 'merge').map((source) => source.sourceId));
    return new Set([...steps.map((node) => node.id), ...joined]);
  }, [nodes, activeNodeId]);

  const box = useRef<HTMLDivElement>(null);
  const goBack = useCallback((id: string) => {
    const at = flow.getNode(id)?.position;
    if (at) place(id, at);
    // 手可能还没松，先当作已经放下，它才会自己走
    setFlowNodes((current) => current.map((node) => (node.id === id ? { ...node, dragging: false } : node)));
    setReturns((count) => count + 1);
  }, [flow, place]);
  const { meeting, start, drag, stop, cancelled } = useMeet({ flow, canvas: box, rules: meet, onCancel: goBack, scene });
  const metId = meeting?.targetId;

  useEffect(() => {
    const at = (id: string) => shown.get(id) ?? placed.get(id) ?? lastSeen.current.get(id) ?? { x: 0, y: 0 };
    const draw = (node: Topic, leaving: boolean): TopicNode => ({
      id: node.id,
      type: 'topic',
      position: at(node.id),
      width: NODE_SIZE.width,
      height: NODE_SIZE.height,
      selected: node.id === activeNodeId,
      className: [graphClass(path.has(node.id), node.virtual, leaving), node.id === metId && 'meeting'].filter(Boolean).join(' '),
      data: {
        title: node.title, rounds: node.rounds, knowledge: node.knowledgeCount,
        generating: generating.has(node.id), virtual: Boolean(node.virtual),
        root: !node.parentId, locked: Boolean(node.lockedBy),
        entrance: stage.births.get(node.id) ?? 'still', solid: stage.solid.has(node.id),
      },
    });
    const next = [
      ...Object.values(nodes).map((node) => draw(node, false)),
      ...Object.values(stage.leaving).map((node) => draw(node, true)),
    ];
    lastSeen.current = new Map(next.map((node) => [node.id, node.position]));
    setFlowNodes((current) => reconcile(current, next));
  }, [nodes, placed, shown, path, activeNodeId, generating, stage, metId]);

  const edges = useMemo<Edge[]>(() => {
    const all: Record<string, Topic> = { ...stage.leaving, ...nodes };
    return Object.values(all).flatMap((node) => node.sources.filter(({ sourceId }) => all[sourceId]).map(({ sourceId, kind }) => {
      const onPath = path.has(node.id) && path.has(sourceId);
      const leaving = !nodes[node.id] || !nodes[sourceId];
      const across = inside.has(node.id) !== inside.has(sourceId);
      return {
        id: `${sourceId}-${node.id}`,
        source: sourceId,
        target: node.id,
        className: `${graphClass(onPath, node.virtual, leaving)}${stage.solid.has(node.id) ? ' solidifying' : ''}${kind === 'related' ? ' related' : ''}${across ? ' across' : ''}`,
        // 亮着的线在别的线上面，但都在节点下面，不压住字
        zIndex: onPath ? 0 : -1,
      };
    }));
  }, [nodes, path, stage, inside]);

  // 换区域、节点增减、画布大小变了，或者刚整理过：重新决定看哪里。只是换当前节点：看不见时才挪过去
  const nodeCount = placed.size;
  const moved = positions.length > 0;
  useEffect(() => {
    if (!width || !height || !nodeCount) return;
    const size = { width, height };
    const focus = activeNodeId ? placed.get(activeNodeId) : undefined;
    const view = `${scene}:${nodeCount}:${inside.size}:${width}x${height}`;
    const tidied = viewed.current.moved && !moved;
    viewed.current.moved = moved;
    if (viewed.current.view !== view || tidied) {
      const duration = viewed.current.cast === cast && !calm() ? glide : 0;
      viewed.current = { cast, view, moved };
      // 主图不会因为旁边放了东西就缩得看不清；正看着独立区时，主图的边也还露着
      const beside = Boolean(activeNodeId && inside.has(activeNodeId));
      const near = [...placed].filter(([id]) => beside || !inside.has(id) || inside.size === placed.size).map(([, point]) => point);
      void flow.setViewport(chooseViewport(near, focus, size), { duration, interpolate: 'linear' });
      return;
    }
    const move = (viewport: Viewport) => void flow.setViewport(viewport, { duration: calm() ? 0 : GLIDE });
    const open = uncovered(size, covered);
    if (covered) before.current ??= { view, nodeId: activeNodeId, viewport: flow.getViewport() };
    const back = covered ? null : before.current;
    if (!covered) before.current = null;
    // 中途自己点开了别的节点，就以它为准
    if (back?.view === view && back.nodeId === activeNodeId) move(back.viewport);
    else if (focus && !isInView(focus, flow.getViewport(), open)) move(focusViewport(focus, open, flow.getZoom()));
  }, [flow, scene, cast, nodeCount, width, height, activeNodeId, placed, inside, moved, glide, covered]);

  useEffect(() => {
    if (!locate) return;
    locate.current = (x, y) => {
      const center = flow.screenToFlowPosition({ x, y });
      const spot = clearSpot({ x: center.x - NODE_SIZE.width / 2, y: center.y - NODE_SIZE.height / 2 }, placed.values());
      const zoom = flow.getZoom();
      return {
        place: spot,
        rect: { ...flow.flowToScreenPosition(spot), width: NODE_SIZE.width * zoom, height: NODE_SIZE.height * zoom },
      };
    };
    return () => { locate.current = null; };
  }, [locate, flow, placed]);

  /** 放手：在主图里就记下位置；进出独立区就换地方；独立区里由程序排，回到原位。 */
  function drop(id: string, at: Point) {
    const within = Boolean(area && contains(area, at));
    const wasInside = inside.has(id);
    if (!within && !wasInside) {
      place(id, at);
      onMove?.({ nodeId: id, x: at.x, y: at.y });
    } else if (within === wasInside || nodes[id]?.virtual || (wasInside && asideRoot(nodes, id) !== id)) {
      goBack(id);
    } else {
      place(id, at);
      onPlace?.(id, within ? 'independent' : 'main', within ? undefined : at);
    }
  }

  const onNodesChange = useCallback((changes: NodeChange<TopicNode>[]) => {
    // 只接受移动和尺寸；选中由当前节点决定，节点也不能在这里被按键删掉
    const allowed = changes.filter((change) => (
      change.type === 'dimensions' || (change.type === 'position' && !cancelled(change.id))
    ));
    if (allowed.length) setFlowNodes((current) => applyNodeChanges(allowed, current));
  }, [cancelled]);

  return (
    <div
      ref={box}
      className={['graph-canvas', compact && 'compact', unfolding && 'unfold', meeting && 'meeting'].filter(Boolean).join(' ')}
      data-testid="graph-canvas"
    >
      <ReactFlow
        nodes={flowNodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onNodeClick={(_, node) => { if (nodes[node.id]) onSelect(node.id); }}
        onNodeDoubleClick={(_, node) => {
          void flow.setViewport(focusViewport(node.position, { width, height }), { duration: calm() ? 0 : GLIDE });
        }}
        onNodeDragStart={(_, node) => start(node.id)}
        onNodeDrag={(event) => drag(event as unknown as MouseEvent | TouchEvent)}
        onNodeDragStop={(event, node) => {
          const outcome = stop(event as unknown as MouseEvent | TouchEvent);
          if (outcome === 'back') goBack(node.id);
          if (outcome !== 'free') return;
          drop(node.id, { x: node.position.x, y: node.position.y });
        }}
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
        <Background gap={24} size={1.5} />
        <Controls showInteractive={false} orientation="horizontal" />
        {miniMap && <MiniMap pannable zoomable />}
        {area && (
          <ViewportPortal>
            <div className="aside-area" style={{ transform: `translate(${area.x}px, ${area.y}px)`, width: area.width, height: area.height }}>
              {onFold
                ? <button type="button" className="aside-head" aria-expanded="true" onClick={onFold}>独立区 {inside.size} ▾</button>
                : <span className="aside-head">独立区 {inside.size}</span>}
            </div>
          </ViewportPortal>
        )}
      </ReactFlow>
      {meeting?.open && <MeetZones meeting={meeting} />}
    </div>
  );
}
