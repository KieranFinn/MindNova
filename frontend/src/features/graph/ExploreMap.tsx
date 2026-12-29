import { useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { FindNode } from '../views/ViewLinks';
import { FOCUS_THRESHOLD, focusTree, wholeMove } from './focusTree';
import { prepareOverview } from './mapOverview';
import { readView, saveView, type MapScope } from './viewMemory';
import { useMapBox, useScopeMotion } from './useMapBox';
import { uncovered } from './viewport';
import { GraphView } from './GraphView';
import { matchesFrame } from './stableMap';
import './focus.css';

type Props = ComponentProps<typeof GraphView> & { transferring: boolean; full?: boolean; tidy?: number; finalRegion?:string };

/** 大区的初始阅读视图。保留完整星图作为拖放、查看全部和手动整理的坐标系。 */
export function ExploreMap({ transferring, full = false, tidy = 0, finalRegion, ...props }: Props) {
  const { activeNodeId: active, scene, nodes, positions, onMove, onSelect } = props;
  const count = useMemo(() => Object.keys(nodes).length, [nodes]);
  const large = !props.wires && count >= FOCUS_THRESHOLD;
  const [scope, setScope] = useState<MapScope>(() => readView(props.viewportKey)?.scope ?? {});
  const [finding, find] = useState(false);
  const [target, refocus] = useState(0);
  const [camera, aim] = useState<{ active: typeof active; id: string }>();
  const [paging, browse] = useState<{ active: typeof active; page: number }>();
  const adapt = !props.wires && count >= 5;
  const { box, size, frame, dock, setDock } = useMapBox(adapt || !!props.viewportKey || !!finalRegion, full);
  // 分隔条在临界宽度附近来回移动时，留一个键盘步长的余量。明确选择跟随所在窗口。
  const wasWide = useRef(false);
  const wide = size.width >= (wasWide.current ? 744 : 760);
  useLayoutEffect(() => { if (!full) wasWide.current = wide; }, [full, wide]);
  const mode = (props.viewportKey ? full : wide) ? 'full' : 'side';
  const cached = readView(props.viewportKey)?.[full ? 'fullMap' : 'sideMap'];
  // 已在读的全图跨过自动聚焦阈值时保持原样。首次打开大图仍按宽度选择。
  const sameFrame = cached && cached.places.size > 0 && cached.frame === frame && frame.endsWith('/' + full);
  const lastTidy = useRef(tidy);
  const whole = scope[mode] ?? (wide || !!sameFrame || lastTidy.current !== tidy);
  useLayoutEffect(() => { lastTidy.current = tidy; }, [tidy]);
  const compact = large && !whole && !transferring;
  const docked = large && (compact || size.width >= 560);
  const currentPage = paging && paging.active === active ? paging.page : undefined;
  const resetFocus = () => {
    browse(undefined);
    aim(undefined);
  };
  useLayoutEffect(resetFocus, [active, large]);
  const tree = useMemo(() => compact ? focusTree(nodes, active, size, currentPage) : null,
    [compact, nodes, active, size, currentPage]);

  const modeKey = tree?.scope ?? 'all';
  useScopeMotion(box, modeKey);

  const reorganize = adapt && !compact && (count >= 8 || !wide);
  const positionFor = useMemo(() => prepareOverview(nodes), [nodes]);
  // 普通的新增、收纳及统计更新无需再计算全图的候选列。只有旧手动落点首次投影时需要基准。
  const reuse = sameFrame && !tree && !props.covered && [...cached.places.keys()].some(id => nodes[id])
    && !positions.some(pin => nodes[pin.nodeId] && !cached.places.has(pin.nodeId));
  const final = useMemo(() => {
    if (!finalRegion || tree) return;
    const state = readView(finalRegion + ':explore');
    const live = [state?.sideMap,state?.fullMap].find(m=>matchesFrame(m,nodes,positions,size));
    if (live) return { overview:live.overview, positions:[...live.places].map(([nodeId,p])=>({...p,nodeId})) };
  },[finalRegion,nodes,positions,size,tree]);
  const atlas = final ? final.overview : reuse ? cached.overview :
    reorganize ? positionFor(uncovered(size, props.covered ?? null), docked, positions) : null;
  const cameraId = camera && camera.active === active ? camera.id : undefined;
  const choose = (all: boolean) => {
    const next = { ...scope, [mode]: all };
    setScope(next);
    saveView(props.viewportKey, { scope: next });
  };
  const show = (id: string) => {
    if (finding) refocus(value => value + 1);
    find(false);
    resetFocus();
    onSelect(id);
  };
  return <>
    {large && <div className="map-scope" role="group" aria-label="星图显示范围">
      <span>{tree ? '已收起 ' + tree.hidden + ' 项' : '全部 ' + count + ' 项'}</span>
      {docked && <div className="map-zoom" ref={setDock} />}
      {tree && tree.pages > 1 && <div className="scope-pages">
        <button type="button" aria-label="上一组" disabled={!tree.page}
          onClick={() => browse({ active, page: tree.page - 1 })}>‹</button>
        <span>{tree.page + 1}/{tree.pages}</span>
        <button type="button" aria-label="下一组" disabled={tree.page === tree.pages - 1}
          onClick={() => browse({ active, page: tree.page + 1 })}>›</button>
      </div>}
      <button type="button" onClick={() => find(true)}>定位</button>
      <button type="button" onClick={() => { resetFocus(); choose(!whole); }} title={tree ? '按画布大小排列全部分支' : '查看当前路径附近的节点'}>
        {tree ? '看全部' : '聚焦当前'}
      </button>
    </div>}
    {finding && <FindNode nodes={Object.values(nodes)} onSelect={show} onClose={() => find(false)} />}
    <div className="scope-canvas" ref={box}>
      <GraphView {...props} scene={scene + ':' + target + ':' + modeKey}
        nodes={tree?.shown ?? nodes} positions={tree?.positions ?? final?.positions ?? positions} moved={positions.length > 0}
        layoutSize={adapt || props.viewportKey ? size : undefined}
        frame={!tree && !(transferring && large && !whole) && !props.covered && frame.endsWith('/' + full) ? { key: frame, full, tidy } : undefined}
        localTree={tree ? (tree.across ? 'wide' : 'rows') : undefined}
        overview={atlas ?? undefined} dock={docked ? dock : null} cameraId={cameraId}
        locate={tree ? undefined : props.locate} miniMap={!tree && props.miniMap} onSelect={show}
        onMove={tree && onMove ? end => {
          const mapped = wholeMove(nodes, positions, tree, end);
          if (!mapped) return;
          aim({ active, id: end.nodeId });
          choose(true);
          onMove(mapped);
        } : onMove} />
    </div>
  </>;
}
