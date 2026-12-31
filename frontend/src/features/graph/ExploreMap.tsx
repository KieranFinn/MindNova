import { useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { FindNode } from '../views/ViewLinks';
import { onPhone } from '../../shared/shell';
import { FOCUS_THRESHOLD, focusTree, wholeMove } from './focusTree';
import { prepareOverview } from './mapOverview';
import { readView, saveView, type MapScope } from './viewMemory';
import { useMapBox, useScopeMotion } from './useMapBox';
import { MapPages } from './MapPages';
import { uncovered } from './viewport';
import { GraphView } from './GraphView';
import { matchesFrame } from './stableMap';
import { greet } from '../companion/roam';
import './focus.css';

type Props = ComponentProps<typeof GraphView> & { transferring: boolean; full?: boolean; tidy?: number; finalRegion?:string };

/** 大区的初始阅读视图。保留完整星图作为拖放、查看全部和手动整理的坐标系。 */
export function ExploreMap({ transferring, full = false, tidy = 0, finalRegion, ...props }: Props) {
  const { activeNodeId: active, scene, nodes, positions, onMove, onSelect } = props;
  const count = useMemo(() => Object.keys(nodes).length, [nodes]);
  // 外接触摸屏也需要足够大的卡片。宽屏纯鼠标环境保留自由排布和随文字增长的节点。
  const mobileMap = onPhone && !!props.viewportKey && matchMedia('(max-width: 999px), (any-pointer: coarse)').matches;
  const [scope, setScope] = useState<MapScope>(() => readView(props.viewportKey)?.scope ?? {});
  const [finding, find] = useState(false);
  const [target, refocus] = useState(0);
  const [camera, aim] = useState<{ active: typeof active; id: string }>();
  const [paging, browse] = useState<{ active: typeof active; page: number }>();
  const adapt = !props.wires && count >= 5;
  // 空图没有工具行和下方提示。等节点到达再测首屏，避免以空图高度缓存镜头。
  const { box, size, frame, dock, setDock } = useMapBox(count > 0 && (adapt || !!props.viewportKey || !!finalRegion), full);
  // 触屏沿用实际可用的画布宽高，尤其是平板同时展开两栏时，图谱可能比手机还窄。
  const capacity = Math.max(6, Math.floor(size.width / 146) * Math.floor(size.height / 68));
  const large = !props.wires && (count >= FOCUS_THRESHOLD || (mobileMap && count > capacity));
  // 分隔条在临界宽度附近来回移动时，留一个键盘步长的余量。明确选择跟随所在窗口。
  const wasWide = useRef(false);
  const wide = size.width >= (wasWide.current ? 744 : 760);
  useLayoutEffect(() => { if (!full) wasWide.current = wide; }, [full, wide]);
  const mode = (props.viewportKey ? full : wide) ? 'full' : 'side';
  const cached = readView(props.viewportKey)?.[full ? 'fullMap' : 'sideMap'];
  // 已在读的全图跨过自动聚焦阈值时保持原样。首次打开大图仍按宽度选择。
  const sameFrame = cached && cached.places.size > 0 && cached.frame === frame && frame.endsWith('/' + full);
  const lastTidy = useRef(tidy);
  const whole = scope[mode] ?? ((wide && (!mobileMap || size.height >= 400)) || !!sameFrame || lastTidy.current !== tidy);
  useLayoutEffect(() => { lastTidy.current = tidy; }, [tidy]);
  const compact = large && !whole && !transferring;
  // 手机上的缩放键需要更大的触控区，始终停靠在主图外，留出可点按的完整卡片。
  const docked = mobileMap || (large && (compact || size.width >= 560));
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
    if (finding) { refocus(value => value + 1); greet('wink'); }
    find(false);
    resetFocus();
    onSelect(id);
  };
  return <>
    {(large || (mobileMap && count > 0)) && <div className="map-scope" data-paged={(tree && tree.pages > 1) || undefined} role="group" aria-label="星图显示范围">
      <span>{tree ? mobileMap ? (count - tree.hidden) + ' / ' + count : '已收起 ' + tree.hidden + ' 项' : '全部 ' + count + ' 项'}</span>
      {docked && <div className="map-zoom" ref={setDock} />}
      {tree && <MapPages page={tree.page} pages={tree.pages} onPick={page => browse({ active, page })} />}
      {count > 1 && <button type="button" onClick={() => find(true)}>定位</button>}
      {large && <button type="button" onClick={() => { resetFocus(); choose(!whole); }} title={tree ? '按画布大小排列全部分支' : '查看当前路径附近的节点'}>
        {tree ? '看全部' : '聚焦当前'}
      </button>}
    </div>}
    {finding && <FindNode nodes={Object.values(nodes)} onSelect={show} onClose={() => find(false)} />}
    <div className="scope-canvas" ref={box}>
      {/* 抽屉首次打开时先量出实际可见行数，避免先挂载一组临时节点再同步换成另一组。 */}
      {(!onPhone || !props.viewportKey || !count || frame) && <GraphView {...props} scene={scene + ':' + target + ':' + modeKey}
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
        } : onMove} />}
    </div>
  </>;
}
