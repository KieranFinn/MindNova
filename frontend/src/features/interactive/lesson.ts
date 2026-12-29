import { applyWalk, branches, caseBeats, validWalk } from './caseWalk.ts';
import type { Chapter, FigureSpec, LessonBeat, Model, Plot } from './contract.ts';

export interface Lesson {
  chapters: Chapter[];
  roots: number[];
  graph: boolean;
  scene: boolean;
  branches: boolean;
  directed: boolean;
  primary: number;
  scripted: boolean;
  route?: number[];
}

const cache = new WeakMap<FigureSpec, Lesson>();
const within = (n: unknown, min: number, max: number): n is number =>
  typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max;
const label = (t: unknown, size: number) => typeof t === 'string' && t.trim() && t.length <= size * 2
  && !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(t);
const index = (i: unknown, n: number): i is number => within(i,0,n-1) && Number.isSafeInteger(i);
/** 独立文件也适用。图节点下标与三维部件 id 不能混用，跳转必须指向真实出边或后续章节。 */
export function validLesson(spec: FigureSpec): boolean {
  if (spec.walk !== undefined) return validWalk(spec);
  const list = spec.lesson;
  if (list === undefined) return true;
  if (!Array.isArray(list) || !list.length || list.length > 32) return false;
  const used = new Set<number>();
  const common = ['title','text','example','choices','next','focus'];
  const allowed = new Set([...common, ...(spec.kind === 'scene' ? ['camera','zoom','at'] : ['seconds'])]);
  let at = -1;
  return list.every((step,i) => {
    if (!step || typeof step !== 'object' || Object.keys(step).some(k => !allowed.has(k))
      || !label(step.text,220) || (step.title !== undefined && !label(step.title,56))) return false;
    if (step.example !== undefined && (!Array.isArray(step.example) || step.example.length !== 2
      || !step.example.every(s=>label(s,96)))) return false;
    const focus = step.focus;
    if (!Array.isArray(focus) || focus.length > 5 || new Set(focus).size !== focus.length) return false;
    if (spec.kind === 'scene') {
      if (!focus.every(id => spec.objects.some(o=>o.id === id))
        || !within(step.at,0,spec.duration) || step.at >= spec.duration || step.at <= at || (!i && step.at !== 0)
        || (step.camera !== undefined && (!Array.isArray(step.camera) || step.camera.length !== 2
          || !within(step.camera[0],-360,360) || !within(step.camera[1],-89,89)))
        || (step.zoom !== undefined && !within(step.zoom,.65,3.5))) return false;
      at = step.at;
    } else {
      const size = spec.nodes?.length ?? spec.values?.length ?? 0;
      if (!focus.length || !focus.every(n=>index(n,size))
        || (step.seconds !== undefined && !within(step.seconds,1,30))) return false;
      if (spec.nodes) {
        const node = Number(focus[0]);
        if (focus.length !== 1 || used.has(node)) return false;
        used.add(node);
      }
    }
    const seen = new Set<number>();
    if (step.choices !== undefined) {
      if (!Array.isArray(step.choices) || step.choices.length > 32) return false;
      const neighbors = spec.nodes && branches(spec,Number(focus[0]));
      for (const row of step.choices) {
        if (!row || !label(row.label,60) || seen.has(row.to)
          || (neighbors ? !neighbors.includes(row.to) : !index(row.to,list.length) || row.to <= i)) return false;
        seen.add(row.to);
      }
    }
    return step.next === undefined || seen.has(step.next);
  });
}

const dwell = (text: string) => Math.max(2.8, Math.min(11, 1.2 + Array.from(text).length / 7.5));
function base(id: number, title: string, text: string, focus: number[], beat?: LessonBeat): Chapter {
  return {
    id, title: beat?.title || title, text: beat?.text || text, focus, at: beat?.at ?? 0,
    seconds: beat?.seconds ?? dwell((beat?.text || text) + (beat?.example?.join('') || '')),
    example: beat?.example, choices: beat?.choices ?? [], next: beat?.next,
    camera: beat?.camera, zoom: beat?.zoom, scripted: !!beat,
  };
}

function graphChapters(spec: Plot) {
  const nodes = spec.nodes!;
  const byId = new Map((spec.lesson ?? []).map(row => [Number(row.focus[0]), row]));
  return nodes.map((title,id) => {
    const beat = byId.get(id), targets = branches(spec,id);
    const text = spec.kind === 'network' ? '选择相邻概念，查看它们之间的联系。'
      : targets.length > 1 ? (spec.kind === 'tree' ? '选择一个下级分支继续查看。' : '从这里有多条路径，选择与当前情况相符的一条。')
      : targets.length === 1 ? '下一步是「' + nodes[targets[0]] + '」。这一步还没有案例讲解。' : '这一条路径到这里结束。';
    const chapter = base(id,title,text,[id],beat);
    chapter.choices = targets.map(to => beat?.choices?.find(c=>c.to === to) ?? { to, label: nodes[to] });
    return chapter;
  });
}

