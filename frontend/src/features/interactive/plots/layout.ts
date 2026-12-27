import { clamp, tau, type Point } from './paint.ts';

export type GraphType = 'network' | 'flow' | 'tree';
export interface Plan {
  spots: Point[];
  order: number[];
  width: number;
  height: number;
  style: 'network' | 'row' | 'levels' | 'compact';
}

export function connections(kind: GraphType, edges: number[][], id: number) {
  const outgoing = new Set<number>(), incoming = new Set<number>();
  for (const [a, b] of edges) {
    if (a === id) outgoing.add(b);
    if (b === id) (kind === 'network' ? outgoing : incoming).add(a);
  }
  return { outgoing: [...outgoing], incoming: [...incoming] };
}

/** 只有连线实际跨过同一行或列的中间节点时才改走侧边。 */
export function skipAxis(points: Point[], from: number, to: number) {
  const a = points[from], b = points[to];
  if (Math.abs(a.x - b.x) < .01 && points.some(p =>
    Math.abs(a.x - p.x) < .01 && (p.y - a.y) * (p.y - b.y) < 0)) return 'vertical';
  if (Math.abs(a.y - b.y) < .01 && points.some(p =>
    Math.abs(a.y - p.y) < .01 && (p.x - a.x) * (p.x - b.x) < 0)) return 'horizontal';
}

export function splitLevels(n: number, edges: number[][]) {
  const parents = Array.from({ length: n }, (_, i) => connections('tree', edges, i).incoming);
  const remaining = new Set(parents.map((_, i) => i));
  const levels: number[][] = [], ranks = Array(n).fill(0) as number[];
  while (remaining.size) {
    const row = [...remaining].filter(id => parents[id].every(source => !remaining.has(source)));
    // 方向有闭环的图用顺序排列保留环边，不人为增加根节点。
    if (row.length === 0) return [];
    const center = (id: number) => {
      const sources = parents[id];
      return sources.reduce((a, p) => a + ranks[p], 0) / (sources.length || 1);
    };
    row.sort((a, b) => center(a) - center(b) || a - b);
    row.forEach((id, i) => {
      remaining.delete(id);
      ranks[id] = (i + .5) / row.length;
    });
    levels.push(row);
  }
  return levels;
}

function radial(order: number[], edges: number[][], width: number, height: number): Plan | undefined {
  const n = order.length, rank = Math.max(1, n - 1);
  if (n > 13) return;
  const dx = Math.min(120, width * .31), dy = Math.min(58, height * .22);
  if (dx < 40 || dy < 33) return;
  const hub = n > 3 && connections('network', edges, order[0]).outgoing.length > 2;
  const spots: Point[] = [];
  const cx = width / 2 + 8, cy = height / 2 + 34;
  const rx = Math.max(1, (width - dx) / 2 - 6), ry = Math.max(1, (height - dy) / 2 - 5);
  for (let i = 0; i < n; i++) {
    const angle = tau * (i - (hub ? 1 : 0)) / (hub ? rank : n) - (n === 2 ? 0 : Math.PI / 2);
    spots[order[i]] = hub && !i ? { x: cx, y: cy } : { x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) };
  }
  // 在确定的位置开始，短暂松弛。只在创建与尺寸变化时计算，进度和手势不会触发迭代。
  const wanted = Math.sqrt(width * height / n) * .86;
  const force = spots.map(() => ({ x: 0, y: 0 }));
  for (let pass = 0; pass < 30; pass++) {
    for (const v of force) v.x = v.y = 0;
    const push = (i: number, j: number, edge: boolean) => {
      const x = spots[i].x - spots[j].x, y = spots[i].y - spots[j].y;
      const r = Math.max(1, Math.hypot(x, y));
      const f = edge ? (wanted - r) * .1 : wanted ** 2 / r * .055;
      force[i].x += x / r * f;
      force[i].y += y / r * f;
      force[j].x -= x / r * f;
      force[j].y -= y / r * f;
    };
    for (const [a, b] of edges) push(a, b, true);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) push(i, j, false);
    for (let i = 0; i < n; i++) {
      const p = spots[i], gain = (.6 - pass / 60);
      p.x = clamp(p.x + (force[i].x + (cx - p.x) * .035) * gain, cx - rx, cx + rx);
      p.y = clamp(p.y + (force[i].y + (cy - p.y) * .035) * gain, cy - ry, cy + ry);
    }
  }
  let ratio = 1;
  for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) {
    const x = Math.abs(spots[i].x - spots[j].x) / dx;
    const y = Math.abs(spots[i].y - spots[j].y) / dy;
    ratio = Math.min(ratio, Math.max(x, y) * .94);
  }
  if (dy * ratio < 32 || dx * ratio < 41) return;
  return { spots, order, width: dx * ratio, height: dy * ratio, style: 'network' };
}

function packed(order: number[], width: number, height: number): Plan {
  const n = order.length;
  let columns = 1, best = -Infinity;
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const score = Math.min(width / cols / 2.25, height / rows) - (cols * rows - n) * .6;
    if (score > best) { best = score; columns = cols; }
  }
  const stepX = width / columns, stepY = height / Math.ceil(n / columns);
  const spots: Point[] = [];
  order.forEach((id, i) => {
    const row = Math.floor(i / columns), col = row % 2 ? columns - 1 - (i % columns) : i % columns;
    spots[id] = { x: 8 + (col + .5) * stepX, y: 34 + (row + .5) * stepY };
  });
  const compact = stepX < 59 || stepY < 29;
  return { spots, order, width: Math.min(132, stepX * .78), height: Math.min(40, stepY * .69), style: compact ? 'compact' : 'row' };
}

export function layout(kind: GraphType, n: number, edges: number[][], w: number, h: number): Plan {
  const width = w - 16, height = h - 42;
  const base = Array.from({ length: n }, (_, i) => i);
  if (kind === 'network') {
    const degrees = base.map(i => connections(kind, edges, i).outgoing.length);
    const order = base.sort((a,b) => degrees[b] - degrees[a] || a - b);
    return radial(order, edges, width, height) ?? packed(order, width, height);
  }
  const levels = splitLevels(n, edges);
  if (levels.length === 0) return packed(base, width, height);
  const order = levels.flat(), rows = levels.length, widest = Math.max(...levels.map(row => row.length));
  if (kind === 'flow' && widest === 1 && width >= n * 90) {
    const spots: Point[] = [], stride = Math.min(204, width / n);
    order.forEach((id, i) => {
      spots[id] = { x: w / 2 + (i - (n - 1) / 2) * stride, y: 34 + height / 2 };
    });
    return { spots, order, width: Math.min(156, stride * .78), height: 40, style: 'row' };
  }
  // 有分叉时保持同一方向。蛇形折行只用于没有分支的长链。
  if (widest === 1 && height / rows < 36) return packed(order,width,height);
  const spots: Point[] = [];
  const rowStep = Math.min(height / rows, 118);
  levels.forEach((row, i) => {
    const colStep = Math.min(width / row.length, 192);
    row.forEach((id, j) => {
      spots[id] = { x: w / 2 + (j - (row.length - 1) / 2) * colStep, y: 34 + height / 2 + (i - (rows - 1) / 2) * rowStep };
    });
  });
  return {
    spots, order, style: 'levels', width: Math.min(138, width / widest * .85), height: Math.min(38, rowStep * .63),
  };
}
