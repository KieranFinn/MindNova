import { useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
import type { ReactFlowInstance } from '@xyflow/react';
import { calm, play, timing } from '../../shared/motion';
import { useAppStore } from '../../shared/store';
import { panelOf, type GraphViewProps } from './graphViewConfig';
import { autoSpots } from './autoSpots';
import { focusCamera } from './focusTree';
import { NODE_SIZE, type Point, type Size } from './layout';
import { overviewCamera } from './mapOverview';
import { reveal } from './navigation';
import type { MapFrame } from './stableMap';
import type { Camera } from './useCamera';
import { readView, regionOf, saveView } from './viewMemory';
import { chooseViewport, distant, focusViewport, isInView, type Viewport } from './viewport';

type Focus = Pick<GraphViewProps, 'scene' | 'nodes' | 'positions' | 'activeNodeId' | 'followSelection' |
  'covered' | 'viewportKey' | 'localTree' | 'cameraId' | 'overview' | 'frame' | 'slots' | 'star'> & Size & {
  box: RefObject<HTMLDivElement>;
  flow: ReactFlowInstance;
  camera: Camera;
  open: Size;
  placed: Map<string, Point>;
  inside: Set<string>;
  cast: string;
  moved: boolean;
  glide: number;
  map?: MapFrame;
};

/** 统一处理工作区重选、比较清单的遮挡与恢复，以及回放和预测各自的视口。 */
export function useGraphFocus({
  box, camera, flow, width, height, open, placed, inside, scene, cast, nodes, positions,
  activeNodeId, followSelection, moved, glide, covered, viewportKey, localTree, cameraId, overview, map, frame, slots, star,
}: Focus) {
  const stars = star?.map;
  const branch = star?.branch;
  const { move, current: currentView } = camera;
  const lastJump=useRef(star?.jump);
  const reselection = useAppStore(state => followSelection ? state.nodeReselection : undefined);
  const viewed = useRef({ cast: '', view: '', plane: '', height: 0, moved: false, key: viewportKey, tidy: frame?.tidy, focusId: activeNodeId, reselection });
  const before = useRef<{ from: typeof viewed.current; nodeId: string | null; viewport: Viewport } | null>(null);

  // 只在同一排布、尺寸、节点坐标完全匹配时恢复镜头。候选从不参与持久化。
  const snapshot=useMemo(()=>{
    if(branch||!stars||!width||!height||!viewportKey||covered||star?.manual||Object.values(nodes).some(n=>n.predicted))return;
    const frame=[stars.plane,width,height,!!star?.full].join('/');
    const pins=new Map(positions.map(p=>[p.nodeId,p]));
    return {frame,places:stars.places,pins};
  },[branch,stars,width,height,viewportKey,covered,nodes,star?.full,star?.manual,positions]);
  useEffect(()=>{
    if(!stars)return;
    window.addEventListener('pagehide',autoSpots.flush);
    return ()=>window.removeEventListener('pagehide',autoSpots.flush);
  },[!!stars]);
  const remember = (position?: Viewport) => {
    if (branch || !viewportKey || !width || !height || covered || (regionOf(viewportKey) && !frame && !localTree)) return;
    saveView(viewportKey, { [panelOf(box.current, localTree)]: position && { view: viewed.current.view, position } });
    if(snapshot)autoSpots.remember(scene,snapshot,position);
  };
  // 换区域、节点增减、画布大小变了，或者刚整理过：重新决定看哪里。只是换当前节点：看不见时才挪过去
  const nodeCount = placed.size;
  const active = activeNodeId ? placed.get(activeNodeId) : undefined;
  useLayoutEffect(() => {
    if (!width || !height || !nodeCount) return;
    const visible = overview && !overview.docked ? { ...open, height: open.height - 46 } : open;
    const last = viewed.current;
    const reselected = last.focusId === activeNodeId && last.reselection !== undefined &&
      reselection !== undefined && last.reselection !== reselection;
    const focus = (!reselected && cameraId && placed.get(cameraId)) || active;
    // 定位和左栏选择共用一个视口。局部树和回放仍按各自的场景换布局。
    const layout = localTree || !viewportKey ? scene : viewportKey;
    const plane = map ? layout + ':' + map.frame : `${layout}:${slots?.length ?? nodeCount}:${inside.size}:${width}:${overview?.layoutKey ?? localTree ?? ''}`;
    const view = map ? plane : `${plane}:${height}:${overview ? covered ?? '' : ''}`;
    if (stars) {
      // 分支取景由下方单独处理，不写入原图视口。
      if (branch) {
        const key='branch:'+branch.key;
        viewed.current={cast,view:key,plane,height,moved,key:viewportKey,tidy:star?.tidy,focusId:activeNodeId,reselection};
        return;
      }
      // 手机底部操作条在分支前后高度不同。手调倍率按同一面板恢复，自动取景仍按可用高度重算。
      const key=[viewportKey,width,star?.panel||height,star?.manual].join('/');
      const tidy=last.tidy!==undefined&&last.tidy!==star?.tidy;
      const stored=readView(viewportKey)?.[star?.full?'full':'side'];
      let manual=!tidy && stored?.view===key ? stored.position : undefined;
      if(!manual&&!tidy&&last.view!==key&&snapshot){
        const saved=autoSpots.restore(scene,snapshot.frame);
        if(saved?.camera&&saved.places.size===stars.places.size-snapshot.pins.size&&
          [...saved.places].every(([id,p])=>stars.places.get(id)?.x===p.x&&stars.places.get(id)?.y===p.y)){
          manual=saved.camera;
          saveView(viewportKey,{[star?.full?'full':'side']:{view:key,position:manual}});
        }
      }
      if(snapshot)autoSpots.remember(scene,snapshot,manual);
      const target=star?.jump!==lastJump.current && star?.jump ? placed.get(star.jump.id) : undefined;
      lastJump.current=star?.jump;
      const changed=last.view!==key || last.plane!==plane || last.height!==height || tidy || last.cast!==cast;
      // 比较清单临时占用可见区域。关闭后若仍在出发节点，恢复原取景和手调倍率。
      if (covered) before.current ??= { from: last, nodeId: activeNodeId, viewport: currentView() };
      const back = !covered && !tidy && before.current?.nodeId === activeNodeId ? before.current : null;
      if (!covered || tidy) before.current = null;
      viewed.current={cast,view:key,plane,height,moved,key:viewportKey,tidy:star?.tidy,focusId:activeNodeId,reselection};
      if(target){
        const view=focusViewport(target,open,Math.max(1,currentView().zoom));
        remember(view);
        return move(view,glide);
      }
      if (back?.from.view === key && back.from.plane === plane) return move(back.viewport, glide);
      const next=changed ? manual??stars.home : currentView();
      const follow = (last.focusId!==activeNodeId||covered||changed) && (manual||covered||next.zoom===.2);
      if(focus && (reselected || follow)){
        const x=(focus.x+NODE_SIZE.width/2)*next.zoom+next.x;
        const y=(focus.y+NODE_SIZE.height/2)*next.zoom+next.y;
        if(x<10||x>open.width-10||y<10||y>open.height-10){
          const view=focusViewport(focus,open,next.zoom);
          if(manual)remember(view);
          return move(view,last.cast===cast?glide:0);
        }
      }
      if(changed)move(next,last.cast===cast&&(last.view===key||last.key!==viewportKey)?glide:0);
      return;
    }
    const tidied = last.key === viewportKey && (map ? last.tidy !== undefined && last.tidy !== frame?.tidy : last.moved && !moved);
    viewed.current = { cast, view, plane, height, moved, key: viewportKey, tidy: frame?.tidy, focusId: activeNodeId, reselection };
    // 自由区占用的高度会变。全屏和侧栏分别记住自动定位的目标，恢复时不重新居中。
    const go = (position: Viewport, duration: number) => {
      if (map && frame) saveView(viewportKey, { [frame.full ? 'full' : 'side']: { view, position } });
      move(position, duration);
    };
    if (tidied) saveView(viewportKey, localTree
      ? { sideFocus: undefined, fullFocus: undefined } : { side: undefined, full: undefined });
    if (covered) before.current ??= { from: last, nodeId: activeNodeId, viewport: currentView() };
    const back = !covered && !tidied && before.current?.nodeId === activeNodeId ? before.current : null;
    if (!covered || tidied) before.current = null;
    // 读完说明后画布可能多出一行空间。布局没变就回到原位，缩小后仍需看得到目标。
    if (back?.from.plane === plane && (height >= back.from.height || (focus && isInView(focus, back.viewport, visible)))) {
      return go(back.viewport, overview ? 0 : glide);
    }
    if (last.view !== view || tidied || back) {
      const duration = (tidied || (!overview && !localTree)) && last.cast === cast ? glide : 0;
      const saved = covered ? undefined : readView(viewportKey)?.[panelOf(box.current, localTree)];
      const old = saved?.view === view ? saved.position : undefined;
      // 切换窗口前刚刚换了焦点时，保留倍率，按现在的节点重算位置。
      if (old && (!focus || isInView(focus, old, visible))) return go(old, duration);
      if (overview) return go(overviewCamera(overview, focus, open, old?.zoom), duration);
      if (old && focus) return go(focusViewport(focus, open, old.zoom), duration);
      // 只有普通图和局部树需要遍历节点计算边界。
      const beside = Boolean(activeNodeId && inside.has(activeNodeId));
      const near = [...placed].filter(([id]) => beside || !inside.has(id) || inside.size === placed.size).map(([, point]) => point);
      return go(localTree ? focusCamera(slots ?? near, focus, open) : chooseViewport(near, focus, open), duration);
    }
    const current = currentView();
    // 后续字段和同一批新方向不改变取景。用户刚拖走或缩放时也不要把父节点拉回来。
    if (slots && last.focusId === activeNodeId && !cameraId) return;
    if (!focus || isInView(focus, current, visible) || (map && !reselected && last.focusId === activeNodeId && last.cast === cast && !cameraId)) return;
    const jump = viewportKey && distant(focus, flow.getViewport(), visible);
    const target = map && !jump ? reveal(focus, current, visible) : overview ? overviewCamera(overview, focus, open, current.zoom) : focusViewport(focus, open, current.zoom);
    go(target, jump ? 0 : glide);
    if (!jump || !glide || calm()) return;
    const pulse = requestAnimationFrame(() => {
      const card = box.current?.querySelector<HTMLElement>('.react-flow__node.selected .enter-still .graph-node');
      if (card?.dataset.spaceNode === activeNodeId) play(card, [{ scale: 1.04 }, { scale: 1 }], { id: 'arrive', duration: timing.quick });
    });
    return () => cancelAnimationFrame(pulse);
  }, [move, currentView, flow, scene, cast, nodeCount, width, height, open, activeNodeId, reselection, active, placed, inside, moved, glide, covered, viewportKey, localTree, cameraId, overview, map, frame?.tidy, frame?.full,slots,stars,star?.tidy,star?.full,star?.jump,snapshot,branch,star?.panel]);

  // 只在进入分支或画布变化时取景。触摸会打断相机动画，此时不能一直等动画的结束事件。
  const home=stars?.home;
  useLayoutEffect(() => {
    if (!branch || !home || !width || !height || !nodeCount) return;
    const target={x:home.x,y:home.y,zoom:home.zoom};
    let end=0;
    const start=flow.getViewport();
    let frame=0;
    const check=()=>{
      const at=flow.getViewport();
      const arrived=Math.hypot(at.x-target.x,at.y-target.y)<.5 && Math.abs(at.zoom-target.zoom)<.001;
      if (!arrived && performance.now()<end) {
        frame=requestAnimationFrame(check);
        return;
      }
      // 被画布初始化打断时补齐取景，用户已开始平移或缩放则保留手势位置。
      if(!arrived && (currentView()===target || (at.x===start.x && at.y===start.y && at.zoom===start.zoom))) move(target,0);
      frame=requestAnimationFrame(branch.ready);
    };
    // 等 WebView 完成抽屉的第一帧，避免初始化视口中止本次移动。
    frame=requestAnimationFrame(()=>{
      end=performance.now()+glide+64;
      move(target,glide);
      frame=requestAnimationFrame(check);
    });
    return ()=>cancelAnimationFrame(frame);
  },[branch,move,flow,currentView,glide,home?.x,home?.y,home?.zoom,width,height,!!nodeCount]);

  return remember;
}
