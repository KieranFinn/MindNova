import { add as el, button as control } from '../interactive/elements.ts';
import { singlePress } from '../../shared/keyboard.ts';
import { changedTokens } from '../interactive/textChange.ts';
import { helpAt, stage, summary, type Change, type Deck, type Progress, type Question, type Practice } from './model.ts';

type Send = (action:Change) => void;
const letters = ['A','B','C'];

function button(parent:HTMLElement,name:string,caption:string,action:()=>void) {
  const b = control(parent,caption,event=>{ if (event.detail<=1) action(); },name);
  b.onkeydown = singlePress;
  return b;
}

function historyGroup(parent:HTMLElement, name:string, title:string, fill:(panel:HTMLElement)=>void) {
  const panel = el(parent,'details',name);
  el(panel,'summary','',title);
  panel.ontoggle = () => { if (panel.open && panel.childElementCount===1) fill(panel); };
  return panel;
}

type Locate = (question:number, choice:number, order:number, attempt:number) => (()=>void) | undefined;
type Inspect = (question:number, choice:number, order:number, attempt:number) => void;
type Options = {
  locate?:Locate; inspect?:Inspect; allowDispute?:boolean; pending?:number;
  gaps?:Set<number>; scope?:string; failed?:boolean; supplying?:boolean; previous?:Practice;
};

function review(parent:HTMLElement, item:Question, picked:number, showQuestion:boolean,
                support:string, disputed:boolean) {
  const hit = picked===item.correct;
  const chosen = item.options[picked], answer = item.options[item.correct];
  const box = el(parent,'div','practice-response');
  box.dataset.outcome = hit ? 'right':'miss';
  if (showQuestion) el(box,'div','practice-old-prompt',item.prompt);
  const lead = el(box,'div','practice-response-title');
  const verdict = disputed ? '题目存疑' : support==='已看解析' ? '对照解析' : hit ? '✓ 答对了' : '对照一下';
  el(lead,'strong','practice-result',verdict);
  el(lead,'span','practice-concept',item.topic);
  if (support && support!=='已看解析') el(lead,'span','practice-assist',support);
  if (hit) {
    el(box,'span','practice-hit',letters[picked]+' · '+answer.text);
    el(box,'div','practice-why',answer.why);
  } else {
    if (item.clue && item.clue!==item.prompt) {
      const clue = el(box,'div','practice-clue');
      el(clue,'span','practice-label','关键条件');
      el(clue,'strong','',item.clue);
    }
    const parts = changedTokens([chosen.text,answer.text]);
    [chosen,answer].forEach((option,i)=>{
      const line = el(box,'div','practice-compare');
      const label = i ? (disputed?'原答案 ':'应选 ') : '你选了 ';
      el(line,'span','practice-label',label+letters[i ? item.correct:picked]);
      const content = el(line,'div','practice-fragment');
      for (const chunk of parts[i]) el(content,chunk.changed?'mark':'span','',chunk.text);
      el(line,'div','practice-why',option.why);
    });
  }
  if (item.bridge) {
    const bridge = el(box,'div','practice-bridge');
    el(bridge,'span','practice-label','再想一步');
    el(bridge,'span','',item.bridge);
  }
  if (disputed) el(box,'div','practice-muted','本题保留原记录，不用于后续学习判断。');
  const other = el(box,'details','practice-alternatives');
  el(other,'summary','',showQuestion ? '其他选项' : '回看这道题');
  if (!showQuestion) el(other,'div','practice-old-prompt',item.prompt);
  item.options.forEach((option,i)=>{
    if (i===picked || i===item.correct) return;
    const row = el(other,'div','practice-omitted');
    el(row,'strong','',letters[i]+' · '+option.text);
    el(row,'div','practice-why',option.why);
  });
  return box;
}

function prompt(block:HTMLElement,item:Question,level:string,send:Send,aid?:string) {
  block.setAttribute('role','group');
  block.setAttribute('aria-label',level+'，单选');
  const question = el(block,'div','practice-question');
  question.tabIndex = -1;
  el(question,'span','practice-level',level);
  const stem = el(question,'span','practice-stem');
  const at = aid && item.clue ? item.prompt.indexOf(item.clue) : -1;
  if (at>=0) {
    stem.append(item.prompt.slice(0,at));
    el(stem,'mark','practice-cue',item.clue);
    stem.append(item.prompt.slice(at+item.clue.length));
  } else stem.textContent = item.prompt;
  if (aid==='revealed') {
    const answer = item.options[item.correct];
    const solution = el(block,'div','practice-solution');
    solution.setAttribute('role','status');
    el(solution,'strong','',letters[item.correct]+' · '+answer.text);
    el(solution,'div','',answer.why);
    el(solution,'span','practice-muted','已看解析。选择后继续，这次不作独立判断。');
  }
  const choices = el(block,'div','practice-choices');
  item.options.forEach((answer,i)=>{
    const pick = button(choices,'practice-option','',()=>send({type:'pick',choice:i}));
    el(pick,'span','practice-letter',letters[i]);
    el(pick,'span','practice-option-text',answer.text);
  });
  if (aid!=='revealed') {
    const help = el(block,'div','practice-support');
    if (!aid && item.clue && item.clue!==item.prompt) {
      button(help,'practice-help','给点提示',()=>send({type:'hint'}));
    } else if (aid==='hint') el(help,'span','practice-muted','关键条件已标出');
    button(help,'practice-help','先看解析',()=>send({type:'reveal'}));
  }
}

