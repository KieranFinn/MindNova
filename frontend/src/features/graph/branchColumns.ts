import { NODE_SIZE as TILE, type Point, type Size, type Topic } from './layout.ts';

/**
 * 星图的临时阅读坐标。树先分成完整分支，列内按创建顺序自上向下读。
 * 同一分支的标题和下级一起换列。超过列高的子树也可以在自己内部继续分列。
 */
export type Route = { kind: 'rail' | 'fork' | 'stem' | 'straight' | 'turn'; inset?: number };
export type BranchLayout = Size & {
  places: Map<string, Point>;
  routes: Map<string, Route>;
  parents: Set<string>;
  columns: number;
};

const W = TILE.width;
const H = TILE.height;
const INDENT = 22;
const BETWEEN = 20;
const RAIL = 20;
const GAP = 12;
export const LEVEL = 40;

interface Part extends Size {
  id: string;
  // 节点的左端到整棵子树的左端。
  anchor: number;
  children: Placed[];
  columns: number;
}
type Placed = Point & { part: Part; route: Route };
type Tree = { id: string; children: Tree[]; weight: number; depth: number };
const straight: Route = { kind: 'straight' };

/** 悬空引用仍是可见起点。循环关系断在首次回访处，不修改传入的节点和连线。 */
function forest(list: Topic[]) {
  const byId = new Map(list.map(({ id }) => [id, { id, children: [], weight: 1, depth: 0 } as Tree]));
  const roots: Tree[] = [];
  const leaders = new Map<string, string>();
  // 压缩已串起来的路径。接入长链时，不必为每个后代再走一遍所有祖先。
  function leader(id: string) {
    let root = id;
    while (leaders.has(root)) root = leaders.get(root)!;
    while (leaders.has(id)) {
      const next = leaders.get(id)!;
      leaders.set(id, root);
      id = next;
    }
    return root;
  }
  for (const node of [...list].sort((a,b) => a.createdAt.localeCompare(b.createdAt))) {
    const {id, parentId} = node;
    const parent = parentId && byId.get(parentId);
    const child = byId.get(id)!;
    const root = parent ? leader(parent.id) : id;
    if (!parent || root === id) roots.push(child);
    else {
      leaders.set(id, root);
      parent.children.push(child);
    }
  }
  const order = [...roots];
  const headings = new Set<string>();
  for (let i = 0; i < order.length; i++) {
    const item = order[i];
    if (item.children.length) headings.add(item.id);
    for (const child of item.children) { child.depth = item.depth + 1; order.push(child); }
  }
  for (const item of order.reverse()) {
    item.weight = 1 + item.children.reduce((sum, sub) => sum + sub.weight, 0);
  }
  return { roots, headings, bottomUp: order };
}

const leaf = (id: string): Part => ({ id, width: W, height: H, anchor: 0, children: [], columns: 1 });

function vertical(id: string, parts: Part[]): Part {
  const result = leaf(id);
  const single = parts.length === 1;
  const x = single ? 0 : INDENT;
  if (single) result.anchor = parts[0].anchor;
  for (const part of parts) {
    const y = result.height + (single ? BETWEEN : GAP);
    result.children.push({ x, y, part, route: single ? straight : {kind: 'stem'} });
    result.height = y + part.height;
    result.width = Math.max(result.width, x + part.width);
  }
  result.columns = parts[0]?.columns ?? 1;
  return result;
}

type Band = { parts: Part[]; height: number; width: number };
function columns(id: string, parts: Part[], limit: number): Part {
  const bands: Band[] = [];
  for (const part of parts) {
    let band = bands[bands.length - 1];
    const gap = part.height === H ? GAP : BETWEEN;
    if (!band || band.height + gap + part.height > limit) {
      band = {parts: [], height: 0, width: 0};
      bands.push(band);
    }
    band.height += (band.parts.length ? gap : 0) + part.height;
    band.width = Math.max(band.width, part.width);
    band.parts.push(part);
  }
  if (bands.length === 1 && id) return vertical(id, parts);
  const result = leaf(id);
  result.columns = bands.length;
  let x = 0;
  for (const band of bands) {
    // 同一列有多组才保留贯穿全列的上级连线。单组从正上方接入，避免横线绕远。
    const shared = Boolean(id && band.parts.length > 1);
    if (shared) x += RAIL;
    let y = id ? H + LEVEL : 0;
    for (const part of band.parts) {
      const route: Route = shared ? {kind: 'rail', inset: RAIL + part.anchor} : {kind: 'fork'};
      if (part !== band.parts[0]) y += part.height === H ? GAP : BETWEEN;
      result.children.push({ x, y, part, route });
      y += part.height;
    }
    result.height = Math.max(result.height, y);
    x += band.width + BETWEEN;
  }
  result.width = x - BETWEEN;
  result.anchor = (result.width - W) / 2;
  return result;
}

