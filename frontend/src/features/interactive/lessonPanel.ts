import { add, button } from './elements.ts';
import { changedTokens, highlightClue } from './textChange.ts';
import type { Definition, Direction, FigureSpec } from './contract.ts';
import { lessonFor } from './lesson.ts';
import type { Player } from './player.ts';
import type { FigureState } from './state.ts';
import { awaitingChoice, direction, lastFork, maxProgress, positionLabel, progress } from './tour.ts';

export function timelineFor(spec: FigureSpec, def: Definition, state: FigureState) {
  const plan = lessonFor(spec);
  const d = direction(plan,state.tour), t = d.tour, blocked = awaitingChoice(d);
  const count = d.raw ? state.time.toFixed(1)+' / '+(def.maxStep/def.rate).toFixed(1)+' s' : positionLabel(d,plan.chapters);
  return {
    count, value: progress(d,state.step), max: maxProgress(d,def),
    spoken: count+' · '+d.chapter.title, raw:d.raw, blocked,
    first: d.raw ? state.step<=0 : t.index===0,
    last: d.raw ? state.step>=def.maxStep : !d.next,
    finished: d.ended || blocked,
  };
}

function example(parent: HTMLElement, pair: [string,string]) {
  const row = add(parent,'div','lesson-example');
  changedTokens(pair).forEach((runs,side)=>{
    if (side) add(row,'span','lesson-yields','→').setAttribute('aria-label','变为');
    const field = add(row,'span',side?'lesson-result':'lesson-input');
    for (const run of runs) add(field,run.changed?'mark':'span','',run.text);
  });
}

function pinCase(head:HTMLElement,spec:FigureSpec) {
  const walk = spec.walk!;
  if (walk.changes.length) {
    const report = add(head,'details','walk-review');
    const summary = add(report,'summary','','已修正 · 查看改动');
    summary.title = '查看核对依据和实际改动';
    const detail = add(report,'div','walk-review-text');
    add(detail,'div','',walk.review);
    const list = add(detail,'ul','');
    for (const change of walk.changes) add(list,'li','',change);
  }
  const pin = add(head,'div','walk-pin');
  const task = add(pin,'div','walk-aim');
  add(task,'span','walk-key','目标');
  add(task,'span','',walk.aim);
  const given = add(pin,'div','walk-given');
  add(given,'span','walk-key','本例');
  const subject = add(given,'strong','',walk.given);
  return {pin,subject,given:walk.given};
}

function explainCase(spec: FigureSpec, d: Direction, narration: HTMLElement, options: HTMLElement,
                     getPlayer: ()=>Player|undefined) {
  const step = d.chapter.decision!;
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
    const canLocate = alt.to!==undefined || !!alt.focus?.length;
    const heading = alt.to===undefined && !step.choice?'排除「'+name+'」':'不选「'+name+'」';
    if (canLocate) {
      const choice = button(row,heading,()=>getPlayer()?.compare(i),'walk-alt');
      choice.dataset.compare=String(i);
      add(choice,'span','walk-locate');
    } else add(row,'span','walk-alt',heading);
    add(row,'span','walk-detail',alt.reason);
  }
  if (spec.walk?.baseline) {
    const notice = add(options,'div','walk-drift');
    add(notice,'span','','参数已调整，讲解仍以本例的初值为准。');
    button(notice,'恢复案例参数',()=>getPlayer()?.restoreExample(),'walk-restore');
  }
}

/** React 对话和不加载任何框架的离线文件共用这组原生控件。文本始终通过 textContent 写入。 */
export function bindLesson(head: HTMLElement, notes: HTMLElement, spec: FigureSpec, getPlayer: ()=>Player | undefined) {
  const plan = lessonFor(spec);
  head.replaceChildren();
  notes.replaceChildren();
  const overview = button(head,'看全图',()=>{
    const player = getPlayer();
    if (player) player.mode(player.current().tour.mode==='guide'?'all':'guide');
  },'lesson-link');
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
  options.setAttribute('aria-label',spec.walk?'其他选择与辨析':'选择接下来的路径');
  const roots = !plan.route && plan.roots.length > 1 ? add(head,'select','lesson-roots') : undefined;
  if (roots) {
    roots.setAttribute('aria-label','切换起点');
    for (const id of plan.roots) add(roots,'option','',plan.chapters[id].title).value=String(id);
    roots.onpointerdown=()=>getPlayer()?.pause();
    roots.onchange=()=>getPlayer()?.go(Number(roots.value));
  }
  const pin = spec.walk ? pinCase(head,spec) : undefined;
  let previous = '', trajectory = '', content = '';
  // 只在换幕时更新讲解内容，切换对照、接管镜头和锁定都不打断焦点或重复朗读全文。
  function syncOptions(selected:number|undefined, disabled:boolean, drift:boolean) {
    for (const el of options.querySelectorAll('button')) {
      if (el.disabled!==disabled) el.disabled=disabled;
      if (el.dataset.compare===undefined) continue;
      const active=Number(el.dataset.compare)===selected;
      if (el.getAttribute('aria-pressed')===String(active)) continue;
      el.setAttribute('aria-pressed',String(active));
      el.parentElement!.dataset.active=String(active);
      el.title=active?'回到当前案例':'暂停并在图中定位对照项';
      el.querySelector('.walk-locate')!.textContent=active?'返回本例':'定位';
    }
    const notice=options.querySelector<HTMLElement>('.walk-drift');
    if (notice) notice.hidden=!drift;
  }
  return (state: FigureState, disabled: boolean) => {
    const {tour} = state;
    const drift = !!spec.walk?.baseline && Object.entries(spec.walk.baseline).some(([k,v])=>v!==state.params[k]);
    const route = tour.path.join('.');
    const step=[route,tour.index,tour.mode].join('/');
    const identity = [step,tour.manual,tour.compare,drift,disabled].join('/');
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
    overview.textContent = guide ? '看全图' : spec.walk ? '回到本例' : '回到步骤';
    overview.title = guide ? '查看完整结构，保留当前进度' : '从刚才的位置继续';
    fork = lastFork(plan,tour);
    back.hidden = fork<0;
    resume.hidden = !plan.scene || !guide || !tour.manual;
    overview.disabled=back.disabled=resume.disabled=disabled;
    if (content===step) { syncOptions(tour.compare,disabled,drift); return; }
    content=step;
    narration.replaceChildren();
    options.replaceChildren();
    if (pin && beat.decision) {
      pin.pin.hidden=!guide;
      notes.hidden=!guide;
      narration.hidden=!guide;
      options.hidden=!guide;
      if (guide) {
        highlightClue(pin.subject,pin.given,beat.decision.clue);
        explainCase(spec,d,narration,options,getPlayer);
        syncOptions(tour.compare,disabled,drift);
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