/** 题卡在应用和独立文件中共用。按练习和轮次隔离，补到的路径只更新关联入口。 */
const controls = new WeakMap<HTMLElement, Options>();
const bind = new WeakMap<HTMLElement, (options: Options) => void>();

function attach(box: HTMLElement, q: number, choice: number, index: number, round: number, send: Send) {
  const lead = box.querySelector<HTMLElement>('.practice-response-title')!;
  if (lead.ownerDocument.documentElement?.dataset?.shell==='android') {
    const number = el(lead,'span','practice-feedback-number','第 '+(index+1)+' 题');
    lead.prepend(number);
  }
  const other = box.querySelector('details')!;
  let locate: HTMLButtonElement | undefined, flag: HTMLButtonElement | undefined, gap: HTMLElement | undefined;
  let jump: (() => void) | undefined;
  bind.set(box, options => {
    jump = options.locate?.(q, choice, index+1, round+1);
    if (jump && !locate) locate = button(lead,'practice-locate','看这题的图解',()=>jump?.());
    if (!jump && locate) { locate.remove(); locate=undefined; }
    if (options.gaps?.has(q) && !jump) {
      gap ??= el(box,'div','practice-muted','这题还没有匹配的图解路径。');
    } else if (gap) { gap.remove(); gap=undefined; }
    if (options.allowDispute && !flag) {
      flag = button(other,'practice-help practice-flag','这道题存疑，排除学习判断',()=>send({type:'dispute',question:q}));
      flag.title = '保留原题和作答，后续学习判断不再使用本题';
    }
    if (!options.allowDispute && flag) { flag.remove(); flag=undefined; }
  });
}

