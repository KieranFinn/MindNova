import type { Chapter, Definition, Direction, Tour, View } from './contract.ts';
import type { Lesson } from './lesson.ts';
import { clamp } from './scalar.ts';

const integer = (v: number, n: number) => Number.isSafeInteger(v) && v >= 0 && v < n;
const stepAt = (plan: Lesson, t: Tour) => plan.chapters[t.path[t.index]];

/** 仅延伸已经确定的部分。没有示例依据的分叉留给用户，环不会自动反复播放。 */
function extend(plan: Lesson, prefix: number[]) {
  const route = [...prefix];
  const seen = new Set(route);
  while (route.length < plan.chapters.length) {
    const current = plan.chapters[route[route.length-1]];
    const onward = current.choices.filter(c=>!seen.has(c.to));
    const next = current.next !== undefined ? current.next
      : onward.length === 1 && (!plan.directed || current.choices.length === 1) ? onward[0].to : undefined;
    if (next === undefined || seen.has(next)) break;
    seen.add(next);
    route.push(next);
  }
  return route;
}

/** 从真实入口寻找连续路线。没有入口的闭环或独立分量，显式从所点对象开始。 */
function pathTo(plan: Lesson, target: number): number[] {
  const queue = plan.roots.map(i=>[i]);
  const seen = new Set(plan.roots);
  for (let i=0; i<queue.length; i++) {
    const path = queue[i], id = path[path.length-1];
    if (id === target) return path;
    for (const {to} of plan.chapters[id].choices) {
      if (!seen.has(to)) { seen.add(to); queue.push([...path,to]); }
    }
  }
  return [target];
}
export function visit(plan: Lesson, tour: Tour, target: number): Tour {
  if (!integer(target,plan.chapters.length)) return tour;
  const existing = tour.path.indexOf(target);
  if (plan.route) return existing < 0 ? tour : { ...tour,index:existing,elapsed:0,compare:undefined };
  const current = stepAt(plan,tour);
  if (existing >= 0 && (existing <= tour.index || !current.choices.some(c=>c.to === target))) {
    return { ...tour, index: existing, elapsed: 0 };
  }
  const path = current.choices.some(c=>c.to === target)
    ? [...tour.path.slice(0,tour.index+1),target] : pathTo(plan,target);
  return { ...tour, path: extend(plan,path), index: path.length-1, elapsed: 0 };
}

function atTime(plan: Lesson, t: Tour, seconds: number): Tour {
  let index = 0;
  for (let j=1;j<t.path.length && plan.chapters[t.path[j]].at <= seconds;j++) index = j;
  const step = plan.chapters[t.path[index]];
  return { ...t, index, compare:undefined, elapsed: clamp(seconds - step.at,0,step.seconds) };
}
export function beginTour(plan: Lesson, saved: Tour | undefined, view: View, time: number, previous?: number): Tour {
  const size = plan.chapters.length;
  if (saved && Array.isArray(saved.path) && (!plan.route || (saved.path.length===plan.route.length &&
    saved.path.every((id,i)=>id===plan.route![i]))) && saved.path.length <= size && integer(saved.index,saved.path.length)
    && Number.isFinite(saved.elapsed) && new Set(saved.path).size === saved.path.length
    && saved.path.every((id,i,path)=>integer(id,size) &&
      (!i || plan.chapters[path[i-1]].choices.some(c=>c.to === id)))) {
    const path = plan.route ?? extend(plan,saved.path);
    return {
      mode: saved.mode === 'all' ? 'all' : 'guide', path, index: saved.index,
      elapsed: clamp(saved.elapsed,0,plan.chapters[path[saved.index]].seconds),
      compare: saved.mode==='guide' && saved.compare!==undefined &&
        integer(saved.compare,plan.chapters[path[saved.index]].decision?.reject.length ?? 0) ? saved.compare : undefined,
      scripted:plan.scripted, manual: !!saved.manual, ...(saved.other ? {other:saved.other} : {}),
    };
  }
  const manual = !!(view.x || view.y || view.yaw || view.pitch || view.zoom !== 1 || (plan.scene && view.selected >= 0));
  let t: Tour = { mode: manual ? 'all' : 'guide', path: plan.route ?? extend(plan,[plan.primary]), index: 0, elapsed: 0, manual:false, scripted:plan.scripted };
  if (plan.scene) return atTime(plan,t,time);
  if (plan.route) return t;
  const selected = view.selected >= 0 ? view.selected : previous;
  if (selected !== undefined) {
    const target = plan.graph ? selected : plan.chapters.find(c=>c.focus.includes(selected))?.id;
    if (target !== undefined && integer(target,size)) {
      const route = pathTo(plan,target);
      t = {...t, path:extend(plan,route), index:route.length-1};
    }
  }
  return t;
}

