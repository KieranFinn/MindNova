import { prepareColumns, type BranchLayout } from './branchColumns.ts';
import { clearSpot, NODE_SIZE, placeNodes, type Point, type Size, type Topic } from './layout.ts';
import type { LayoutPosition } from '../../shared/types';
import type { Viewport } from './viewport.ts';

export interface Overview extends BranchLayout {
  layoutKey: string;
  docked: boolean;
  left: number;
  top: number;
  home: Map<string, Point>;
  moved: Set<string>;
  /** 非树形视图原有的坐标系，手动拖放仍按这套坐标保存。 */
  basis?: ReadonlyMap<string, Point>;
}

export function room(size: Size, docked: boolean) {
  const x = Math.min(24, Math.max(8, size.width / 18 - 52));
  const top = Math.min(16, Math.max(10, size.height / 10 - 80));
  const bottom = docked ? top : 54;
  return {
    width: Math.max(1, size.width - x*2), height: Math.max(1, size.height - top - bottom),
    floor: size.width >= 740 ? .62 : .70, x, top, bottom,
  };
}

// 临界宽度先收掉列间留白，卡片和字体尺寸不变。最小间距大于拖动防重叠所需的 8。
const NARROW = .94;
const packedWidth = (width: number) => NODE_SIZE.width + (width - NODE_SIZE.width) * NARROW;
function shouldPack(shape: Size, open: ReturnType<typeof room>) {
  return shape.width * open.floor > open.width && packedWidth(shape.width) * open.floor <= open.width
    && shape.height * open.floor <= open.height;
}
function pack(plan: BranchLayout): BranchLayout {
  const places = new Map(plan.places), routes = new Map(plan.routes);
  for (const [id, at] of places) {
    places.set(id, {x: Math.round(at.x * NARROW), y: at.y});
    const route = routes.get(id);
    if (route?.inset) routes.set(id, {...route, inset: route.inset * NARROW});
  }
  return {...plan, places, routes, width: Math.round(packedWidth(plan.width))};
}

/** 能读完一整张图时选最大字号。放不下时保持列宽可读，优先沿一个方向浏览。 */
function rate(size: Size, docked: boolean) {
  const open = room(size, docked);
  return (shape: Size) => {
    const across = open.width / shape.width;
    const down = open.height / shape.height;
    const scale = Math.min(across, down);
    if (scale >= open.floor) return 10 + scale;
    if (shouldPack(shape, open)) return 9 + Math.min(down, open.width / packedWidth(shape.width));
    if (across >= open.floor) return 1 + down;
    return Math.min(.9, across);
  };
}

const offset = (point: Point, after: Point, before: Point): Point => ({
  x: point.x + after.x - before.x, y: point.y + after.y - before.y,
});

function nearby(point: Point, source: Map<string, Point>, target: Map<string, Point>, skip?: string) {
  let distance = Infinity;
  let wanted = point;
  for (const [id, pos] of source) {
    if (id === skip) continue;
    const at = target.get(id);
    const delta = (pos.x - point.x)**2 + (pos.y - point.y)**2;
    if (at && delta < distance) { distance = delta; wanted = offset(at, point, pos); }
  }
  return wanted;
}

/**
 * 用户保存的是旧坐标系中的位移。每次按新的列布局投影，一次改动只影响被拖动的节点。
 * 保留基准坐标供拖放及撤销反向映射，窗口变化不触发写入。
 */
