import type { LayoutPosition } from '../../shared/types';
import { GAP, NODE_SIZE, STEP, placeNodes, treeLayout, type Point, type Size, type Topic } from './layout.ts';

/** 独立区：先放到一边的节点，画在主图右边的一个框里。只管画在哪，归属、连线、能看到什么都不变。 */
export type Area = Point & Size;

const PAD = 24;
/** 框顶上写名字的那一行。 */
export const AREA_HEAD = 48;
const AWAY = 72;
/** 一行最多排这么多列，再多就换行，不拉成一长条。 */
const COLUMNS = 3;

/** 自由区只展示最外层的暂存分支。清单、星图和回放在同一批节点内共用路径结果。 */
export function asideRoot(nodes: Record<string, Topic>, id: string, known = new Map<string, string | null>()) {
  const trail: Topic[] = [];
  let node: Topic | undefined = nodes[id];
  while (node && !known.has(node.id)) {
    known.set(node.id, null); // 循环引用在第一次回访处停止。
    trail.push(node);
    node = node.parentId ? nodes[node.parentId] : undefined;
  }
  let owner = node ? known.get(node.id) ?? null : null;
  for (let i = trail.length - 1; i >= 0; i--) {
    const child = trail[i];
    if (!owner && child.placement === 'independent') owner = child.id;
    known.set(child.id, owner);
  }
  return owner;
}

export const contains = (area: Area, point: Point): boolean => {
  const [x, y] = [point.x + NODE_SIZE.width / 2, point.y + NODE_SIZE.height / 2];
  return x > area.x && x < area.x + area.width && y > area.y && y < area.y + area.height;
};

/** 主图照旧排；放到一边的连同它们下面的，另排在右边。 */
export function arrange(nodes: Topic[], saved: LayoutPosition[]): { places: Map<string, Point>; area: Area | null; inside: Set<string> } {
  const inside = new Set<string>();
  if (!nodes.some(node => node.placement === 'independent')) return { places: placeNodes(nodes, saved), area: null, inside };
  const all = Object.fromEntries(nodes.map((node) => [node.id, node]));
  const known = new Map<string, string | null>();
  const groups = new Map<string, Topic[]>();
  for (const node of nodes) {
    const head = asideRoot(all, node.id, known);
    if (!head) continue;
    inside.add(node.id);
    const group = groups.get(head);
    if (group) group.push(node);
    else groups.set(head, [node]);
  }
  const places = placeNodes(nodes.filter((node) => !inside.has(node.id)), saved);

  const main = [...places.values()];
  const left = (main.length ? Math.max(...main.map((point) => point.x)) + NODE_SIZE.width + AWAY : 0) + PAD;
  const top = (main.length ? Math.min(...main.map((point) => point.y)) : 0) + AREA_HEAD;
  let [column, row, tallest, right, bottom] = [0, 0, 0, 0, 0];
  for (const root of nodes) {
    const members = groups.get(root.id);
    if (!members) continue;
    const tree = treeLayout(members);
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
