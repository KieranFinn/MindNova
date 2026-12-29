import { clearSpot, family, NODE_SIZE, placeNodes, type Point, type Size, type Topic } from './layout.ts';
import type { LayoutPosition } from '../../shared/types';

/** 仅在思维星图里启用。既不改变节点的父子关系，也不保存预览坐标。 */
export const FOCUS_THRESHOLD = 32;
const ROW = NODE_SIZE.height + 22;
const SIDE = NODE_SIZE.width / 2 + 20;
const PADDING = 8;

export function focusTree(nodes: Record<string, Topic>, active: string | null, size: Size, requested?: number) {
  const { children, roots, ordered: list } = family(Object.values(nodes));
  const current = (active && nodes[active]) || roots[0] || list[0];
  if (!current) return null;
  // 选中叶子时继续显示它的同伴。兄弟间切换不用重排。
  const center = children.has(current.id) ? current : current.parentId ? nodes[current.parentId] : undefined;
  const peers = center ? children.get(center.id) ?? [] : roots;
  // 短窗口优先保留当前组。绝不为凑齐一屏把标题压成几个像素。
  const rows = Math.max(2, Math.min(9, Math.floor(((size.height - PADDING * 2) / .68 - NODE_SIZE.height) / ROW) + 1));
  const across = peers.length >= 3 && size.width > 660 && (peers.length * 192 - 24) * .72 <= size.width - 24;
  const trail: Topic[] = center ? [center] : [];
  // 只有单一子项的长路径，预留一半给后续步骤。多分支优先保留同组节点。
  const line = Boolean(center && peers.length === 1);
  // 临时预测往往只有一层。窄长的右栏让每个标题单独占行，统一接到左侧的主干。
  const column = !line && size.width < 410 && size.height >= 270 && peers.length > 0 && peers.every(n => n.predicted);
  const room = line ? Math.floor(rows / 2) : Math.max(rows >= 3 ? 2 : 1, rows - (across ? 1 : Math.ceil(peers.length / 2)));
  const previous = () => {
    const id = trail[0]?.parentId;
    if (!id || !nodes[id] || trail.includes(nodes[id])) return false;
    trail.unshift(nodes[id]);
    return true;
  };
  while (trail.length < room && previous()) { /* 沿父级回溯 */ }
  const capacity = column ? Math.max(1, Math.floor((size.height - PADDING * 2 - NODE_SIZE.height) / ROW))
    : across ? peers.length : (rows - trail.length) * 2;
  const pages = Math.max(1, Math.ceil(peers.length / capacity));
  const selected = Math.max(0, peers.findIndex(n => n.id === current.id));
  const page = Math.max(0, Math.min(pages - 1, requested ?? Math.floor(selected / capacity)));
  const items = peers.slice(page * capacity, (page + 1) * capacity);
  if (line) {
    while (trail.length + items.length < rows) {
      const next = children.get(items[items.length - 1].id);
      if (next?.length !== 1 || trail.includes(next[0]) || items.includes(next[0])) break;
      items.push(next[0]);
    }
    while (trail.length + items.length < rows && previous()) { /* 路径末端补足前文 */ }
  }
  const shown: Record<string, Topic> = Object.create(null);
  const positions: LayoutPosition[] = [];
  const visible = new Set([...trail, ...items].map(n => n.id));
  const step = across
    ? Math.max(ROW, Math.min(170, (size.height - PADDING * 2 - NODE_SIZE.height) / Math.max(1, trail.length))) : ROW;
  function push(node: Topic, x: number, row: number) {
    const folded = children.get(node.id)?.filter(child => !visible.has(child.id)).length;
    shown[node.id] = folded ? { ...node, foldedCount: folded } : node;
    positions.push({ nodeId: node.id, x, y: row * step });
  }
  trail.forEach((node, i) => push(node, 0, i));
  items.forEach((node, i) => {
    if (line) push(node, 0, trail.length + i);
    else if (column) push(node, SIDE, trail.length + i);
    else if (across) push(node, (i - (items.length - 1) / 2) * 192, trail.length);
    else {
      const alone = i % 2 === 0 && i === items.length - 1;
      push(node, alone ? 0 : i % 2 ? SIDE : -SIDE, trail.length + Math.floor(i / 2));
    }
  });
  return {
    shown, positions, page, pages, across, hidden: list.length - positions.length,
    // 切换同一组内的叶子时保留镜头。不同组不把上一组的节点当成刚删除。
    scope: JSON.stringify([across, column, ...positions.map(p => p.nodeId)]),
  };
}

type FocusTree = NonNullable<ReturnType<typeof focusTree>>;

/** 缩放控制在标题栏，居中使用整块画布。极短时保住当前卡片。 */
export function focusCamera(points: Point[], focus: Point | undefined, size: Size) {
  const left = Math.min(...points.map(p => p.x));
  const right = Math.max(...points.map(p => p.x)) + NODE_SIZE.width;
  const height = Math.max(...points.map(p => p.y)) + NODE_SIZE.height;
  const room = Math.max(1, size.height - PADDING * 2);
  const width = Math.max(1, size.width - 20);
  const zoom = Math.max(.5, Math.min(size.width < 400 && right - left > 300 ? .74 : 1.04, width / (right - left), room / height));
  const x = (size.width - (right + left) * zoom) / 2;
  const spare = size.height - height * zoom;
  const y = spare < 0 && focus
    ? Math.min(0, Math.max(spare, size.height / 2 - (focus.y + NODE_SIZE.height / 2) * zoom))
    : spare / 2;
  return { x, y, zoom };
}

/** 对局部卡片的手动移动，用位移量投回原图。其他节点（包括未显示的）继续使用原坐标。 */
export function wholeMove(nodes: Record<string, Topic>, saved: LayoutPosition[], view: FocusTree, end: LayoutPosition) {
  const start = view.positions.find(p => p.nodeId === end.nodeId);
  if (!start) return null;
  const whole = placeNodes(Object.values(nodes), saved);
  const origin = whole.get(end.nodeId);
  if (!origin) return null;
  whole.delete(end.nodeId);
  const point = clearSpot({ x: origin.x + end.x - start.x, y: origin.y + end.y - start.y }, whole.values());
  return { nodeId: end.nodeId, ...point };
}
