import type { Definition, FigureSpec, Frame, Scene } from '../contract.ts';
import { trace } from '../machine.ts';
import { drawGuide, GuideMotion } from './guide.ts';
import { connections, layout, skipAxis, type GraphType, type Plan } from './layout.ts';
import {
  arrow, canvasScale, clamp, clipping, disc, fill, fraction, header, label, mix, nearest, path, project, rect,
  visibleAnchor, type Hit, type Pen, type Point,
} from './paint.ts';

interface Shape extends Point {
  w: number;
  h: number;
  radius: number;
}

function shape(f: Frame, point: Point, plan: Plan, spread: number, degree: number): Shape {
  const x = mix(f.width / 2, point.x, spread), y = mix((f.height + 26) / 2, point.y, spread);
  const at = project(f, x, y);
  const scale = f.view.zoom * Math.min(spread, 1);
  const w = Math.min(216, plan.width * scale);
  const h = Math.min(62, plan.height * scale);
  const isDot = plan.style === 'network' && w > 31 && h >= 32;
  const r = isDot ? Math.min((h - 17) / 2, 9 + degree * 1.4, w / 2) : 0;
  return { x: at.x, y: at.y - (r ? 8 : 0), radius: r, w, h };
}

function tip(from: Shape, to: Shape) {
  const dx = to.x - from.x, dy = to.y - from.y;
  const length = Math.max(.1, Math.hypot(dx, dy));
  const delta = from.radius ? from.radius / length :
    Math.min(dx ? .5 * from.w / Math.abs(dx) : 1, dy ? .5 * from.h / Math.abs(dy) : 1);
  const offset = clamp(delta + 2 / length, 0, .48);
  return { x: from.x + dx * offset, y: from.y + dy * offset };
}

function drawConnection(
  c: Pen, f: Frame, a: Shape, b: Shape, directed: boolean, curved: boolean, emphasis: number,
  progress: number, reversed: boolean, cross: ReturnType<typeof skipAxis>,
) {
  const tone = emphasis===3 ? f.palette.warm : emphasis===2 ? f.palette.secondary :
    emphasis > 0 || emphasis===-2 ? f.palette.accent : f.palette.muted;
  const alpha = emphasis===2 ? .62 : emphasis > 0 ? .93 : emphasis === 0 ? .46 : emphasis===-2 ? .31 : .15;
  const weight = emphasis===3 || emphasis===1 ? 2.25 : emphasis===2 ? 2 : 1.4;
  let start = tip(a, b), end = tip(b, a);
  let u = start, v = end;
  if (a === b) {
    const dx = Math.max(7, a.radius || a.w / 2);
    const y = a.y - (a.radius || a.h / 2);
    start = { x: a.x - dx * .55, y };
    end = { x: a.x + dx * .55, y };
    u = { x: a.x - dx, y: y - 22 };
    v = { x: a.x + dx, y: y - 22 };
  } else if (cross) {
    const key = cross === 'vertical' ? 'x' : 'y';
    const distance = cross === 'vertical' ? a.w / 2 : a.h / 2;
    const back = a[key] - distance - (key === 'y' ? 32 : 0);
    const front = (key === 'y' ? f.height : f.width) - a[key] - distance;
    const outside = Math.min(back, front) >= 12;
    const direction = (back > front) !== outside ? -1 : 1;
    const span = Math.hypot(a.x - b.x, a.y - b.y);
    const inset = (a.radius || distance) + 1.5;
    const depth = direction * clamp((direction > 0 ? front : back) * .84, 6, Math.min(64, span * .38));
    start = { x: a.x, y: a.y, [key]: a[key] + direction * inset };
    end = { x: b.x, y: b.y, [key]: b[key] + direction * inset };
    u = { ...start, [key]: start[key] + depth };
    v = { ...end, [key]: end[key] + depth };
  } else if (curved && b.y > a.y + a.h) {
    start = { x: a.x, y: a.y + a.h / 2 };
    end = { x: b.x, y: b.y - b.h / 2 - 2 };
    const middle = mix(start.y, end.y, .5);
    u = { x: start.x, y: middle };
    v = { x: end.x, y: middle };
  } else if (reversed) {
    const angle = Math.atan2(end.y - start.y, end.x - start.x);
    const dx = Math.sin(angle) * 5, dy = -Math.cos(angle) * 5;
    u = { x: start.x + dx, y: start.y + dy };
    v = { x: end.x + dx, y: end.y + dy };
  }
  c.beginPath();
  c.moveTo(start.x, start.y);
  c.bezierCurveTo(u.x, u.y, v.x, v.y, end.x, end.y);
  if (emphasis===-2) c.setLineDash([3,4]);
  path(c, tone, weight, alpha);
  if (emphasis===-2) c.setLineDash([]);
  if (directed) {
    const target = v === end ? start : v;
    const angle = Math.atan2(end.y - target.y, end.x - target.x);
    c.globalAlpha = emphasis < 0 ? alpha : 1;
    arrow(c, end.x, end.y, angle, tone, f.width > 300 ? 5.5 : 4);
    c.globalAlpha = 1;
  }
  if (progress > 0 && progress < 1) {
    const t = progress, s = 1 - t;
    const coord = (k: 'x' | 'y') => s ** 3 * start[k] + 3 * t * s ** 2 * u[k] + 3 * t ** 2 * s * v[k] + t ** 3 * end[k];
    disc(c, coord('x'), coord('y'), 3, f.palette.secondary);
  }
}

