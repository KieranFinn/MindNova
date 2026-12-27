import type { Definition, Direction, FigureSpec } from './contract.ts';
import { lessonFor } from './lesson.ts';
import type { Player } from './player.ts';
import type { FigureState } from './state.ts';
import { direction, lastFork, positionLabel, progress } from './tour.ts';

export function timelineFor(spec: FigureSpec, def: Definition, state: FigureState) {
  const plan = lessonFor(spec);
  const d = direction(plan,state.tour), t = d.tour;
  const count = d.raw ? state.time.toFixed(1)+' / '+(def.maxStep/def.rate).toFixed(1)+' s' : positionLabel(d,plan.chapters);
  return {
    count, value: d.raw ? state.step : progress(d), max: d.raw ? def.maxStep : t.path.length*1000,
    spoken: count+' · '+d.chapter.title, raw:d.raw, blocked:d.waiting && d.fraction>=1,
    first: d.raw ? state.step<=0 : t.index===0,
    last: d.raw ? state.step>=def.maxStep : !d.next,
    finished: d.ended || (d.waiting && d.fraction>=1),
  };
}

function add<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, css: string, text?: string) {
  const el = document.createElement(tag);
  el.className = css;
  if (text) el.textContent = text;
  parent.appendChild(el);
  return el;
}
function button(parent: HTMLElement, label: string, fn: () => void, css='') {
  const el = add(parent,'button',css,label);
  el.type = 'button';
  el.onclick = fn;
  return el;
}

/** 只在换幕时比较有界文本，分别强调前后真正发生变化的片段。 */
function example(parent: HTMLElement, pair: [string,string]) {
  const tokenize = (text: string) => text.match(/[A-Za-z0-9_]+|\s+|./gu) ?? [];
  const a = tokenize(pair[0]), b = tokenize(pair[1]);
  const m = a.length, n = b.length;
  const lengths = Array.from({length:m+1},()=>new Uint16Array(n+1));
  for (let i=m-1;i>=0;i--) for (let j=n-1;j>=0;j--) {
    lengths[i][j] = a[i] === b[j] ? lengths[i+1][j+1]+1 : Math.max(lengths[i+1][j],lengths[i][j+1]);
  }
  const keep = [new Set<number>(),new Set<number>()];
  for (let i=0,j=0;i<m && j<n;) {
    if (a[i]===b[j]) { keep[0].add(i++); keep[1].add(j++); }
    else if (lengths[i+1][j]>=lengths[i][j+1]) i++;
    else j++;
  }
  const row = add(parent,'div','lesson-example');
  [a,b].forEach((tokens,side)=>{
    if (side) add(row,'span','lesson-yields','→').setAttribute('aria-label','变为');
    const field = add(row,'span',side?'lesson-result':'lesson-input');
    let current: HTMLElement | undefined;
    for (let i=0;i<tokens.length;i++) {
      const changed = !keep[side].has(i);
      if (!current || (current.tagName==='MARK')!==changed) current = add(field,changed?'mark':'span','');
      current.append(tokens[i]);
    }
  });
}

function pinCase(head:HTMLElement,spec:FigureSpec) {
  const walk = spec.walk!;
  const report = add(head,'details','walk-review');
  const summary = add(report,'summary','',walk.changes.length?'已修图 · 查看改动':'审图记录');
  summary.title = '查看模型核对依据和实际改动';
  const detail = add(report,'div','walk-review-text');
  add(detail,'div','',walk.review);
  if (walk.changes.length) {
    const list = add(detail,'ul','');
    for (const change of walk.changes) add(list,'li','',change);
  }
  const pin = add(head,'div','walk-pin');
  const task = add(pin,'div','walk-aim');
  add(task,'span','walk-key','目标');
  add(task,'span','',walk.aim);
  const given = add(pin,'div','walk-given');
  add(given,'span','walk-key','本例');
  add(given,'strong','',walk.given);
  return pin;
}

