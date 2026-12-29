import { add, button } from './elements.ts';
import type { Direction, Tour } from './contract.ts';
import type { Lesson } from './lesson.ts';
import { direction, stageStart, stageStarts, visit } from './tour.ts';
import type { Player } from './player.ts';

type Write = (row:HTMLElement, d:Direction)=>void;
let serial=0;

/** 全文中其他阶段的对照项也可直接点击，和逐步讲解共享同一状态。 */
export function showComparison(button:HTMLButtonElement, selected:boolean) {
  if (button.getAttribute('aria-pressed')===String(selected)) return;
  button.setAttribute('aria-pressed',String(selected));
  button.parentElement!.dataset.active=String(selected);
  button.title=selected?'回到当前案例':'暂停并在图中定位对照项';
  button.querySelector('.walk-locate')!.textContent=selected?'返回本例':'定位';
}

/** 只在展开时构建全文。进度变化只切换两行标记，不移动对话页或抢走键盘焦点。 */
export function transcript(head:HTMLElement, notes:HTMLElement, plan:Lesson, player:()=>Player|undefined,
                           write:Write, redraw:()=>void) {
  const panel=add(notes,'div','lesson-script');
  panel.id='mn-script-'+(++serial);
  panel.setAttribute('role','region');
  panel.setAttribute('aria-label','完整讲解');
  const toggle=button(head,'完整讲解',()=>{
    notes.toggleAttribute('data-transcript');
    redraw();
  },'lesson-link lesson-open');
  toggle.setAttribute('aria-controls',panel.id);
  let pages=new Map<number,HTMLElement>(), active:HTMLElement|undefined, path='', pending=0;
  let pausedUntil=0, locked:boolean|undefined;
  // 用户可以先读后面的段落。只暂缓跟滚，播放进度和当前段落标记仍照常前进。
  const browsing=()=>{pausedUntil=performance.now()+4000;};
  panel.addEventListener('wheel',browsing,{passive:true});
  panel.addEventListener('touchmove',browsing,{passive:true});
  // 横竖屏切换会重新折行，还会改变讲解的可视高度。只校正讲解内部的滚动位置。
  const phone=panel.ownerDocument.documentElement?.dataset?.shell==='android';
  const resized=phone ? new ResizeObserver(()=>{
    if (active && performance.now()>=pausedUntil) reveal(active);
  }) : undefined;
  function reveal(row:HTMLElement) {
    cancelAnimationFrame(pending);
    pending=requestAnimationFrame(()=>{
      if (!panel.isConnected || panel.hidden || active!==row || !panel.clientHeight || performance.now()<pausedUntil) return;
      const area=panel.getBoundingClientRect(), bounds=row.getBoundingClientRect();
      if (bounds.top<area.top || bounds.bottom>area.bottom) {
        const gap=Math.max(0,(area.height-bounds.height)/3);
        panel.scrollTop+=bounds.top-area.top-gap;
      }
      // 全屏横放时左侧舞台固定，右侧整页也可能折行。只移动模态窗口内的阅读区。
      const sheet=phone && panel.closest('dialog.figure-sheet:modal');
      const stage=sheet && sheet.querySelector('.figure-stage');
      if (sheet && stage && getComputedStyle(stage).position==='sticky') {
        const frame=sheet.getBoundingClientRect(), item=row.getBoundingClientRect();
        if (item.top<frame.top || item.bottom>frame.bottom) sheet.scrollTop+=item.top-frame.top;
      }
    });
  }
  function step(list:HTMLElement,d:Direction,label:string,context?:string) {
    const beat=d.chapter;
    const row=add(list,'li','lesson-section');
    pages.set(beat.id,row);
    const jump=()=>{
      pausedUntil=0;
      player()?.read(beat.id);
      if (active===row) reveal(row);
    };
    const heading=button(row,'',jump,'lesson-jump');
    add(heading,'span','lesson-ordinal',label);
    add(heading,'span','',beat.title);
    heading.title='定位到「'+beat.title+'」并暂停';
    if(context)add(row,'div','lesson-origin',context);
    write(row,d);
    row.onclick=event=>{
      if (!(event.target instanceof Element) || event.target.closest('button') || heading.disabled) return;
      const selection=row.ownerDocument.getSelection();
      if (selection && !selection.isCollapsed && row.contains(selection.anchorNode)) return;
      jump();
    };
  }
  function render(tour:Tour) {
    panel.replaceChildren();
    pages=new Map();
    active=undefined;
    const list=add(panel,'ol','lesson-route');
    const starts=stageStarts(plan.chapters,tour);
    starts.forEach((i,n)=>step(list,direction(plan,{...tour,index:i}),String(n+1).padStart(2,'0')));
    // 旧的开放式图可能尚未选路。已审核的案例仅列真实路径，旁支在原步骤里说明。
    if (plan.route || tour.path.length===plan.chapters.length) return;
    const extra=plan.chapters.filter(c=>!pages.has(c.id));
    if (!extra.length) return;
    add(panel,'div','lesson-other','其他分支');
    const branches=add(panel,'ul','lesson-route');
    for (const beat of extra) {
      const other=visit(plan,tour,beat.id);
      const d=direction(plan,other);
      step(branches,d,'↳',d.previous ? '从「'+d.previous.title+'」进入' : '另一个起点');
    }
  }
  return (tour:Tour, trail:string, disabled:boolean)=>{
    const open=notes.hasAttribute('data-transcript');
    if(toggle.disabled!==disabled)toggle.disabled=disabled;
    if(toggle.getAttribute('aria-expanded')!==String(open)){
      toggle.setAttribute('aria-expanded',String(open));
      toggle.textContent=open?'逐步讲解':'完整讲解';
      toggle.title=open?'只显示当前步骤':'展开全部讲解，点任一步定位图示';
      panel.hidden=!open;
      if (open) resized?.observe(panel);
      else resized?.disconnect();
      pausedUntil=0;
    }
    if (!open) {
      if (pages.size) { panel.replaceChildren();pages.clear();active=undefined;path=''; }
      return;
    }
    if (path!==trail) { render(tour);path=trail;locked=undefined; }
    const row=pages.get(tour.path[stageStart(plan.chapters,tour)]);
    if(row!==active){
      active?.removeAttribute('data-current');
      active?.querySelector('.lesson-jump')?.removeAttribute('aria-current');
      for(const alt of active?.querySelectorAll<HTMLButtonElement>('[data-compare][aria-pressed=true]')??[]){
        showComparison(alt,false);
      }
      active=row;
      if (row) {
        row.setAttribute('data-current','');
        row.querySelector('.lesson-jump')?.setAttribute('aria-current','step');
        if (performance.now()>=pausedUntil) reveal(row);
      }
    }
    if (locked!==disabled){
      for (const btn of panel.querySelectorAll('button'))if(btn.disabled!==disabled)btn.disabled=disabled;
      locked=disabled;
    }
    return active;
  };
}