/** 同一练习不拆掉仍在使用的按钮、原生展开项或选区。旧回调只在对应轮次与题位内有效。 */
export function renderPractice(root:HTMLElement, deck:Deck, progress:Progress, send:Send,
    animate=false, options:Options={}) {
  const { items } = deck;
  const { rounds, cursor, disputed } = progress;
  const { order,history,answers,misses,current,done,retry } = stage(items,progress);
  const last = rounds.length-1, pending = options.pending;
  const waiting = pending!==undefined && !done;
  const scope = (options.scope ?? 'offline') + '/' + last;
  if (root.dataset.scope!==scope) {
    root.replaceChildren();
    root.dataset.scope=scope;
    root.style.minHeight='';
  }
  controls.set(root,options);
  const body = root.firstElementChild as HTMLElement | null ?? el(root,'div','practice-round');
  const previous = Number(body.dataset.cursor);
  if (waiting && !root.style.minHeight) root.style.minHeight = root.offsetHeight+'px';
  if (!waiting || options.failed) root.style.minHeight='';
  body.dataset.cursor=String(cursor);

  const track = body.querySelector<HTMLElement>('.practice-track') ?? el(body,'div','practice-track');
  const feedback = body.querySelector<HTMLElement>('.practice-feedback') ?? el(body,'div','practice-feedback');
  const task = body.querySelector<HTMLElement>('.practice-task,.practice-summary') ?? el(body,'div','practice-task');
  const oldHistory = body.querySelector<HTMLDetailsElement>('.practice-history');
  const latest = () => controls.get(root) ?? {};
  const draw = (parent:HTMLElement,round:number,i:number,full:boolean,choice=rounds[round][i]) => {
    const q = history[round][i];
    const box = review(parent,items[q],choice,full,helpAt(progress,round,i),disputed.includes(q));
    if (!disputed.includes(q)) {
      attach(box,q,choice,i,round,send);
      if (i<rounds[round].length) bind.get(box)?.(latest());
    }
    return box;
  };
  const revisit = (i:number,manual:boolean) => {
    if (i<0 || i>=cursor || latest().pending!==undefined) return;
    for (const cell of track.querySelectorAll('button')) {
      cell.setAttribute('aria-pressed',String(Number(cell.dataset.position)===i));
    }
    const stamp = [i,order[i],answers[i],disputed.includes(order[i])].join('/');
    if (feedback.dataset.key!==stamp || (manual && !feedback.querySelector('.practice-response > .practice-old-prompt'))) {
      feedback.replaceChildren();
      feedback.dataset.key=stamp;
      draw(feedback,last,i,manual || i!==cursor-1).toggleAttribute('data-arrive',manual || animate);
    }
    feedback.dataset.shown=String(i);
    if (manual) latest().inspect?.(order[i],answers[i],i+1,last+1);
  };
  const trackKey = [cursor,done,retry,disputed].join('/');
  if (track.dataset.key!==trackKey) {
    track.replaceChildren();
    track.dataset.key=trackKey;
    const score = retry ? '再看难点' : last ? '再练一遍' : '练习';
    el(track,'span','practice-count',score+'  ·  '+(done?'已练 '+cursor+' 题':'第 '+(cursor+1)+' 题'));
    const dots = el(track,'div','practice-dots');
    dots.setAttribute('role','group');
    dots.setAttribute('aria-label','回看最近的作答');
    for (let i=Math.max(0,cursor-3);i<cursor;i++) {
      const q = order[i], correct = items[q].correct===answers[i];
      const cell = button(dots,'practice-dot',String(i+1),()=>revisit(i,true));
      cell.dataset.position = String(i);
      cell.dataset.state = disputed.includes(q) ? 'disputed':correct?'right':'miss';
      cell.title = '回看第 '+(i+1)+' 题 · '+(disputed.includes(q)?'存疑':correct?'答对':'需回顾');
      cell.setAttribute('aria-label',cell.title);
    }
  }
  const prior = !last && !cursor && options.previous;
  feedback.hidden=!cursor && !waiting && !prior;
  feedback.tabIndex=-1;
  feedback.setAttribute('role','status');
  feedback.setAttribute('aria-atomic','true');
  track.inert=waiting;
  task.hidden=waiting;
  if (oldHistory) oldHistory.inert=waiting;
  if (waiting) {
    const stamp = [cursor,current,pending,false].join('/');
    if (feedback.dataset.key!==stamp) {
      feedback.replaceChildren();
      feedback.dataset.key=stamp;
      draw(feedback,last,cursor,false,pending).toggleAttribute('data-arrive',true);
    }
    const status = feedback.querySelector('.practice-saving');
    if (options.failed) status?.remove();
    else if (!status) el(feedback,'span','practice-muted practice-saving','正在保存本次选择…');
    return;
  }
  feedback.querySelector('.practice-saving')?.remove();
  const shown = Number(feedback.dataset.shown);
  if (cursor) revisit(previous===cursor && shown>=0 && shown<cursor ? shown:cursor-1,false);
  else if (prior) {
    if (feedback.dataset.key!==prior.id) {
      feedback.replaceChildren();
      feedback.dataset.key=prior.id;
      const i = prior.cursor-1, q = prior.orders[0][i];
      review(feedback,prior.items[q],prior.rounds[0][i],true,helpAt(prior,0,i),prior.disputed.includes(q));
    }
  } else if (feedback.childElementCount) {
    feedback.replaceChildren();
    delete feedback.dataset.key;
    delete feedback.dataset.shown;
  }
  const aid = progress.helps[last][cursor];
  const taskKey = [cursor,current,aid,done,done && options.supplying,done ? disputed : ''].join('/');
  if (task.dataset.key!==taskKey) {
    task.dataset.key=taskKey;
    task.replaceChildren();
    task.className=done ? 'practice-summary' : 'practice-task';
    if (!done) {
      const old = cursor ? order[cursor-1] : undefined;
      const repeat = order.slice(0,cursor).includes(current);
      const verify = old!==undefined && answers[cursor-1]!==items[old].correct && items[current].topic===items[old].topic;
      const level = repeat ? '间隔复验' : last ? '同题再练' : verify ? '换个例子' : items[current].mode;
      prompt(task,items[current],level,send,aid);
    } else {
      task.removeAttribute('role');
      task.removeAttribute('aria-label');
      if (!options.supplying) el(task,'div','practice-next-topic',summary(deck,progress));
      if (!options.supplying && rounds.length<128 && disputed.length<items.length) {
        button(task,'practice-retry',misses.length ? '再看这几个判断':'重做这组',()=>send({type:'retry'}));
      }
    }
    task.toggleAttribute('data-arrive',animate);
  }
  const historyKey = [cursor,disputed].join('/');
  if (oldHistory?.dataset.key!==historyKey && (last || cursor>1)) {
    oldHistory?.remove();
    const answered = rounds.flatMap((picks,i)=>picks.length ? [i] : []).reverse();
    const label = (r:number) => '第 '+(r+1)+' 轮 · '+rounds[r].length+' 题';
    const fill = (target:HTMLElement,r:number) => rounds[r].forEach((_,i)=>{
      el(target,'div','practice-muted','第 '+(i+1)+' 题');
      draw(target,r,i,true);
    });
    const single = answered.length===1;
    const heading = '此前作答与解析' + (single && last ? ' · '+label(answered[0]) : '');
    const reviewBox = historyGroup(body,'practice-history',heading,box=>{
      if (single) return fill(box,answered[0]);
      for (const r of answered) historyGroup(box,'practice-past-round',label(r),target=>fill(target,r));
    });
    reviewBox.dataset.key=historyKey;
  }
  for (const box of body.querySelectorAll<HTMLElement>('.practice-response')) bind.get(box)?.(options);
}