function explainCase(spec: FigureSpec, d: Direction, narration: HTMLElement, options: HTMLElement,
                     getPlayer: ()=>Player|undefined, disabled:boolean, drift:boolean) {
  const step = d.chapter.decision!;
  const selected = d.tour.compare;
  const cue = add(narration,'div','walk-clue');
  add(cue,'span','walk-key','依据');
  add(cue,'strong','',step.clue);
  const reason = add(narration,'div','walk-reason');
  const group = step.decision!==undefined ? spec.walk?.decisions?.[step.decision] : undefined;
  if (group) add(reason,'div','walk-question',group.title);
  const label = step.choice ? '选「'+step.choice+'」' : !d.next ? '结论' : spec.nodes ? '选「'+d.next.title+'」' : '为什么';
  add(reason,'span','walk-choice',label);
  add(reason,'span','lesson-text',step.why);
  const pair = d.chapter.example!;
  if (pair[0]!==pair[1]) example(narration,pair);
  else add(narration,'div','walk-kept',step.result);
  options.hidden=false;
  for (const [i,alt] of step.reject.entries()) {
    const name = alt.to!==undefined ? spec.nodes![alt.to] : alt.label!;
    const row = add(options,'div','walk-reject');
    row.dataset.active = String(selected===i);
    const canLocate = alt.to!==undefined || !!alt.focus?.length;
    const heading = alt.to===undefined && !step.choice?'排除「'+name+'」':'不选「'+name+'」';
    if (canLocate) {
      const choice = button(row,heading,()=>getPlayer()?.compare(i),'walk-alt');
      choice.dataset.compare=String(i);
      choice.title = selected===i?'回到当前案例':'暂停并在图中定位对照项';
      choice.setAttribute('aria-pressed',String(selected===i));
      choice.disabled=disabled;
      add(choice,'span','walk-locate',selected===i?'返回本例':'定位');
    } else add(row,'span','walk-alt',heading);
    add(row,'span','walk-detail',alt.reason);
  }
  if (drift) {
    const notice = add(options,'div','walk-drift');
    add(notice,'span','','参数已调整，讲解仍以本例的初值为准。');
    button(notice,'恢复案例参数',()=>getPlayer()?.restoreExample(),'walk-restore').disabled=disabled;
  }
}