function drawNode(c: Pen, f: Frame, s: Shape, i: number, name: string, state: number) {
  const { x, y, radius, w, h } = s, p = f.palette;
  const chosen = state === 2, tone = chosen ? p.secondary : p.accent;
  if (x + w / 2 < 0 || x - w / 2 > f.width || y + h < 32 || y - h > f.height) return;
  // 部分移出画布的节点只在其可见区域内排字，避免把截断的词误读为完整标签。
  const start = Math.max(1, x - w / 2), end = Math.min(f.width - 1, x + w / 2);
  const center = (start + end) / 2, span = end - start;
  const scale = canvasScale(c);
  if (radius) {
    if (chosen) disc(c, x, y, radius + 5, tone, .13);
    disc(c, x, y, radius, p.bg);
    fill(c, tone, chosen ? 1 : state === 1 ? .22 : .08);
    path(c, state < 0 ? p.grid : tone, chosen ? 2 : 1.5, state < 0 ? 1 : .92);
    disc(c, x, y, radius * .39, chosen ? p.bg : state < 0 ? p.muted : tone);
    const half = Math.max(8, 8*scale);
    const shift = Math.min(f.height - half, y + radius + half + 2);
    if (shift < 40 || shift < y + radius + half || span < 18 || y + radius < 31 || x + radius < 0 || x - radius > f.width) return;
    rect(c, x - w / 2, shift - half, w, 2*half, 3);
    fill(c, p.bg, .95);
    label(c, name, center, shift, chosen ? tone : state < 0 ? p.muted : p.ink, w > 72 ? 13 : 12, 'center', chosen, span - 3);
    return;
  }
  const compact = w < 40 || h < 20;
  rect(c, x - w / 2, y - h / 2, w, h, Math.min(h / 4, 9));
  fill(c, p.bg);
  fill(c, tone, chosen ? 1 : state > 0 ? .1 : .04);
  path(c, state > 0 ? tone : p.grid, state > 0 ? 1.7 : 1);
  const value = compact ? String(i + 1) : name;
  if (span > (compact ? 14 : 22) && h > 10 && y >= 40 && y <= f.height - 9) {
    const size = h > 38 && w > 105 ? 15 : h > 28 ? 13 : 12;
    const ink = chosen ? p.bg : state < 0 ? p.muted : p.ink;
    const available = span - (compact ? 1 : 8);
    const half = Math.max(15, 12*scale+3);
    const wrap = !compact && h >= 2*half+1 && y >= 31+half && y <= f.height-half ? 'graph' : undefined;
    label(c, value, center, y, ink, Math.min(size,h/scale), 'center', chosen, available, wrap);
  }
}

function describe(ids: number[], nodes: string[]) {
  return ids.length ? ids.slice(0, 3).map(i => nodes[i]).join('、') + (ids.length > 3 ? ' 等 ' + ids.length + ' 项' : '') : '无';
}

