import type { Direction, Frame } from '../contract.ts';
import {
  arrow, clamp, disc, fill, fit, font, label, mix, path, project, rect, visibleAnchor,
  type Hit, type Pen, type Point,
} from './paint.ts';

type Box = Point & { id: number; w: number; h: number; role: 'past' | 'now' | 'next'; name: string; condition?: string; active: boolean };

function lineBreak(c: Pen, value: string, max: number): string[] {
  if (c.measureText(value).width <= max) return [value];
  const chars = Array.from(value);
  const room = Math.max(1,Array.from(fit(c,value,max)).length-1);
  let n = Math.min(Math.ceil(chars.length/2),room);
  const space = chars.slice(0,room+1).lastIndexOf(' ');
  if (space > 0 && space >= n - 5) n = space;
  return [chars.slice(0,n).join('').trim(),chars.slice(n).join('').trim()];
}

type Pose = { id:number; main:Box; choices:Box[]; width:number; height:number; zoom:number; x:number; y:number };
export class GuideMotion {
  private last?: Pose;
  private source?: Pose;
  private reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  place(f:Frame,d:Direction,main:Box,past:Box|undefined,choices:Box[]) {
    const {x,y,zoom} = f.view;
    const prior = this.last;
    if (!prior || this.reduced || prior.width!==f.width || prior.height!==f.height
      || prior.zoom!==zoom || prior.x!==x || prior.y!==y || !past) this.source=undefined;
    else if (prior.id!==main.id) {
      this.source = f.playing && prior.id===past.id ? prior : undefined;
    }
    this.last = { id:main.id, main:{...main}, choices, width:f.width,height:f.height,zoom,x,y };
    if (!this.source || !past) return 1;
    const t=clamp(d.tour.elapsed/Math.min(.46,d.chapter.seconds*.32),0,1);
    if (t===1) { this.source=undefined; return 1; }
    const toMain = this.source.choices.find(item=>item.id===main.id);
    if (!toMain) { this.source=undefined; return 1; }
    const smooth=t*t*(3-2*t);
    for (const [from,to] of [[this.source.main,past],[toMain,main]]) {
      for (const k of ['x','y','w','h'] as const) to[k]=mix(from[k],to[k],smooth);
    }
    return clamp((smooth-.55)/.45,0,1);
  }

  clear() { this.last=undefined; this.source=undefined; }
}

function node(c: Pen, f: Frame, b: Box, hits: Hit[]) {
  const {x,y,w,h,id,name,role,active} = b;
  if (x+w/2 < 0 || y+h/2 < 0 || x-w/2 > f.width || y-h/2 > f.height) return;
  const p = f.palette;
  const primary = role === 'now', past = role === 'past';
  const tone = primary ? p.secondary : active ? p.accent : p.grid;
  const left = x - w/2, top = y - h/2;
  const size = clamp(Math.min((primary ? 18 : 14)*Math.sqrt(f.view.zoom),h*.35),11,22);
  if (primary) {
    rect(c,left-4,top-4,w+8,h+8,16);
    fill(c,tone,.1);
  }
  rect(c,left,top,w,h,primary ? 12 : 9);
  fill(c,p.bg);
  fill(c,tone,primary ? .13 : active ? .08 : .035);
  path(c,tone,primary ? 1.8 : 1.2,primary || active ? .98 : .95);
  const span = w - 15;
  if (span > 12 && h > 13) {
    const sub = b.condition && b.condition !== name && h >= 42 ? b.condition : undefined;
    const baseline = y + (sub ? 9 : 0);
    if (sub) label(c,sub,x,y-11,active?p.accent:p.muted,11,'center',true,span);
    font(c,size,primary);
    const lines = !sub && h > size * 2.4 ? lineBreak(c,name,span) : [name];
    const leading = size+3;
    lines.forEach((s,i)=>label(c,s,x,baseline+leading*(i-(lines.length-1)/2),
      primary?p.secondary:past?p.muted:p.ink,size,'center',primary,span));
  }
  hits.push({i:id,x,y,rx:w/2,ry:Math.max(h/2,18)});
}