export function direction(plan: Lesson, tour: Tour): Direction {
  const {path,index,elapsed,mode} = tour;
  const chapter = stepAt(plan,tour);
  const previous = plan.chapters[path[index-1]], next = plan.chapters[path[index+1]];
  const options = !plan.directed && previous ? chapter.choices.filter(o=>o.to !== previous.id) : chapter.choices;
  const waiting = !plan.route && !next && options.some(o=>!path.includes(o.to));
  return { tour,chapter,previous,next,options,waiting,
    ended: !next && !waiting && elapsed >= chapter.seconds,
    raw: plan.scene && mode === 'all' && !plan.branches,
    fraction: clamp(elapsed/chapter.seconds,0,1),
  };
}

/** 物理场景按原时间演进，二维按讲解阅读时长计时。岔路和终点精确停在本幕末尾。 */
export function advanceTour(plan: Lesson, tour: Tour, seconds: number) {
  let index = tour.index, elapsed = tour.elapsed;
  let step = stepAt(plan,tour);
  // 按讲解可读时长消耗真实帧间隔，存储的 elapsed 始终为对应的模拟秒数。
  while (seconds > 0) {
    const speed = tour.mode==='guide' && step.reading ? step.seconds/step.reading : 1;
    const remaining = (step.seconds-elapsed)/speed;
    if (seconds < remaining) { elapsed += seconds*speed; break; }
    if (index+1 >= tour.path.length) { elapsed=step.seconds; break; }
    seconds -= remaining;
    elapsed=0;
    step=plan.chapters[tour.path[++index]];
  }
  return { ...tour,index,compare:undefined,elapsed:Math.min(step.seconds,elapsed) };
}

export function seekTour(plan: Lesson, tour: Tour, position: number): Tour {
  const index = clamp(Math.floor(position),0,tour.path.length-1);
  const beat = plan.chapters[tour.path[index]];
  return { ...tour,index,compare:undefined,elapsed:beat.seconds * clamp(position-index,0,1) };
}

type Clock = { tour: Tour; step: number; time: number };
export function clockFor(plan: Lesson, tour: Tour, rate: number, maxStep: number): Clock {
  if (plan.scene) {
    const active = stepAt(plan,tour);
    // 分支未确定时停留在本段最后一个瞬间，不提前进入相邻但未选择的物理阶段。
    const beforeFork = tour.index===tour.path.length-1 && active.choices.length>0;
    const time = active.at + (beforeFork ? Math.min(tour.elapsed,active.seconds*(1-1e-8)) : tour.elapsed);
    return { tour,time,step:Math.min(maxStep, Math.floor(time * rate + 1e-8)) };
  }
  let time = tour.elapsed;
  for (let i=0; i<tour.index; i++) time += plan.chapters[tour.path[i]].seconds;
  return { tour,time,step:tour.index+1 };
}

const ticks = 1000;
const cursor = (d: Direction, frame: number) => d.raw ? frame : (d.tour.index + d.fraction) * ticks;
export const progress = (d: Direction, step: number) => Math.round(cursor(d,step));
export const maxProgress = (d: Direction, def: Definition) => d.raw ? def.maxStep : d.tour.path.length * ticks;
export const awaitingChoice = (d: Direction) => d.waiting && d.fraction>=1;

