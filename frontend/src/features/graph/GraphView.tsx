import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import {
  Background, Position, ReactFlow, ReactFlowProvider, ViewportPortal, applyNodeChanges, useReactFlow, useStore,
  type NodeChange, type NodeMouseHandler, type EdgeMouseHandler,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { NetworkWire } from '../views/NetworkWire';
import type { Wire } from '../views/projection';
import { useEvent } from '../../shared/useEvent';
import { calm, play, timing } from '../../shared/motion';
import { canReadResearch, inMacPreview } from '../../shared/shell';
import { MeetZones } from '../merge/MeetZones';
import { useMeet, type MeetRules } from '../merge/useMeet';
import type { LayoutPosition } from '../../shared/types';
import type { SpaceActions } from '../../app/useSpaceActions';
import { pointerOf } from '../space/targets';
import { arrange } from './aside';
import { GraphTools } from './GraphTools';
import { BranchEdge } from './BranchEdge';
import { prepareEdges } from './edges';
import { originalPoint, overviewCamera, room, type Overview } from './mapOverview';
import { focusCamera } from './focusTree';
import { GraphNode, type TopicNode } from './GraphNode';
import { NODE_SIZE, ancestorPath, clearSpot, type Point, type Size, type Topic } from './layout';
import { graphClass, reconcile } from './reconcile';
import { advance, growsFrom } from './stage';
import { REST, timeStage } from './stageClock';
import { useCamera } from './useCamera';
import { relocate } from './glide';
import { useGlide } from './useGlide';
import { readView, saveView } from './viewMemory';
import { chooseViewport, distant, focusViewport, hasUpwardCurve, isInView, uncovered, type Covered, type Viewport } from './viewport';

/** 屏幕上的一点对应图谱里的哪个空位，以及落下后在屏幕上占的那一块。 */
export type Locate = (x: number, y: number) => { place: Point; rect: Point & Size };

interface GraphViewProps {
  /** 换了场景就重新决定看哪里；同一个场景里，只有当前节点看不见时才挪过去。 */
  scene: string;
  /** 演的是哪一台戏：同一台里的增减有登场和退场，换一台就整个换掉。不写就和 scene 一样。 */
  cast?: string;
  nodes: Record<string, Topic>;
  positions: LayoutPosition[];
  /** 聚焦时 positions 是局部排版，重新整理要看原图是否有手动坐标。 */
  moved?: boolean;
  activeNodeId: string | null;
  generating?: Set<string>;
  /** 本机工作区才可展示已经授权下发的资料计数，回放及跟学默认关闭。 */
  showResearch?: boolean;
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
  spaces?: SpaceActions;
  locate?: MutableRefObject<Locate | null>;
  /** 拖到另一个节点上能做什么。不给就只是拖动。 */
  meet?: MeetRules;
  wires?: Wire[];
  onWire?: (key: string) => void;
  viewportKey?: string;
  layoutSize?: Size;
  localTree?: 'rows' | 'wide';
  cameraId?: string;
  overview?: Overview;
  dock?: HTMLElement | null;
}

const panelOf = (box: HTMLElement | null) => box?.closest('.graph-full') ? 'full' : 'side';
const edgeTypes = { network: NetworkWire, focus: BranchEdge, branch: BranchEdge };
const nodeTypes = { topic: GraphNode };
const NONE = new Set<string>();
/** 小图直接画完。大图保留完整排版、拖动与小地图数据，只挂载视口内的节点和相交的连线。 */
const VIEWPORT_LIMIT = 320;
// GraphNode 的上下接口各宽高 1px，居中压在卡片边缘。即使端点不在视口，连线也能准确落到它上面。
const HANDLE_X = (NODE_SIZE.width - 1) / 2;
const HANDLES: TopicNode['handles'] = [
  { type: 'target', position: Position.Top, x: HANDLE_X, y: -0.5, width: 1, height: 1 },
  { type: 'source', position: Position.Bottom, x: HANDLE_X, y: NODE_SIZE.height - 0.5, width: 1, height: 1 },
];

/** 图谱的画布。平时和回放时用的是同一个，看到的样子才一致。 */
export function GraphView(props: GraphViewProps) {
  return <ReactFlowProvider><Canvas {...props} /></ReactFlowProvider>;
}

function Canvas({
  scene, cast = scene, nodes, positions, moved = positions.length > 0, activeNodeId, generating = NONE, landedId = null, showResearch = false,
  unfolding = false, miniMap = false, glide = timing.move, covered = null, onSelect, onMove, spaces, locate, meet, wires, onWire, viewportKey, layoutSize, localTree, cameraId, overview, dock,
}: GraphViewProps) {
  const research = showResearch && canReadResearch() && !inMacPreview();
  const [flowNodes, setFlowNodes] = useState<TopicNode[]>([]);
  const flow = useReactFlow();
  // 切全屏时，绘制新列和定位使用同一次测量，避免下一帧再按画布的内部尺寸纠正。
  const width = useStore(state => state.width && (layoutSize?.width ?? state.width));
  const height = useStore(state => state.height && (layoutSize?.height ?? state.height));
  const compact = useStore((state) => state.transform[2] < (overview ? .87 : .76));
  const viewed = useRef({ cast: '', view: '', plane: '', height: 0, moved: false, key: viewportKey });
  const camera = useCamera(flow, glide);
  const { move, current: currentView } = camera;
  const before = useRef<{ from: typeof viewed.current; nodeId: string | null; viewport: Viewport } | null>(null);

  // 画出来之前就要知道谁是新来的，否则第一帧会先闪一下
  const beat = calm() ? 0 : Math.min(timing.move, glide);
  const [stored, setStage] = useState(REST);
  let stage = stored;
  if (stored.nodes !== nodes || stored.cast !== cast || (Number.isFinite(stored.next) && stored.beat !== beat)) {
    const next = stored.nodes === nodes && stored.cast === cast ? stored : advance(stored, nodes, cast, landedId);
    stage = timeStage(next, stored, performance.now(), beat);
    setStage(stage);
  }
  const expiry = stage.next;
  useEffect(() => {
    if (!Number.isFinite(expiry)) return;
    const timer = setTimeout(() => {
      const now = Math.max(performance.now(), expiry);
      setStage(current => timeStage(current, current, now, current.beat));
    }, Math.max(0, expiry - performance.now()));
    return () => clearTimeout(timer);
  }, [expiry]);

  const { places: placed, area, inside } = useMemo(() => {
    if (overview) return { places: overview.places, area: null, inside: NONE };
    return arrange(Object.values(nodes), positions);
  }, [nodes, positions, overview]);
  const onFrame = useCallback((points: Map<string, Point>) => {
    setFlowNodes(current => relocate(current, points));
  }, []);
  const { shown, place } = useGlide(placed, {
    onFrame,
    births: stage.births, parentOf: (id) => (nodes[id] ? growsFrom(nodes[id], nodes) : null), duration: overview && placed.size > VIEWPORT_LIMIT ? 0 : glide,
    plane: overview ? 'overview:' + overview.layoutKey : cast,
  });
  const path = useMemo(() => {
    const steps = ancestorPath(nodes, activeNodeId);
    // 走到融合长出来的节点，两个来源也算走过
    const joined = steps.flatMap((node) => node.sources.filter((source) => source.kind === 'merge').map((source) => source.sourceId));
    return new Set([...steps.map((node) => node.id), ...joined]);
  }, [nodes, activeNodeId]);

  const box = useRef<HTMLDivElement>(null);
  const cancelMove = spaces?.drag.cancel;
  const goBack = useCallback((id: string) => {
    cancelMove?.();
    const at = flow.getNode(id)?.position;
    if (at) place(id, at, true);
    // 手可能还没松，先当作已经放下，它才会自己走
    setFlowNodes((current) => current.map((node) => (node.id === id ? { ...node, dragging: false } : node)));
  }, [flow, place, cancelMove]);
  const { meeting, start, drag, stop, cancelled } = useMeet({
    canvas: box, rules: meet, onCancel: goBack, scene: overview ? scene + ':' + overview.layoutKey : scene,
  });
  const metId = meeting?.targetId;
  // 从末帧直接回到开头时，大量节点仍在退场。直到下一批图形真正接替它们之前都继续裁剪。
  const largeTree = !wires && (flowNodes.length > VIEWPORT_LIMIT
    || placed.size + Object.keys(stage.leaving).length > VIEWPORT_LIMIT);
  const viewportOnly = useMemo(() => largeTree && !hasUpwardCurve(nodes, placed, (node, id) =>
    id === node.parentId && overview?.routes.get(node.id)?.kind === 'turn'
      && !overview.moved.has(node.id) && !overview.moved.has(id)), [largeTree, nodes, placed, overview]);

  useLayoutEffect(() => {
    const points = shown.current;
    const draw = (node: Topic, leaving: boolean, last?: Point): TopicNode => ({
      id: node.id,
      type: 'topic',
      position: points.get(node.id) ?? last ?? { x: 0, y: 0 },
      width: NODE_SIZE.width,
      height: NODE_SIZE.height,
      ...(viewportOnly ? { measured: NODE_SIZE, handles: HANDLES } : {}),
      selected: node.id === activeNodeId,
      draggable: node.groupSize ? false : undefined,
      className: [graphClass(path.has(node.id), node.virtual, leaving), node.id === metId && 'meeting', overview?.parents.has(node.id) && 'branch-heading'].filter(Boolean).join(' '),
      data: {
        title: node.title, rounds: node.rounds, knowledge: node.knowledgeCount,
        researchCount: research ? node.researchCount : undefined,
        generating: generating.has(node.id), virtual: Boolean(node.virtual),
        groupSize: node.groupSize, foldedCount: node.foldedCount,
        root: !node.parentId && !wires && !node.groupSize, locked: Boolean(node.lockedBy),
        entrance: stage.births.get(node.id) ?? 'still', solid: stage.solid.has(node.id),
      },
    });
    const next = Object.values(nodes).map(node => draw(node, false));
    const leaving = Object.values(stage.leaving);
    setFlowNodes(current => {
      if (!leaving.length) return reconcile(current, next);
      const last = new Map(current.map(node => [node.id, node.position]));
      return reconcile(current, next.concat(leaving.map(node => draw(node, true, last.get(node.id)))));
    });
  }, [nodes, shown, path, activeNodeId, generating, stage, metId, wires, viewportOnly, research, overview]);

  const selectEdges = useMemo(() => prepareEdges(stage, inside, wires, overview, localTree === 'rows'),
    [stage, inside, wires, overview, localTree]);
  const edges = useMemo(() => selectEdges(path, activeNodeId), [selectEdges, path, activeNodeId]);

  // 换区域、节点增减、画布大小变了，或者刚整理过：重新决定看哪里。只是换当前节点：看不见时才挪过去
  const nodeCount = placed.size;
  const open = useMemo(() => uncovered({ width, height }, covered), [width, height, covered]);
  const active = activeNodeId ? placed.get(activeNodeId) : undefined;
  useLayoutEffect(() => {
    if (!width || !height || !nodeCount) return;
    const visible = overview && !overview.docked ? { ...open, height: open.height - 46 } : open;
    const focus = (cameraId && placed.get(cameraId)) || active;
    // 定位和左栏选择共用一个视口。局部树和回放仍按各自的场景换布局。
    const layout = localTree || !viewportKey ? scene : viewportKey;
    const plane = `${layout}:${nodeCount}:${inside.size}:${width}:${overview?.layoutKey ?? localTree ?? ''}`;
    const view = `${plane}:${height}:${overview ? covered ?? '' : ''}`;
    const last = viewed.current;
    const tidied = last.key === viewportKey && last.moved && !moved;
    viewed.current = { cast, view, plane, height, moved, key: viewportKey };
    if (tidied) saveView(viewportKey, { side: undefined, full: undefined });
    if (covered) before.current ??= { from: last, nodeId: activeNodeId, viewport: currentView() };
    const back = !covered && !tidied && before.current?.nodeId === activeNodeId ? before.current : null;
    if (!covered || tidied) before.current = null;
    // 读完说明后画布可能多出一行空间。布局没变就回到原位，缩小后仍需看得到目标。
    if (back?.from.plane === plane && (height >= back.from.height || (focus && isInView(focus, back.viewport, visible)))) {
      return move(back.viewport, overview ? 0 : glide);
    }
    if (last.view !== view || tidied || back) {
      const duration = !overview && !localTree && last.cast === cast ? glide : 0;
      const saved = covered ? undefined : readView(viewportKey)?.[panelOf(box.current)];
      const old = saved?.view === view ? saved.position : undefined;
      // 切换窗口前刚刚换了焦点时，保留倍率，按现在的节点重算位置。
      if (old && (!focus || isInView(focus, old, visible))) return move(old, duration);
      if (overview) return move(overviewCamera(overview, focus, open, old?.zoom), 0);
      if (old && focus) return move(focusViewport(focus, open, old.zoom), duration);
      // 只有普通图和局部树需要遍历节点计算边界。
      const beside = Boolean(activeNodeId && inside.has(activeNodeId));
      const near = [...placed].filter(([id]) => beside || !inside.has(id) || inside.size === placed.size).map(([, point]) => point);
      return move(localTree ? focusCamera(near, focus, open) : chooseViewport(near, focus, open), duration);
    }
    const current = currentView();
    if (!focus || isInView(focus, current, visible)) return;
    const jump = viewportKey && distant(focus, flow.getViewport(), visible);
    const target = overview ? overviewCamera(overview, focus, open, current.zoom) : focusViewport(focus, open, current.zoom);
    move(target, jump ? 0 : glide);
    if (!jump || !glide || calm()) return;
    const frame = requestAnimationFrame(() => {
      const card = box.current?.querySelector<HTMLElement>('.react-flow__node.selected .enter-still .graph-node');
      if (card?.dataset.spaceNode === activeNodeId) play(card, [{ scale: 1.04 }, { scale: 1 }], { id: 'arrive', duration: timing.quick });
    });
    return () => cancelAnimationFrame(frame);
  }, [move, currentView, flow, scene, cast, nodeCount, width, height, open, activeNodeId, active, placed, inside, moved, glide, covered, viewportKey, localTree, cameraId, overview]);

  useEffect(() => {
    if (!locate) return;
    locate.current = (x, y) => {
      const center = flow.screenToFlowPosition({ x, y });
      const spot = clearSpot({ x: center.x - NODE_SIZE.width / 2, y: center.y - NODE_SIZE.height / 2 }, placed.values());
      const zoom = flow.getZoom();
      return {
        place: overview ? originalPoint(nodes, positions, overview, spot) : spot,
        rect: { ...flow.flowToScreenPosition(spot), width: NODE_SIZE.width * zoom, height: NODE_SIZE.height * zoom },
      };
    };
    return () => { locate.current = null; };
  }, [locate, flow, placed, nodes, positions, overview]);

  const onNodesChange = useCallback((changes: NodeChange<TopicNode>[]) => {
    // 只接受移动和尺寸；选中由当前节点决定，节点也不能在这里被按键删掉
    const allowed = changes.filter((change) => (
      change.type === 'dimensions' || (change.type === 'position' && !cancelled(change.id))
    ));
    if (allowed.length) setFlowNodes((current) => applyNodeChanges(allowed, current));
  }, [cancelled]);

  const home = overview && overviewCamera(overview, active, open);
  const scrolls = Boolean(overview && home && overview.height * home.zoom > room(open, overview.docked).height + .5);
  const remember = (position?: Viewport) => {
    if (!viewportKey || !width || !height || covered) return;
    saveView(viewportKey, { [panelOf(box.current)]: position && { view: viewed.current.view, position } });
  };
  // 将最新行为交给画布，不因回调身份变化让每张卡和每条边都更新。
  const wire: EdgeMouseHandler = useEvent((_, edge) => onWire?.(edge.id));
  const choose: NodeMouseHandler = useEvent((_, node) => { if (nodes[node.id]) onSelect(node.id); });
  const menu: NodeMouseHandler = useEvent((event, node) => {
    event.preventDefault();
    if (nodes[node.id]) spaces?.showMenu(node.id, { x: event.clientX, y: event.clientY });
  });
  const zoomHere: NodeMouseHandler = useEvent((_, node) => {
    const zoom = overview ? Math.min(1.8, Math.max(1.1, currentView().zoom * 1.4)) : 1.1;
    const target = focusViewport(node.position, open, zoom);
    remember(target);
    move(target);
  });
  return (
    <div
      ref={box}
      className={['graph-canvas', compact && 'compact', overview && 'overview-map', unfolding && 'unfold', meeting && 'meeting'].filter(Boolean).join(' ')}
      data-testid="graph-canvas"
      data-node-count={nodeCount}
      data-columns={overview?.columns}
    >
      <ReactFlow
        nodes={flowNodes}
        edges={edges}
        onlyRenderVisibleElements={viewportOnly}
        edgeTypes={edgeTypes}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onEdgeClick={onWire ? wire : undefined}
        onMoveStart={event => { if (event) camera.interrupt(); }}
        onMoveEnd={(event, position) => { if (event) remember(position); }}
        onNodeClick={choose}
        onNodeContextMenu={spaces ? menu : undefined}
        onNodeDoubleClick={zoomHere}
        onNodeDragStart={(_, node) => {
          const stopped = camera.interrupt(true);
          if (stopped) remember(stopped);
          start(node.id);
        }}
        onNodeDrag={(event, node) => {
          if (!box.current || !meet || cancelled(node.id)) return;
          const at = pointerOf(event as unknown as MouseEvent | TouchEvent);
          if (!at) return;
          const area = box.current.getBoundingClientRect();
          const topic = spaces?.spaces.onMap[node.id];
          if (spaces && topic) spaces.drag.followGraph(topic, box.current.ownerDocument, at, area);
          drag(at, area);
        }}
        onNodeDragStop={(event, node) => {
          const pointer = event as unknown as MouseEvent | TouchEvent;
          const outcome = stop(pointer);
          if (outcome === 'done') return;
          const topic = spaces?.spaces.onMap[node.id];
          if ((spaces && topic && box.current && spaces.drag.finishGraph(pointer, topic, box.current))
            || outcome === 'back' || !nodes[node.id]) {
            goBack(node.id);
            return;
          }
          place(node.id, node.position);
          const point = overview ? originalPoint(nodes, positions, overview, node.position, node.id) : node.position;
          onMove?.({ nodeId: node.id, x: point.x, y: point.y });
        }}
        autoPanOnNodeDrag={!spaces}
        nodesDraggable={Boolean(onMove)}
        nodesConnectable={false}
        nodesFocusable={false}
        edgesFocusable={false}
        deleteKeyCode={null}
        selectionKeyCode={null}
        multiSelectionKeyCode={null}
        zoomOnDoubleClick={false}
        panOnScroll={scrolls}
        zoomOnScroll={!scrolls}
        minZoom={0.2}
        maxZoom={1.8}
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={24} size={1.5} />
        <GraphTools {...{open, dock, home, overview, scrolls, remember, camera}}
          focus={active}
          mini={miniMap && !scrolls && width > 760} />
        {area && (
          <ViewportPortal>
            <div className="aside-area" style={{ transform: `translate(${area.x}px, ${area.y}px)`, width: area.width, height: area.height }}>
              <span className="aside-head">自由区 {inside.size}</span>
            </div>
          </ViewportPortal>
        )}
      </ReactFlow>
      {meeting?.open && <MeetZones meeting={meeting} />}
    </div>
  );
}