function link(c: Pen, f: Frame, a: Box, b: Box, direct: boolean, lit: boolean, phase: number) {
  const p = f.palette;
  const y0 = a.y+a.h/2+4, y1 = b.y-b.h/2-5;
  if (y1-y0 < 3) return;
  const mid = (y0+y1)/2;
  const color = lit ? p.accent : p.muted;
  c.beginPath();
  c.moveTo(a.x,y0);
  c.bezierCurveTo(a.x,mid,b.x,mid,b.x,y1);
  path(c,color,lit?2:1.35,lit?.85:.48);
  if (direct) arrow(c,b.x,y1,Math.PI/2,color,clamp((y1-y0)*.22,3,5.5));
  // 只有走向确定的连线才显示移动标记。
  if (lit && phase > 0 && phase < 1) {
    const t=phase, s=1-t;
    const x=mix(a.x,b.x,t*t*(3-2*t)), y=y0*s*s*s + 3*t*s*mid + y1*t*t*t;
    disc(c,x,y,6,p.accent,.16);
    disc(c,x,y,3.1,p.accent);
  }
}

/** 把当前路径的一小段放进画面。连线从上到下，不把两个并列选项连成先后关系。 */
export function drawGuide(c: Pen, f: Frame, d: Direction, names: string[], directed: boolean, hits: Hit[], motion:GuideMotion) {
  const {width:w,height:h,view,palette:p} = f;
  const {chapter,previous,next,options,tour} = d;
  const slots = Math.max(1,Math.min(3,Math.floor((w-10)/114)));
  const list = options.slice(0,slots);
  if (next && !list.some(o=>o.to===next.id)) {
    const selected = options.find(o=>o.to===next.id);
    if (selected) list[list.length-1] = selected;
  }
  const alternative = tour.compare===undefined ? undefined : chapter.decision?.reject[tour.compare]?.to;
  if (alternative!==undefined && !list.some(o=>o.to===alternative)) {
    const option = options.find(o=>o.to===alternative);
    const replace = list.findIndex(o=>o.to!==next?.id);
    if (option) list[Math.max(0,replace)] = option;
  }
  const spacing = f.params.spacing ?? f.params.distance ?? 1;
  const gap = Math.min(h*.334,h*(.288+.09*(spacing-1)));
  const pitch = clamp((w-16)/Math.max(1,list.length), 80, 246);
  const midY = h*(previous && !list.length ? .62 : !previous && list.length ? .37 : .482);
  const scale = view.zoom;
  const box = (id: number, role: Box['role'], x: number, y: number, width: number, height: number,
               active=false, condition?: string): Box => ({
    id,role,active,condition,name:names[id],...project(f,x,y),w:width*scale,h:height*scale,
  });
  const main = box(chapter.id,'now',w/2,midY,Math.min(w-26,clamp(w*.53,216,405)),Math.min(72,h*.217));
  const past = previous && box(previous.id,'past',w/2,midY-gap,Math.min(w-28,clamp(w*.42,175,313)),Math.min(48,h*.151));
  const below = list.map((opt,i)=>box(opt.to,'next',w/2+(i-(list.length-1)/2)*pitch,midY+gap,
    Math.min(w-28,list.length===1 ? clamp(w*.48,185,347) : pitch-10),Math.min(65,h*.195),(alternative ?? next?.id)===opt.to,
    chapter.decision ? (alternative===opt.to ? '正在对照' : next?.id===opt.to ? '本例选择' : '未选') : opt.label));
  const reveal = motion.place(f,d,main,past,below);
  const advance = tour.elapsed / Math.min(.75,chapter.seconds*.26);
  if (past) link(c,f,past,main,directed,true,advance);
  if (reveal>0) {
    c.save();
    c.globalAlpha=reveal;
    for (const opt of below) link(c,f,main,opt,directed,opt.active,(d.fraction-.68)/.32);
    for (const opt of below) node(c,f,opt,hits);
    c.restore();
  }
  if (past) node(c,f,past,hits);
  node(c,f,main,hits);
  if (scale===1 && !view.x && !view.y) {
    const extra = options.length - list.length;
    const start = !previous && !tour.index;
    const end = !list.length;
    if (start && !end && midY-main.h/2>34) {
      label(c,'起点',w/2,midY-main.h/2-24,p.muted,12,'center');
    }
    if (end) label(c,chapter.decision?'本例结论':'本路径结束',w/2,Math.min(h-16,midY+main.h/2+30),p.muted,12,'center');
    else if (extra>0 && below[0].y+below[0].h/2 < h-19) {
      label(c,chapter.decision ? '另有 ' + extra + ' 条路径，见下方对照' : '下方可选全部 ' + options.length + ' 条路径',w/2,h-11,p.muted,11,'center');
    }
  }
  return visibleAnchor(f,main,0,0,w,h);
}