export function graphScene(c: Pen, spec: FigureSpec, def: Definition): Scene {
  const { nodes, edges } = spec;
  if (!nodes || !edges || nodes.length < 1 || nodes.length > 32 || edges.length > 64 ||
      edges.some(e => e.length !== 2 || e.some(i => !Number.isInteger(i) || i < 0 || i >= nodes.length))) {
    throw new Error('缺少节点或连线端点无效');
  }
  const kind = spec.kind as GraphType, directed = kind !== 'network';
  const related = nodes.map((_, id) => connections(kind, edges, id));
  const leaves = related.filter(link => link.outgoing.length === 0).length;
  const roots = related.filter(link => link.incoming.length === 0).length;
  const hub = related.reduce((best, link, i) => link.outgoing.length > related[best].outgoing.length ? i : best, 0);
  const hits: Hit[] = [];
  const motion = new GuideMotion();
  let anchor: Point | undefined;
  let cache: { w: number; h: number; plan: Plan } | undefined;
  return {
    caseChanged: () => motion.clear(),
    pick: (x, y) => nearest(hits, x, y),
    zoomAnchor: () => anchor,
    draw(f) {
      hits.length = 0;
      const { width: w, height: h, palette: p, view, step } = f;
      const d = f.direction;
      const fixed = (f.reuse||!!spec.logic) && d?.tour.mode==='guide' && !!d.chapter.decision;
      if (d?.tour.mode === 'guide' && !fixed) {
        anchor = drawGuide(c,f,d,nodes,directed,hits,motion);
        return { text:d.chapter.title, detail:d.chapter.text };
      }
      motion.clear();
      if (!cache || w !== cache.w || h !== cache.h) cache = { w, h, plan: layout(kind, nodes.length, edges, w, h) };
      const plan = cache.plan;
      const selected = view.selected >= 0 && view.selected < nodes.length ? view.selected : -1;
      const exploring = !!d?.chapter.decision && selected>=0;
      const mapped=(chapter?:{id:number;focus:number[]})=>spec.logic?chapter?.focus[0]:chapter?.id;
      const chosen = exploring ? selected : mapped(d?.chapter) ?? (selected >= 0 ? selected : step > 0 && step <= nodes.length ? step-1 : -1);
      const current = related[chosen], adjacent = new Set(current ? [...current.outgoing, ...current.incoming] : []);
      // 将滑块最大值对应到完整布局，用户只改间距时每个节点仍可触及。
      const delta = spec.logic?0:(directed ? f.params.spacing : f.params.distance) - 1;
      const spread = .92 + delta * (delta < 0 ? .64 : directed ? .2 : .16);
      const spots = plan.spots.map((pt, i) => shape(f, pt, plan, spread, related[i].outgoing.length));
      const active = d?.fraction ?? fraction(f, def.rate);
      const compare = fixed && d && d.tour.compare!==undefined ? d.chapter.decision?.reject[d.tour.compare]?.to : undefined;
      const next = exploring ? undefined : compare ?? mapped(d?.next);
      const covered = fixed && d ? d.tour.path.slice(0,d.tour.index+1) : [];
      if(spec.logic&&d){
        const visited=trace(spec.logic,f.params);
        covered.forEach((id,i)=>{covered[i]=spec.logic!.rules.find(r=>r.id===visited[id].id)!.node!;});
      }
      const trail = fixed ? f.previousRoute : undefined;
      const follows = (route: number[]|undefined,a:number,b:number) => {
        if (!route) return false;
        if(spec.logic)return route.some((id,i)=>id===a&&route[i+1]===b);
        const index = route.indexOf(a);
        return index>=0 && (route[index+1]===b || (!directed && route[index-1]===b));
      };
      const prior = exploring ? undefined : mapped(d?.previous);
      const compact = current && !spots[chosen].radius && (spots[chosen].w < 40 || spots[chosen].h < 20);
      clipping(c, 0, 31, w, h - 31);
      const drawEdge = ([a, b]: number[], focus: boolean) => {
        if ((a === chosen || b === chosen) !== focus) return;
        const forward = a === chosen && b === next;
        const reverse = !directed && b === chosen && a === next;
        const progress = !f.playing ? 0 : forward ? active : reverse ? 1 - active : 0;
        const onPath = forward || reverse || (a === prior && b === chosen) || (!directed && b === prior && a === chosen);
        drawConnection(c, f, spots[a], spots[b], directed, plan.style === 'levels',
          chosen<0 ? 0 : compare!==undefined && (forward||reverse) ? 3 : onPath ? 1 :
            follows(covered,a,b) ? 2 : follows(trail,a,b) ? -2 : focus ? 0 : -1,
          progress, directed && related[b].outgoing.includes(a),
          skipAxis(plan.spots, a, b));
      };
      for (const e of edges) drawEdge(e, false);
      if (chosen >= 0) for (const e of edges) drawEdge(e, true);
      spots.forEach((s, i) => {
        const { x, y, radius, w, h } = s;
        hits.push({ i, x, y: y + (radius ? 8 : 0), rx: Math.max(w / 2, 21), ry: Math.max(h / 2, 21) });
        const state = chosen<0 ? 0 : i === (compare ?? chosen) ? 2 :
          (fixed ? i===next || covered.includes(i) : adjacent.has(i)) ? 1 : -1;
        drawNode(c, f, s, i, nodes[i], state);
      });
      c.restore();
      anchor = visibleAnchor(f, hits[chosen]);
      if (d && !exploring) {
        const caption = fixed ? compare!==undefined ? '对照分支' : '第 '+(d.tour.index+1)+' / '+d.tour.path.length+' 步' : nodes.length + ' 个节点';
        header(c,f,nodes[compare ?? chosen],caption,p.secondary);
        return {text:nodes[chosen],detail:d.chapter.text};
      }
      if (current) {
        const count = directed ? '入 ' + current.incoming.length + ' · 出 ' + current.outgoing.length : '直接相连 ' + adjacent.size + ' 项';
        const prefix = compact && !nodes[chosen].startsWith(chosen + 1 + ' ') ? chosen + 1 + ' · ' : '';
        header(c, f, prefix + nodes[chosen], count, p.secondary);
        return {
          text: nodes[chosen] + '　·　' + count,
          detail: directed ? '上游 ' + describe(current.incoming, nodes) + '　·　下游 ' + describe(current.outgoing, nodes)
            : '相邻节点　' + describe(current.outgoing, nodes),
        };
      }
      header(c, f, nodes.length + ' 个节点', edges.length + ' 条连线');
      return {
        text: directed ? '起点 ' + roots + ' 个　·　终点 ' + leaves + ' 个'
          : nodes[hub] + ' 直接连接 ' + related[hub].outgoing.length + ' 个概念',
        detail: spots.some(s => !s.radius && (s.w < 40 || s.h < 20)) ? '编号对应原始节点顺序。' : undefined,
      };
    },
    dispose() { cache = undefined; hits.length = 0; },
  };
}
