import type { LayoutPosition } from '../../shared/types';
import { GAP, NODE_SIZE, placeNodes, treeLayout, type Point, type Size, type Topic } from './layout.ts';

/** 独立区：先放到一边的节点，画在主图右边的一个框里。只管画在哪，归属、连线、能看到什么都不变。 */
export type Area = Point & Size;

const PAD = 24;
/** 框顶上写名字的那一行。 */
export const AREA_HEAD = 48;
const AWAY = 72;
/** 一行最多排这么多列，再多就换行，不拉成一长条。 */
const COLUMNS = 3;
const STEP = { x: NODE_SIZE.width + GAP.x, y: NODE_SIZE.height + GAP.y };

/** 它自己，或者上面哪一级被放到了一边。放回来时要放的是这一个。 */
export function asideRoot(nodes: Record<string, Topic>, id: string): string | null {
  const seen = new Set<string>();
  for (let node = nodes[id]; node && !seen.has(node.id); node = nodes[node.parentId ?? '']) {
    if (node.placement === 'independent') return node.id;
    seen.add(node.id);
  }
  return null;
}

export const contains = (area: Area, point: Point): boolean => {
  const [x, y] = [point.x + NODE_SIZE.width / 2, point.y + NODE_SIZE.height / 2];
  return x > area.x && x < area.x + area.width && y > area.y && y < area.y + area.height;
};

/** 主图照旧排；放到一边的连同它们下面的，另排在右边。 */
export function arrange(nodes: Topic[], saved: LayoutPosition[]): { places: Map<string, Point>; area: Area | null; inside: Set<string> } {
  const all = Object.fromEntries(nodes.map((node) => [node.id, node]));
  const inside = new Set(nodes.filter((node) => asideRoot(all, node.id)).map((node) => node.id));
  const places = placeNodes(nodes.filter((node) => !inside.has(node.id)), saved.filter((item) => !inside.has(item.nodeId)));
  if (!inside.size) return { places, area: null, inside };

  const main = [...places.values()];
  const left = (main.length ? Math.max(...main.map((point) => point.x)) + NODE_SIZE.width + AWAY : 0) + PAD;
  const top = (main.length ? Math.min(...main.map((point) => point.y)) : 0) + AREA_HEAD;
  const away = nodes.filter((node) => inside.has(node.id));
  let [column, row, tallest, right, bottom] = [0, 0, 0, 0, 0];
  for (const root of away.filter((node) => !node.parentId || !inside.has(node.parentId))) {
    const tree = treeLayout(away.filter((node) => isUnder(all, node.id, root.id)));
    const columns = Math.round(Math.max(...tree.map((item) => item.x)) / STEP.x) + 1;
    const rows = Math.round(Math.max(...tree.map((item) => item.y)) / STEP.y) + 1;
    if (column && column + columns > COLUMNS) [column, row, tallest] = [0, row + tallest, 0];
    for (const item of tree) places.set(item.nodeId, { x: left + column * STEP.x + item.x, y: top + row * STEP.y + item.y });
    column += columns;
    tallest = Math.max(tallest, rows);
    right = Math.max(right, column);
    bottom = row + tallest;
  }
  return {
    places, inside,
    area: { x: left - PAD, y: top - AREA_HEAD, width: right * STEP.x - GAP.x + 2 * PAD, height: bottom * STEP.y - GAP.y + AREA_HEAD + PAD },
  };
}

function isUnder(nodes: Record<string, Topic>, id: string, rootId: string): boolean {
  const seen = new Set<string>();
  for (let node = nodes[id]; node && !seen.has(node.id); node = nodes[node.parentId ?? '']) {
    if (node.id === rootId) return true;
    seen.add(node.id);
  }
  return false;
}