/** 点图看对象和从讲解跳转含义不同。图里的旁支可以对照，但不改变已核对的案例路线。 */
export function pickChapter(plan:Lesson, d:Direction, id:number, playing:boolean) {
  if (!integer(id,plan.chapters.length)) return;
  if (plan.route && plan.graph) {
    const reject=d.chapter.decision?.reject.findIndex(a=>a.to===id) ?? -1;
    if (d.tour.mode==='guide' && reject>=0) return {kind:'compare' as const,reject};
    if (d.tour.mode==='all' && !plan.route.includes(id)) return {kind:'highlight' as const};
  }
  const tour=visit(plan,d.tour,id);
  if (tour===d.tour) return;
  const onward=tour.index>d.tour.index && d.options.some(o=>o.to===id);
  return {kind:'visit' as const,tour,play:onward && (playing || awaitingChoice(d))};
}

export function pickValue(plan:Lesson, tour:Tour, id:number) {
  const target=plan.chapters.find(c=>c.focus[0]===id) ?? plan.chapters.find(c=>c.focus.includes(id));
  return target ? visit(plan,tour,target.id) : tour;
}

/** 拖动、逐帧和快进共用滑块刻度。快进从真实进度起算，保留不足一帧的部分。 */
export function seekProgress(plan: Lesson, state: Clock, def: Definition, target?: number) {
  const d = direction(plan,state.tour), end = maxProgress(d,def);
  const exact = target ?? cursor(d,state.time * def.rate) + end/10;
  // 只消除整数刻度处的浮点误差。最后一格直接落在当前路径末尾，不越过待选分叉。
  const tick = Math.round(exact), value = Math.abs(exact - tick)<1e-8 ? tick : exact;
  if (value >= end) return seekTour(plan,state.tour,state.tour.path.length);
  return d.raw ? atTime(plan,state.tour,Math.max(0,value)/def.rate) : seekTour(plan,state.tour,value/ticks);
}

/** 讲解目录、上一步/下一步和全文共用。一个连续动作只有一个可读阶段。 */
export function stageStart(chapters:Chapter[], tour:Tour, i=tour.index) {
  return chapters[tour.path[i]].decision?.group ?? i;
}
export function stageStarts(chapters:Chapter[], tour:Tour) {
  return tour.path.map((_,i)=>i).filter(i=>stageStart(chapters,tour,i)===i);
}
export function offsetStage(chapters:Chapter[], tour:Tour, offset:number) {
  const starts=stageStarts(chapters,tour);
  return starts[starts.indexOf(stageStart(chapters,tour))+offset] ?? -1;
}

/** 目录存的是实际章节 id。已经选过的分支保留原路径，其余章节沿实际连线定位。 */
export function readStage(plan:Lesson, tour:Tour, id:number, view:View) {
  if (!integer(id,plan.chapters.length)) return;
  const index=tour.path.indexOf(id);
  if (index<0 && plan.route) return;
  const next=index<0 ? visit(plan,tour,id) : seekTour(plan,tour,stageStart(plan.chapters,tour,index));
  return {...next,mode:'guide' as const,manual:false,compare:undefined,other:tour.mode==='all'?view:tour.other};
}

export function positionLabel(d: Direction, chapters: Chapter[]) {
  const {path,index} = d.tour;
  if(chapters.some(c=>c.decision?.group!==undefined)){
    const starts=stageStarts(chapters,d.tour);
    return starts.filter(i=>i<=index).length+' / '+starts.length;
  }
  const tail = chapters[path[path.length-1]];
  const more = !tail.decision && tail.choices.some(c=>!path.includes(c.to));
  if (awaitingChoice(d)) return '第 ' + (index+1) + ' 步 · 待选择';
  return more ? '第 ' + (index+1) + ' 步' : (index+1) + ' / ' + path.length;
}
export function lastFork(plan: Lesson, t: Tour) {
  for (let i=t.index-1; i>=0; i--) {
    const choices = plan.chapters[t.path[i]].choices;
    if (choices.filter(c=>plan.directed || c.to !== t.path[i-1]).length > 1) return i;
  }
  return -1;
}
