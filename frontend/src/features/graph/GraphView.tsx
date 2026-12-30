import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Background, ReactFlow, ReactFlowProvider, ViewportPortal, applyNodeChanges, useReactFlow, useStore,
  type NodeChange, type NodeMouseHandler, type EdgeMouseHandler,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { NetworkWire } from '../views/NetworkWire';
import { useEvent } from '../../shared/useEvent';
import { timing } from '../../shared/motion';
import { canReadResearch, inMacPreview } from '../../shared/shell';
import { MeetZones } from '../merge/MeetZones';
import { useMeet } from '../merge/useMeet';
import { pointerOf } from '../space/targets';
import { arrange } from './aside';
import { GraphTools } from './GraphTools';
import { OrbitSky } from './OrbitSky';
import { BranchEdge } from './BranchEdge';
import { CurveEdge, StarEdge } from './GrowthEdge';
import { prepareEdges } from './edges';
import { originalPoint, overviewCamera, room } from './mapOverview';
import { GraphNode, type TopicNode } from './GraphNode';
import { NODE_SIZE, clearSpot, type Point, type Topic } from './layout';
import { graphClass, reconcile } from './reconcile';
import { growsFrom } from './stage';
import { useStage } from './useStage';
import { useGraphInput } from './useGraphInput';
import { useCamera } from './useCamera';
import { relocate } from './glide';
import { useStableMap } from './useStableMap';
import { useGlide } from './useGlide';
import { focusViewport, hasUpwardCurve, uncovered } from './viewport';

import { HANDLES, NONE, VIEWPORT_LIMIT, type GraphViewProps } from './graphViewConfig';
import { useStarLayer } from './useStarLayer';
import { carry, putDown } from '../companion/roam';
import { useGraphFocus } from './useGraphFocus';
export type { Locate, GraphViewProps } from './graphViewConfig';

const edgeTypes = { network:NetworkWire, focus:BranchEdge, branch:BranchEdge, curve:CurveEdge, tree:StarEdge, down:StarEdge, orbit:StarEdge };
const nodeTypes = { topic: GraphNode };
/** 图谱的画布。平时和回放时用的是同一个，看到的样子才一致。 */
export function GraphView(props: GraphViewProps) {
  return <ReactFlowProvider><Canvas {...props} /></ReactFlowProvider>;
}