export function prepareOverview(nodes: Record<string, Topic>, initial: LayoutPosition[] = []) {
  let list: Topic[] | undefined;
  let choose: ReturnType<typeof prepareColumns> | undefined;
  let original: Map<string, Point> | undefined;
  let last: { plan: BranchLayout; packed: boolean; saved: LayoutPosition[]; view: Overview } | undefined;
  return (size: Size, docked = false, saved = initial) => {
    if (size.width < 1 || size.height < 1) return null;
    // 只在首次看全部时计算候选列。移动单张卡片和临时切回聚焦都不改变树形。
    list ??= Object.values(nodes);
    choose ??= prepareColumns(list);
    const plan = choose(rate(size, docked));
    if (!plan) return null;
    const packed = shouldPack(plan, room(size, docked));
    if (last?.plan === plan && last.saved === saved && last.packed === packed && last.view.docked === docked) return last.view;
    if (saved.length) original ??= placeNodes(list, []);
    const view = projectOverview(packed ? pack(plan) : plan, saved, original, docked);
    last = {plan, packed, saved, view};
    return view;
  };
}

export function projectOverview(plan: BranchLayout, saved: LayoutPosition[], original: Map<string, Point> | undefined, docked: boolean): Overview {
  const home = plan.places;
  const places = new Map(home);
  const moved = new Set<string>();
  let left = 0, top = 0, right = plan.width, bottom = plan.height;
  if (original) {
    for (const entry of saved) {
      const id = entry.nodeId;
      const local = home.get(id), full = original.get(id);
      if (!local || !full || (entry.x === full.x && entry.y === full.y)) continue;
      places.delete(id);
      // 很宽的旧图上，跨列拖入的独立起点可能与自己的自然位置相隔数十屏。
      // 以旧落点附近的节点作参照，防止把已经折行的分支再次撑成一长条。
      const outside = (p: Point) => p.x < -NODE_SIZE.width || p.x > plan.width ||
        p.y < -2*NODE_SIZE.height || p.y > plan.height + NODE_SIZE.height;
      let desired = offset(local, entry, full);
      if (outside(desired)) desired = nearby(entry, original, home, id);
      const spot = outside(desired) ? local : clearSpot(desired, places.values());
      places.set(id, spot);
      if (Math.abs(spot.x - local.x) + Math.abs(spot.y - local.y) > 8) moved.add(id);
      left = Math.min(left, spot.x);
      top = Math.min(top, spot.y);
      right = Math.max(right, spot.x + NODE_SIZE.width);
      bottom = Math.max(bottom, spot.y + NODE_SIZE.height);
    }
  }
  return { ...plan, layoutKey: [plan.columns, plan.width, plan.height, docked].join('/'),
    home, places, moved, left, top, docked, width: right - left, height: bottom - top };
}

export function overviewCamera(view: Overview, focus: Point | undefined, size: Size, atZoom?: number): Viewport {
  const open = room(size, view.docked);
  const across = open.width / view.width;
  const down = open.height / view.height;
  const zoom = atZoom ?? Math.min(1.5, Math.max(.62, across), Math.max(open.floor, down));
  const axis = (start: number, length: number, available: number, at: number, pad: number) => {
    const extra = available - length * zoom;
    if (extra >= 0) return pad + extra/2 - start * zoom;
    return Math.max(pad + extra - start * zoom, Math.min(pad - start * zoom, pad + available/2 - at * zoom));
  };
  return {
    x: axis(view.left, view.width, open.width, (focus?.x ?? view.left) + NODE_SIZE.width/2, open.x),
    y: axis(view.top, view.height, open.height, (focus?.y ?? view.top) + NODE_SIZE.height/2, open.top),
    zoom,
  };
}

export function originalPoint(nodes: Record<string, Topic>, saved: LayoutPosition[], view: Overview, point: Point, id?: string) {
  const list = Object.values(nodes);
  const original = view.basis ? new Map(view.basis) : placeNodes(list, saved);
  if (view.basis) for (const point of saved) if (original.has(point.nodeId)) original.set(point.nodeId, point);
  const local = id && view.home.get(id);
  if (id && local) {
    const base = (view.basis ?? (saved.length ? placeNodes(list, []) : original)).get(id);
    original.delete(id);
    if (base) return clearSpot(offset(base, point, local), original.values());
  }
  // 新起点没有历史坐标。以最邻近的节点作为落点参照。
  return clearSpot(nearby(point, view.places, original), original.values());
}