function chartChapters(spec: Plot) {
  const values = spec.values!, names = spec.labels;
  const name = (id: number) => names?.[id] || '第 ' + (id+1) + ' 项';
  if (spec.lesson?.length) return spec.lesson.map((b,i) =>
    base(i, b.focus.map(v=>name(Number(v))).join('、'), b.text, b.focus.map(Number), b));
  return values.map((val,i) => {
    const diff = Number((val - values[Math.max(0,i-1)]).toPrecision(6));
    const text = !i ? name(i) + ' 的值为 ' + val + '。'
      : !diff ? '和「' + name(i-1) + '」的数值相同。'
      : '比「' + name(i-1) + '」' + (diff > 0 ? '多 ' : '少 ') + Math.abs(diff) + '。';
    return base(i,name(i),text,i ? [i,i-1] : [i]);
  });
}

function sceneChapters(spec: Model) {
  const objects = spec.objects;
  const named = objects.map((obj,i)=>({ obj, i })).filter(({obj})=>obj.name);
  const rows = spec.lesson;
  let chapters: Chapter[];
  if (rows?.length) {
    chapters = rows.map((b,i)=>{
      const ids = b.focus.map(id=>objects.findIndex(obj=>obj.id === id));
      const name = ids.map(j=>objects[j]?.name).filter(Boolean).join('、');
      return base(i,name || spec.title,b.text,ids,b);
    });
  } else {
    // 旧模型优先保留自身时点和解说。仅按原始标注定位，不从主题猜测部件或因果。
    const cues = new Map<number,string>();
    for (const cue of spec.cues) if (cue.at < spec.duration) cues.set(cue.at, cue.text);
    if (cues.size) {
      if (!cues.has(0)) cues.set(0,spec.goal);
      chapters = [...cues.entries()].sort(([a],[b])=>a-b).map(([at,text],i)=>{
        const ids = named.filter(({obj})=>text.includes(obj.name!)).slice(0,3).map(o=>o.i);
        return { ...base(i,ids.map(id=>objects[id].name).join('、') || spec.title,text,ids), at };
      });
    } else {
      const key = named.slice(0, Math.min(5, Math.max(1, Math.floor(spec.duration/2)-1)));
      chapters = [base(0, spec.title, spec.goal, [])];
      for (const {obj,i} of key) {
        chapters.push(base(chapters.length,obj.name!,obj.info || '观察「' + obj.name + '」和周围部件的相对位置。',[i]));
      }
      if (key.length) chapters.push(base(chapters.length,'回到整体',spec.guide,[]));
      chapters.forEach((step,i)=>{ step.at = spec.duration * i / chapters.length; });
    }
  }
  chapters.forEach((step,i)=>{ step.seconds = (chapters[i+1]?.at ?? spec.duration) - step.at; });
  return chapters;
}

/** 计划与画布大小无关。全屏、侧栏和重新排版不会改变路径。 */
export function lessonFor(spec: FigureSpec): Lesson {
  const known = cache.get(spec);
  if (known) return known;
  const graph = !import.meta.mindnovaSceneOnly && !!spec.nodes && !spec.logic;
  const source = spec.walk ? { ...spec,lesson:caseBeats(spec) } : spec;
  const chapters = source.kind === 'scene' ? sceneChapters(source)
    : import.meta.mindnovaSceneOnly ? []
    : source.kind==='flow' && source.logic ? source.lesson!.map((beat,i)=>base(i,beat.title!,beat.text,beat.focus.map(Number),beat))
    : source.kind === 'chart' ? chartChapters(source) : graphChapters(source);
  const route = applyWalk(spec,chapters);
  const roots: number[] = [];
  if (graph) {
    if (spec.kind !== 'network') {
      const destinations = new Set(spec.edges!.map(([,b])=>b));
      chapters.forEach(({id})=>{ if (!destinations.has(id)) roots.push(id); });
    }
    if (!roots.length) {
      const main = spec.lesson?.[0]?.focus[0];
      const most = chapters.reduce((a,b)=>a.choices.length < b.choices.length ? b : a);
      roots.push(typeof main === 'number' ? main : spec.kind === 'network' ? most.id : 0);
    }
  } else {
    roots.push(0);
    chapters.forEach((chapter,i)=>{
      if (!chapter.choices.length && chapters[i+1]) {
        chapter.choices = [{to:i+1,label:chapters[i+1].title}];
      }
    });
  }
  const plan: Lesson = {
    chapters, roots, graph, scene: spec.kind === 'scene', directed: spec.kind !== 'network',
    route, primary: route?.[0] ?? roots[0], scripted:!!route || !!spec.lesson?.length, branches: chapters.some(c=>c.choices.length > 1
      || (!graph && c.choices.length === 1 && c.choices[0].to !== c.id+1)),
  };
  cache.set(spec, plan);
  return plan;
}