function Canvas({ freshPrediction,slots,star,followSelection,
  scene, cast = scene, nodes, positions, moved = positions.length > 0, activeNodeId, generating = NONE, landedId = null, showResearch = false,
  unfolding = false, miniMap = false, glide = timing.move, covered = null, onSelect, onMenu, onMove, spaces, locate, meet, wires, onWire, viewportKey, layoutSize, localTree, cameraId, overview: atlas, dock, frame,
}: GraphViewProps) {
  const research = showResearch && canReadResearch() && !inMacPreview();
  const stars=star?.map, prefs=star?.prefs;
  const scale=useStore(state=>stars ? 1/state.transform[2] : 1);
  const [flowNodes, setFlowNodes] = useState<TopicNode[]>([]);
  const flow = useReactFlow();
  // 切全屏时，绘制新列和定位使用同一次测量，避免下一帧再按画布的内部尺寸纠正。
  const width = useStore(state => state.width && (layoutSize?.width ?? state.width));
  const height = useStore(state => state.height && (layoutSize?.height ?? state.height));
  const camera = useCamera(flow, glide);
  const { move, current: currentView } = camera;
  const { map, drop } = useStableMap(viewportKey, frame, nodes, positions, atlas, { width, height }, currentView);
  const overview = map ? map.overview : atlas;
  const compact = useStore((state) => state.transform[2] < (overview ? .87 : .76));
  const stage = useStage(nodes,cast,landedId,glide,unfolding || freshPrediction,wires);
  const { places: placed, area, inside } = useMemo(() => {
    if (stars) return {places:stars.places,area:null,inside:NONE};
    if (map || overview) return { places: map?.places ?? overview!.places, area: null, inside: NONE };
    return arrange(Object.values(nodes), positions);
  }, [nodes, positions, overview, map, stars]);
  const onFrame = useCallback((points: Map<string, Point>) => {
    setFlowNodes(current => relocate(current, points));
  }, []);
  const { shown, place } = useGlide(placed, {
    onFrame, growth:stage.growth,
    births: stage.births, parentOf: (id) => (nodes[id] ? growsFrom(nodes[id], nodes) : null), duration: !map && overview && placed.size > VIEWPORT_LIMIT ? 0 : glide,
    plane: prefs ? cast+':stars' : map ? cast + ':' + map.frame : overview ? 'overview:' + overview.layoutKey : cast,
  });
  const { path, highlight, visuals, point, overlay } = useStarLayer({
    star, nodes, activeNodeId, placed, growth:stage.growth,
  });

  const box = useRef<HTMLDivElement>(null);
  const cancelMove = spaces?.drag.cancel;
  const goBack = useEvent((id: string) => {
    cancelMove?.();
    const at = flow.getNode(id)?.position;
    if (at) place(id, at, true);
    // 手可能还没松，先当作已经放下，它才会自己走
    setFlowNodes((current) => current.map((node) => (node.id === id ? { ...node, dragging: false } : node)));
  });
  const { meeting, start, drag, stop, cancelled } = useMeet({
    canvas: box, rules: meet, onCancel: goBack, scene: overview ? scene + ':' + overview.layoutKey : scene,
  });
  const metId = meeting?.targetId;
  const canMeet = Boolean(meeting?.actions.length);
  // 从末帧直接回到开头时，大量节点仍在退场。直到下一批图形真正接替它们之前都继续裁剪。
  const largeTree = !wires && (flowNodes.length > VIEWPORT_LIMIT
    || placed.size + Object.keys(stage.leaving).length > VIEWPORT_LIMIT);
  const viewportOnly = useMemo(() => largeTree && (!!stars || !hasUpwardCurve(nodes, placed, (node, id) =>
    id === node.parentId && overview?.routes.get(node.id)?.kind === 'turn'
      && !overview.moved.has(node.id) && !overview.moved.has(id))), [largeTree, nodes, placed, overview,stars]);

  const open = useMemo(() => uncovered({ width, height }, covered), [width, height, covered]);
  const nodeCount = placed.size;
  const active = activeNodeId ? placed.get(activeNodeId) : undefined;
  const remember = useGraphFocus({
    box, camera, flow, width, height, open, placed, inside, scene, cast, nodes, positions,
    activeNodeId, followSelection, moved, glide, covered, viewportKey, localTree, cameraId, overview, map, frame, slots, star,
  });
  const keyboard = useGraphInput({ box, places: placed, active: activeNodeId, open, camera, remember, select: onSelect, dots:!!stars,
    menu: onMenu ?? spaces?.showMenu });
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
      draggable: node.groupSize || node.predicted ? false : undefined,
      className: [graphClass(path.has(node.id), node.virtual, leaving),
        highlight===node.id && 'star-pointed',
        node.id === metId && (canMeet ? 'drop-target meeting' : 'drop-target'),
        overview?.parents.has(node.id) && 'branch-heading'].filter(Boolean).join(' '),
      data: {
        star:visuals?.get(node.id), shortcut:node.predicted?star?.shortcut:undefined,
        keyId: keyboard.prefix + node.id, cursor: keyboard.id === node.id,
        title: node.title, rounds: node.rounds,
        researchCount: research ? node.researchCount : undefined,
        generating: generating.has(node.id), virtual: Boolean(node.virtual), predicted: node.predicted,
        groupSize: node.groupSize, foldedCount: node.foldedCount,
        root: !node.parentId && !wires && !node.groupSize, locked: Boolean(node.lockedBy),
        entrance:stage.births.get(node.id) ?? 'still', solid:stage.solid.has(node.id),
        growth:stage.growth.get(node.id),
        origin:stars ? 'center' : stage.growth.has(node.id) ? stage.births.get(node.id) === 'rise' ? '50% 100%' :
          stage.births.get(node.id) === 'appear' ? 'center' : localTree === 'rows' && placed.get(node.id)?.x
          ? (placed.get(node.id)!.x > 0 ? '0% 50%' : '100% 50%') : '50% 0%' : undefined,
      },
    });
    const next = Object.values(nodes).map(node => draw(node, false));
    const leaving = Object.values(stage.leaving);
    setFlowNodes(current => {
      if (!leaving.length) return reconcile(current, next);
      const last = new Map(current.map(node => [node.id, node.position]));
      return reconcile(current, next.concat(leaving.map(node => draw(node, true, last.get(node.id)))));
    });
  }, [nodes, shown, path, activeNodeId, generating, stage, metId, canMeet, wires, viewportOnly, research, overview, keyboard.id, keyboard.prefix,placed,localTree,visuals,stars,highlight,star?.shortcut]);

  const selectEdges = useMemo(() => prepareEdges(stage, inside, wires, overview, localTree === 'rows',stars?.plane,stars?.groups),
    [stage, inside, wires, overview, localTree,stars]);
  const edges = useMemo(() => selectEdges(path, activeNodeId), [selectEdges, path, activeNodeId]);
  useEffect(() => {
    if (!locate) return;
    locate.current = (x, y) => {
      const center = flow.screenToFlowPosition({ x, y });
      const at={ x: center.x - NODE_SIZE.width / 2, y: center.y - NODE_SIZE.height / 2 };
      const spot = stars ? at : clearSpot(at, placed.values());
      const zoom = flow.getZoom();
      const place = overview ? originalPoint(nodes, positions, overview, spot) : spot;
      drop.current = { stored: place, shown: spot };
      return {
        place,
        rect: { ...flow.flowToScreenPosition(spot), width: NODE_SIZE.width * zoom, height: NODE_SIZE.height * zoom },
      };
    };
    return () => { locate.current = null; };
  }, [locate, flow, placed, nodes, positions, overview, drop,stars]);

  const onNodesChange = useCallback((changes: NodeChange<TopicNode>[]) => {
    // 只接受移动和尺寸；选中由当前节点决定，节点也不能在这里被按键删掉
    const allowed = changes.filter((change) => (
      change.type === 'dimensions' || (change.type === 'position' && !cancelled(change.id))
    ));
    if (allowed.length) setFlowNodes((current) => applyNodeChanges(allowed, current));
  }, [cancelled]);

  const home = stars?.home ?? (overview && overviewCamera(overview, active, open));
  const scrolls = Boolean(overview && home && overview.height * home.zoom > room(open, overview.docked).height + .5);
  // 将最新行为交给画布，不因回调身份变化让每张卡和每条边都更新。
  const wire: EdgeMouseHandler = useEvent((_, edge) => onWire?.(edge.id));
  const enter: NodeMouseHandler = useEvent((event, node) => { if (!event.buttons) point(node.id); });
  const leave = useEvent(() => point(undefined));
  const choose: NodeMouseHandler = useEvent((event, node) => {
    if (nodes[node.id]?.predicted) onSelect(node.id, event);
    else if (nodes[node.id]) onSelect(node.id);
  });
  const menu: NodeMouseHandler = useEvent((event, node) => {
    event.preventDefault();
    if (!nodes[node.id]) return;
    const at = { x: event.clientX, y: event.clientY };
    if (onMenu) onMenu(node.id, at, event);
    else spaces?.showMenu(node.id, at);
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
      {...keyboard.props}
      className={['graph-canvas', compact && 'compact', overview && 'overview-map', unfolding && 'unfold', meeting && 'over-node'].filter(Boolean).join(' ')}
      data-testid="graph-canvas"
      data-node-count={nodeCount}
      data-node-dragging={flowNodes.some(node => node.dragging) || undefined}
      data-tracing={highlight||undefined}
      style={stars ? {'--counter':scale,'--natural':1/stars.home.zoom} as React.CSSProperties : undefined}
      data-columns={overview?.columns}
    >
      {/* 位置只由相机控制。焦点落在边缘节点时，原生滚动再归零会让命中框从指针下滑走。 */}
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
        onNodeMouseEnter={stars ? enter : undefined}
        onNodeMouseLeave={stars ? leave : undefined}
        onNodeContextMenu={spaces || onMenu ? menu : undefined}
        onNodeDoubleClick={zoomHere}
        onNodeDragStart={(_, node) => {
          if(stars)point(undefined);
          const stopped = camera.interrupt(true);
          if (stopped) remember(stopped);
          start(node.id);
          carry('node:'+node.id);
        }}
        onNodeDrag={(event, node) => {
          if (!box.current || cancelled(node.id)) return;
          const at = pointerOf(event as unknown as MouseEvent | TouchEvent);
          if (!at) return;
          const area = box.current.getBoundingClientRect();
          drag(at, area);
          const topic = spaces?.spaces.onMap[node.id];
          if (spaces && topic) spaces.drag.followGraph(topic, box.current.ownerDocument, at, area);
        }}
        onNodeDragStop={(event, node) => {
          putDown();
          const pointer = event as unknown as MouseEvent | TouchEvent;
          const outcome = stop(pointer);
          if (outcome === 'done') return;
          const topic = spaces?.spaces.onMap[node.id];
          if ((spaces && topic && box.current && spaces.drag.finishGraph(pointer, topic, box.current))
            || outcome === 'back' || !nodes[node.id]) {
            goBack(node.id);
            return;
          }
          const spot = map ? clearSpot(node.position, [...placed].filter(([id]) => id !== node.id).map(([, p]) => p)) : node.position;
          place(node.id, node.position, spot.x !== node.position.x || spot.y !== node.position.y);
          const point = overview ? originalPoint(nodes, positions, overview, spot, node.id) : spot;
          drop.current = { id: node.id, stored: point, shown: spot };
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
        panOnScroll
        zoomOnScroll={false}
        zoomOnPinch
        zoomActivationKeyCode={null}
        panActivationKeyCode={null}
        disableKeyboardA11y
        minZoom={0.2}
        maxZoom={1.8}
        proOptions={{ hideAttribution: true }}
      >
        {!stars && <Background gap={24} size={1.5} />}
        {stars && prefs?.layout==='orbit' && <ViewportPortal>
          <OrbitSky width={stars.width} height={stars.height}/>
        </ViewportPortal>}
        {overlay}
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
      {meeting && nodes[meeting.sourceId] && <MeetZones meeting={meeting} source={nodes[meeting.sourceId]} />}
    </div>
  );
}
