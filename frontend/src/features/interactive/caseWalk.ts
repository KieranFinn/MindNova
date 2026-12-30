import { connections } from './plots/layout.ts';
import type { Alternative, Chapter, FigureSpec, LessonBeat, WalkStep } from './contract.ts';

const text = (s: unknown, limit: number): s is string => typeof s === 'string' && !!s.trim()
  && s.length <= limit*2 && !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(s);
const index = (n: unknown, max: number): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n>=0 && n<max;
const near = (n: unknown, lo: number, hi: number): n is number => typeof n === 'number' && Number.isFinite(n) && n>=lo && n<=hi;
const compact = (v:string) => v.normalize('NFKC').toLowerCase().replace(/\s+/gu,'');

export function branches(spec:FigureSpec, id:number) {
  if (spec.kind==='scene' || spec.kind==='chart') return [];
  return connections(spec.kind,spec.edges??[],id).outgoing;
}

function validFocus(spec: FigureSpec, ids: WalkStep['focus'], wide = false) {
  return Array.isArray(ids) && (wide || ids.length>0) && ids.length<=5 && new Set(ids).size===ids.length
    && ids.every(key=>spec.kind==='scene' ? spec.objects.some(obj=>obj.id===key) : index(key,spec.values?.length ?? 0));
}

/** 导出的离线文件同样核对真实出边、引用和时间。不会把半段案例当成成功的讲解。 */
export function validWalk(spec: FigureSpec):boolean {
  const w = spec.walk;
  if (!w || spec.lesson !== undefined || !text(w.given,160) || !text(w.aim,100) || !text(w.review,240)
    || !Array.isArray(w.changes) || w.changes.length>24 || !w.changes.every(v=>text(v,100))) return false;
  const steps = w.steps, scene = spec.kind==='scene', brief = w.brief===true;
  if (w.skipped!==undefined && !index(w.skipped,97)) return false;
  if (!Array.isArray(steps) || steps.length<(brief?1:scene?3:2) || steps.length>32 || !steps.every(s=>!!s && typeof s==='object')) return false;
  if (scene && (!w.baseline || !spec.controls.every(c=>near(w.baseline?.[c.key],c.min,c.max))
      || Object.keys(w.baseline).length !== spec.controls.length || !brief && !steps.some(s=>s.focus?.length))) return false;
  if (spec.nodes) {
    const path=new Set(steps.map(s=>s.node));
    if (path.size!==steps.length) return false;
    if (spec.kind!=='network' && !brief) {
      const incoming=new Set(spec.edges!.map(([,to])=>to));
      if (incoming.size<spec.nodes.length && incoming.has(steps[0].node!)) return false;
      if (branches(spec,steps[steps.length-1].node!).some(id=>!path.has(id))) return false;
    }
  } else if (steps.some(s=>s.node!==undefined)) return false;
  const groups = w.decisions ?? [];
  if (!Array.isArray(groups) || groups.length>steps.length || (spec.nodes && groups.length)) return false;
  const covered = new Set<number>();
  const complete = steps.every((s,i)=>{
    if (!text(s.clue,160) || !text(s.why,180) || !text(s.result,160) ||
      ![w.given,steps[i-1]?.result].some(v=>v && compact(v).includes(compact(s.clue)))
      || !Array.isArray(s.reject) || brief!==!s.reject.length || s.reject.length>32) return false;
    const others = new Set<number>();
    if (spec.nodes) {
      if (!index(s.node,spec.nodes.length)) return false;
      for (const target of branches(spec,s.node)) others.add(target);
      const next = steps[i+1];
      if (next && (!index(next.node,spec.nodes.length) || !others.delete(next.node))) return false;
      if (spec.kind==='network' && i) others.delete(steps[i-1].node!);
    } else {
      if (!text(s.title,56) || !validFocus(spec,s.focus,scene)) return false;
      if (s.choice!==undefined || s.decision!==undefined) {
        if (!index(s.decision,groups.length) || covered.has(s.decision) || !text(s.choice,72)) return false;
        covered.add(s.decision);
        const group = groups[s.decision];
        if (!group || !text(group.title,80) || !Array.isArray(group.options) || group.options.length<2 || group.options.length>32) return false;
        const remaining = new Set(group.options);
        if (remaining.size!==group.options.length || !remaining.delete(s.choice) ||
            !s.reject.every(a=>!!a && a.label!==undefined && remaining.delete(a.label)) || remaining.size) return false;
        if (group.at!==undefined && (!scene || !near(group.at,s.at!,spec.duration) || group.at >= (steps[i+1]?.at ?? spec.duration))) return false;
      }
      if (scene && (!near(s.at,0,spec.duration) || s.at===spec.duration || (i?s.at<=steps[i-1].at!:s.at!==0)
        || s.zoom!==undefined && !near(s.zoom,.65,3.5)
        || s.camera!==undefined && (!Array.isArray(s.camera) || s.camera.length!==2 ||
          !near(s.camera[0],-360,360) || !near(s.camera[1],-89,89)))) return false;
    }
    if (brief) return true;
    const fork = !!others.size;
    return s.reject.every((a:Alternative)=>!!a && text(a.reason,180) && (fork
      ? typeof a.to==='number' && others.delete(a.to)
      : a.to===undefined && text(a.label,72) && (a.focus===undefined || validFocus(spec,a.focus)))) && others.size===0;
  });
  return complete && covered.size===groups.length;
}

/** 静态案例沿用上一步的文本。可执行案例由本步的运行记录生成结果。 */
export function caseBeats(spec: FigureSpec): LessonBeat[] {
  const {steps,given} = spec.walk!;
  return steps.map((s,i)=>{
    const next = steps[i+1]?.node;
    const before = i ? steps[i-1].result : given;
    return {
      title: s.title, focus: s.node===undefined ? s.focus! : [s.node],
      text: s.why, example:spec.logic?undefined:[before,s.result], camera:s.camera, zoom:s.zoom, at:s.at, next,
      choices: next!==undefined ? [{to:next,label:'本例选择'}] : undefined,
    };
  });
}

export function applyWalk(spec:FigureSpec, chapters:Chapter[]) {
  if (!spec.walk) return;
  const route = spec.walk.steps.map((s,i)=>s.node ?? i);
  const spans = new Map<number,number>();
  for(const step of spec.walk.steps)if(step.group!==undefined)spans.set(step.group,(spans.get(step.group)??0)+1);
  spec.walk.steps.forEach((s,i)=>{
    const chapter = chapters[route[i]];
    chapter.decision = s;
    chapter.comparisons = s.reject.map(r => r.to === undefined
      ? (r.focus ?? []).map(key => spec.kind==='scene' ? spec.objects.findIndex(o=>o.id===key) : Number(key))
      : [r.to]);
    const words = (spec.walk!.brief ? '' : s.clue) + s.why + s.result + s.reject.map(r=>r.reason).join('');
    const duration = Math.min(32,Math.max(5,1.3+Array.from(words).length/7.8));
    if (spec.logic) {
      if(spec.kind!=='scene')chapter.seconds=4;
      else if(s.group!==undefined && !spec.logic.probes?.some(p=>p.timed))
        chapter.reading=Math.min(chapter.seconds,1.4/spans.get(s.group)!);
      else if(route.length===1 && !Object.values(spec.programs).some(code=>code.includes('$t')||code.includes('$p')))
        chapter.reading=Math.min(chapter.seconds,.8);
      return;
    }
    if (spec.kind==='scene') chapter.reading=Math.max(duration,chapter.seconds);
    else chapter.seconds = duration;
  });
  return route;
}
