import type { LayoutPosition } from '../../shared/types';
import { NODE_SIZE, STEP, clearSpot, opening, placeNodes, type Limits, type Point, type Size, type Topic } from './layout.ts';
import type { Overview } from './mapOverview.ts';
import { recoverPlaces } from './autoSpots.ts';
import type { Viewport } from './viewport.ts';

/** 只留布局所需的编号和坐标。按区域、侧栏与全屏分开，绝不写成用户的手动坐标。 */
export interface MapFrame {
  frame: string;
  size?: Size;
  places: Map<string, Point>;
  home: Map<string, Point>;
  pins: Map<string, Point>;
  parents: Map<string, string | null>;
  overview?: Overview;
}

export interface DropPosition {
  id?: string;
  stored: Point;
  shown: Point;
}

interface Options {
  frame: string;
  nodes: Record<string, Topic>;
  saved: LayoutPosition[];
  overview?: Overview;
  size: Size;
  camera: Viewport;
  drop?: DropPosition;
  recovered?: ReadonlyMap<string, Point>;
}

const same = (a?: Point, b?: Point) => a?.x === b?.x && a?.y === b?.y;
const far: Limits = { left: -Infinity, right: Infinity, top: -Infinity, bottom: Infinity };

function visible(size: Size, camera: Viewport, docked: boolean): Limits {
  const { x, y, zoom } = camera;
  return {
    left: (8 - x) / zoom, right: (size.width - 8 - x) / zoom - NODE_SIZE.width,
    top: (8 - y) / zoom, bottom: (size.height - (docked ? 8 : 52) - y) / zoom - NODE_SIZE.height,
  };
}

function nextTo(node: Topic, places: Map<string, Point>, nodes: Record<string, Topic>, limits: Limits) {
  const upper = node.abstractionReason
    ? [...places].filter(([id]) => nodes[id]?.parentId === node.id).map(([, p]) => p) : [];
  const from = node.parentId ? [node.parentId] : node.sources.filter(s => s.kind === 'merge').map(s => s.sourceId);
  const nearby = upper.length ? upper : from.flatMap(id => places.get(id) ?? []);
  const anchor = places.values().next().value ?? { x: 0, y: 0 };
  let at: Point = { x: anchor.x + STEP.x, y: anchor.y };
  let range = limits;
  let outside = far;
  if (nearby.length) {
    const xs = nearby.map(p => p.x);
    const x = (Math.min(...xs) + Math.max(...xs)) / 2;
    const ys = nearby.map(p => p.y);
    if (upper.length) {
      const y = Math.min(...ys);
      at = { x, y: y - STEP.y };
      outside = { ...far, bottom: y - NODE_SIZE.height - 8 };
      range = { ...limits, bottom: Math.min(limits.bottom, outside.bottom) };
    } else {
      const y = Math.max(...ys);
      at = { x, y: y + STEP.y };
      outside = { ...far, top: y + NODE_SIZE.height + 8 };
      range = { ...limits, top: Math.max(limits.top, outside.top) };
    }
  }
  // 已经没有可见空位时扩展画布，不把原来的图缩小一遍。
  return opening(at, places.values(), range) ?? opening(at, places.values(), outside)!;
}

function extend(view: Overview, places: Map<string, Point>, home: Map<string, Point>, parents: Map<string, string | null>,
  before: MapFrame): Overview {
  const headings = new Set<string>(), moved = new Set<string>();
  const routes: Overview['routes'] = new Map();
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const [id, point] of places) {
    const parent = parents.get(id);
    if (parent) headings.add(parent);
    const route = view.routes.get(id);
    if (route && parent === before.parents.get(id)) routes.set(id, route);
    if (!same(point, home.get(id))) moved.add(id);
    left = Math.min(left, point.x); top = Math.min(top, point.y);
    right = Math.max(right, point.x + NODE_SIZE.width);
    bottom = Math.max(bottom, point.y + NODE_SIZE.height);
  }
  return { ...view, places, home, parents: headings, moved, routes, left, top, width: right - left, height: bottom - top };
}

/** 第一次、真实尺寸改变和手动整理才分列。增加、暂存和恢复只给变动项找位置。 */
export function stableMap(before: MapFrame | undefined, options: Options): MapFrame {
  const { frame, nodes, saved, overview, size, camera, drop } = options;
  const list = Object.values(nodes);
  const pins = new Map(saved.map(p => [p.nodeId, p]));
  const parents = new Map(list.map(n => [n.id, n.parentId]));
  if (!before || frame !== before.frame || !list.some(n => before.places.has(n.id))) {
    const natural = overview?.places ?? placeNodes(list, saved);
    const home = overview?.home ?? (saved.length ? placeNodes(list, []) : natural);
    const places = recoverPlaces(natural, pins, options.recovered);
    const first = { frame, places, home, overview, pins, parents, size };
    if (overview && natural !== places) first.overview = extend(overview, places, home, parents, first);
    return first;
  }
  const places = new Map<string, Point>(), home = new Map<string, Point>();
  const incoming: Topic[] = [];
  for (const node of list) {
    const { id, parentId } = node;
    const was = before.places.get(id);
    if (was && before.home.has(id)) home.set(id, before.home.get(id)!);
    if (was && same(pins.get(id), before.pins.get(id))) places.set(id, was);
    else incoming.push(node);
    // 原起点被新上层归纳后留在原位。只有用户主动换过层级的节点才重新选落点。
    if (was && before.parents.get(id) !== parentId && parentId && before.places.has(parentId) && places.delete(id)) {
      incoming.push(node);
    }
  }
  if (!incoming.length && places.size === before.places.size
    && list.every(n => before.parents.get(n.id) === n.parentId)) {
    return before.size?.width === size.width && before.size.height === size.height ? before : {...before,size};
  }

  const limits = visible(size, camera, before.overview?.docked ?? false);
  let basis: Map<string, Point> | undefined;
  for (const node of incoming) {
    const { id } = node;
    const pin = pins.get(id);
    const changed = before.places.has(id) && node.parentId !== before.parents.get(id);
    const origin = (!changed && home.get(id)) || nextTo(node, places, nodes, limits);
    home.set(id, origin);
    let at = origin;
    if (pin && drop && (!drop.id || drop.id === id) && same(pin, drop.stored)) at = drop.shown;
    else if (pin && !before.overview) at = pin;
    else if (pin && !changed && before.places.has(id)) {
      basis ??= placeNodes(list, []);
      const base = basis.get(id);
      if (base) at = { x: origin.x + pin.x - base.x, y: origin.y + pin.y - base.y };
    } else if (pin && !changed) at = overview?.places.get(id) ?? pin;
    places.set(id, clearSpot(at, places.values()));
  }
  const extended = before.overview && extend(before.overview, places, home, parents, before);
  return { frame, places, home, pins, parents, size, overview: extended };
}

/** 回放终点只借同一张图的排版。旧步骤、手动移动后的旧帧和其他尺寸各自排版。 */
export function matchesFrame(map:MapFrame | undefined, nodes:Record<string,Topic>, pins:LayoutPosition[], size:Size) {
  return map?.size && Math.abs(map.size.width-size.width)<=2 && Math.abs(map.size.height-size.height)<=2
    && map.places.size === Object.keys(nodes).length && map.pins.size === pins.length
    && pins.every(pin=>same(map.pins.get(pin.nodeId),pin))
    && Object.values(nodes).every(n => map.places.has(n.id) && map.parents.get(n.id) === n.parentId);
}