/** React 对话和不加载任何框架的离线文件共用这组原生控件。文本始终通过 textContent 写入。 */
export function bindLesson(head: HTMLElement, notes: HTMLElement, spec: FigureSpec, getPlayer: ()=>Player | undefined) {
  const plan = lessonFor(spec);
  head.replaceChildren();
  notes.replaceChildren();
  const mode = add(head,'div','lesson-mode');
  mode.setAttribute('role','group');
  mode.setAttribute('aria-label','观看方式');
  const guided = button(mode,'讲解',()=>getPlayer()?.mode('guide'));
  const all = button(mode,'全图',()=>getPlayer()?.mode('all'));
  guided.title='按步骤理解当前路径';
  all.title='查看完整结构，保留讲解进度';
  const stages = add(head,'select','lesson-stages');
  stages.setAttribute('aria-label','跳到讲解步骤');
  stages.onpointerdown=()=>getPlayer()?.pause();
  stages.onchange=()=>getPlayer()?.chapter(Number(stages.value));
  let fork = -1;
  const back = button(head,'回到分叉',()=>getPlayer()?.chapter(fork),'lesson-link');
  const resume = button(head,'恢复跟随',()=>getPlayer()?.follow(),'lesson-link');
  const narration = add(notes,'div','lesson-explain');
  narration.setAttribute('aria-live','polite');
  narration.setAttribute('aria-atomic','true');
  const options = add(notes,'div','lesson-options');
  options.setAttribute('role','group');
  options.setAttribute('aria-label','选择接下来的路径');
  const roots = !plan.route && plan.roots.length > 1 ? add(head,'select','lesson-roots') : undefined;
  if (roots) {
    roots.setAttribute('aria-label','切换起点');
    for (const id of plan.roots) add(roots,'option','',plan.chapters[id].title).value=String(id);
    roots.onpointerdown=()=>getPlayer()?.pause();
    roots.onchange=()=>getPlayer()?.go(Number(roots.value));
  }
  const pin = spec.walk ? pinCase(head,spec) : undefined;
  let previous = '', trajectory = '';
  return (state: FigureState, disabled: boolean) => {
    const {tour} = state;
    const drift = !!spec.walk?.baseline && Object.entries(spec.walk.baseline).some(([k,v])=>v!==state.params[k]);
    const route = tour.path.join('.');
    const identity = [route,tour.index,tour.mode,tour.manual,tour.compare,drift,disabled].join('/');
    if (previous === identity) return;
    previous=identity;
    const d = direction(plan,tour), beat=d.chapter, guide=tour.mode==='guide';
    if (trajectory !== route) {
      trajectory = route;
      stages.replaceChildren();
      tour.path.forEach((id,i)=>{
        const text=(i+1).toString().padStart(2,'0') + ' · ' + plan.chapters[id].title;
        add(stages,'option','',text).value=String(i);
      });
    }
    stages.value=String(tour.index);
    stages.title=beat.title;
    stages.disabled=disabled || tour.path.length<=1;
    if (roots) { roots.value=String(tour.path[0]); roots.disabled=disabled; }
    guided.setAttribute('aria-pressed',String(guide));
    all.setAttribute('aria-pressed',String(!guide));
    fork = lastFork(plan,tour);
    back.hidden = fork<0;
    resume.hidden = !plan.scene || !guide || !tour.manual;
    guided.disabled=all.disabled=back.disabled=resume.disabled=disabled;
    const focused = options.ownerDocument.activeElement;
    const selectedButton = focused instanceof HTMLElement && options.contains(focused) ? focused.dataset.compare : undefined;
    narration.replaceChildren();
    options.replaceChildren();
    if (pin && beat.decision) {
      pin.hidden=!guide;
      notes.hidden=!guide;
      narration.hidden=!guide;
      options.hidden=!guide;
      if (guide) {
        explainCase(spec,d,narration,options,getPlayer,disabled,drift);
        if (selectedButton!==undefined && /^\d+$/.test(selectedButton)) {
          options.querySelector<HTMLButtonElement>('[data-compare="'+selectedButton+'"]')?.focus({preventScroll:true});
        }
      }
      return;
    }
    const from = d.previous?.choices.find(c=>c.to===beat.id);
    const via = from && d.previous && d.previous.choices.length>1 && from.label !== beat.title
      && from.label !== spec.nodes?.[beat.id] ? from.label : '';
    if (guide) {
      if (via) add(narration,'span','lesson-via',via);
      if (!beat.scripted && !via) add(narration,'span','lesson-origin',plan.scene?'场景导览':plan.graph?'结构导览':'数据导览');
      add(narration,'span','lesson-text',beat.text);
      if (beat.example) example(narration,beat.example);
    }
    narration.hidden=!guide;
    const forkHere = d.waiting || d.options.length>1 || (!d.next && d.options.length);
    options.hidden=!forkHere;
    notes.hidden=!guide && !forkHere;
    if (forkHere) {
      const prompt=d.waiting?'选择路径':d.next?'当前路径':'返回经过的节点';
      add(options,'span','lesson-prompt',prompt);
      for (const option of d.options) {
        const name=spec.nodes?.[option.to] ?? plan.chapters[option.to].title;
        const label=option.label===name ? name : option.label+' → '+name;
        const choice=button(options,label,()=>getPlayer()?.go(option.to),'lesson-choice');
        choice.setAttribute('aria-pressed',String(d.next?.id===option.to));
        choice.disabled=disabled;
      }
    }
  };
}