function group(roots: Tree[], bottomUp: Tree[], budget: number): Part {
  const packed = new Map<Tree, Part>();
  for (const node of bottomUp) {
    if (!node.children.length) { packed.set(node, leaf(node.id)); continue; }
    const rows = budget - node.depth;
    const limit = Math.max(1, rows - 1) * (H + GAP) - GAP;
    const parts = node.children.map(child => packed.get(child)!);
    const stacked = node.weight <= rows || parts.length === 1;
    packed.set(node, stacked ? vertical(node.id, parts) : columns(node.id, parts, limit));
  }
  return roots.length === 1 ? packed.get(roots[0])! :
    columns('', roots.map(t => packed.get(t)!), budget * (H + GAP) - GAP);
}

function draw(root: Part, parents: Set<string>): BranchLayout {
  const places = new Map<string, Point>();
  const routes = new Map<string, Route>();
  const stack: Placed[] = [{x: 0, y: 0, part: root, route: straight}];
  while (stack.length) {
    const { x, y, part, route } = stack.pop()!;
    if (part.id) {
      places.set(part.id, { x: x + part.anchor, y });
      routes.set(part.id, route);
    }
    for (const child of part.children) stack.push({ ...child, x: x + child.x, y: y + child.y });
  }
  return { places, routes, parents, columns: root.columns, width: root.width, height: root.height };
}

/** 单一路径按行折返。下一步接在本行末端，无需从右边追一条线到最左端。 */
function chain(nodes: Tree[], count: number, parents: Set<string>): BranchLayout {
  const places = new Map<string, Point>();
  const routes = new Map<string, Route>();
  nodes.forEach((item, i) => {
    const row = Math.floor(i / count);
    const offset = i % count;
    const column = row % 2 ? count - 1 - offset : offset;
    places.set(item.id, { x: column * (W + BETWEEN), y: row * (H + BETWEEN) });
    routes.set(item.id, offset ? {kind: 'turn'} : straight);
  });
  return { places, routes, parents, columns: count, width: count * (W + BETWEEN) - BETWEEN,
    height: Math.ceil(nodes.length / count) * (H + BETWEEN) - BETWEEN };
}

type Score = (size: Size) => number;

/** 结构未变时只比较候选布局的宽高。只留一套完整的坐标，拖动窗口边缘时按需换列。 */
export function prepareColumns(list: Topic[]) {
  const {roots, headings, bottomUp} = forest(list);
  if (!roots.length) return () => null;
  const longest = [roots[0]];
  while (longest[longest.length - 1].children.length === 1) {
    longest.push(longest[longest.length - 1].children[0]);
  }
  const line = longest.length === list.length;
  const sizes = new Map<number, Size>();
  if (line) {
    // 相同行数只保留宽度最小的折返方式。
    let last = 0;
    for (let n = 1; n <= list.length; n++) {
      const rows = Math.ceil(list.length / n);
      if (rows === last) continue;
      last = rows;
      sizes.set(n, {width: n * (W + BETWEEN) - BETWEEN, height: rows * (H + BETWEEN) - BETWEEN});
    }
  } else {
    const budgets = new Set<number>([list.length]);
    for (let k = 1; k <= list.length; k = k < 20 ? k + 1 : Math.ceil(k * 1.18)) budgets.add(k);
    for (const branch of roots.length === 1 ? roots[0].children : roots) {
      if (branch.weight > 2 && budgets.size < 64) budgets.add(branch.weight + 1);
    }
    for (const k of budgets) {
      const {width, height} = group(roots, bottomUp, k);
      sizes.set(k, {width, height});
    }
  }
  let last: { budget: number; result: BranchLayout } | undefined;
  return (score: Score) => {
    let budget = 1, rating = -Infinity;
    for (const [k, size] of sizes) {
      const value = score(size);
      if (value > rating) { rating = value; budget = k; }
    }
    if (last?.budget === budget) return last.result;
    const result = line ? chain(longest, budget, headings) : draw(group(roots, bottomUp, budget), headings);
    last = {budget, result};
    return result;
  };
}
