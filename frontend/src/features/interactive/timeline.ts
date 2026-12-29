import { add, button, title } from './elements.ts';
import { singlePress } from '../../shared/keyboard.ts';
import type { FigureSpec } from './contract.ts';
import type { Player, Playback } from './player.ts';
import { timelineFor } from './lessonPanel.ts';
import { definition } from './state.ts';
import { symbols } from '../../shared/playback.ts';

type SymbolName = keyof typeof symbols;
/** 内嵌图、跟学回放和单文件导出共用。状态更新时保留控件、拖动指针和键盘焦点。 */
export function bindTimeline(line:HTMLElement, getPlayer:()=>Player|undefined, toggle:()=>void) {
  const page=line.ownerDocument;
  line.replaceChildren();
  line.setAttribute('role','group');
  line.setAttribute('aria-label','播放与视角');
  function icon(symbol:SymbolName, label:string, action:()=>void) {
    const el=button(line,'',action);
    const ns='http://www.w3.org/2000/svg';
    const svg=page.createElementNS(ns,'svg');
    svg.setAttribute('aria-hidden','true');
    svg.setAttribute('viewBox','0 0 24 24');
    const path=svg.appendChild(page.createElementNS(ns,'path'));
    el.appendChild(svg);
    function set(key:SymbolName,name:string,disabled:boolean) {
      if (el.dataset.icon!==key) {
        path.setAttribute('d',symbols[key]);
        el.dataset.icon=key;
      }
      title(el,name);
      if (el.disabled!==disabled) el.disabled=disabled;
    }
    set(symbol,label,false);
    return {el,set};
  }
  const play=icon('play','播放',()=>getPlayer()?.toggle());
  play.el.className='figure-go';
  const restart=icon('restart','从头播放',()=>getPlayer()?.restart());
  const back=icon('back','上一步',()=>getPlayer()?.step(-1));
  const step=icon('next','下一步',()=>getPlayer()?.step());
  const forward=icon('forward','快进 10%',()=>getPlayer()?.forward());
  const rates=add(line,'select');
  title(rates,'播放倍速');
  for (const rate of [.25,.5,1,1.5,2,4]) {
    add(rates,'option','',rate+'×').value=String(rate);
  }
  rates.onchange=()=>getPlayer()?.rate(Number(rates.value));
  const range=add(line,'input');
  title(range,'演示进度');
  range.type='range';
  range.min='0';
  range.step='1';
  range.oninput=()=>getPlayer()?.jump(range.valueAsNumber);
  const position=(value:number)=>{ if (range.valueAsNumber!==value) range.valueAsNumber=value; };
  const count=add(line,'span','figure-count');
  const minus=icon('minus','缩小',()=>getPlayer()?.zoom(.8));
  const home=icon('home','视角复位',()=>getPlayer()?.home());
  const plus=icon('plus','放大',()=>getPlayer()?.zoom(1.25));
  const expand=icon('expand','全屏查看',toggle);
  const body=line.parentElement;
  const more=button(line, '更多', () => reveal(more.getAttribute('aria-expanded')!=='true'), 'figure-more');
  function reveal(open:boolean) {
    if (body) body.dataset.extras=String(open);
    more.setAttribute('aria-expanded',String(open));
    more.setAttribute('aria-label',open ? '收起更多操作' : '更多');
    more.textContent=open ? '收起' : '更多';
  }
  for (const action of [restart.el,forward.el,rates,minus.el,home.el,plus.el,expand.el]) action.classList.add('figure-extra');
  const phone=page.documentElement?.dataset?.shell==='android';
  more.title=phone ? '倍速、视角和参数' : '倍速、视角、全屏和参数';
  more.onkeydown=singlePress;
  line.insertBefore(more,restart.el);
  if (phone) {
    expand.el.classList.remove('figure-extra');
    line.insertBefore(expand.el,more);
  }
  line.prepend(back.el,play.el,step.el,range,count);
  reveal(body?.dataset.extras==='true');
  for (const key of [play,restart,home,expand]) key.el.onkeydown=singlePress;
  expand.el.dataset.expand='';
  const size=(full:boolean)=>{
    expand.set(full?'shrink':'expand',full?'退出全屏':'全屏查看',false);
    expand.el.setAttribute('aria-expanded',String(full));
  };
  const controls=[restart.el,minus.el,plus.el,home.el,rates,range];
  let last:FigureSpec, def:ReturnType<typeof definition>, locked:boolean|undefined;
  let custom:HTMLOptionElement|undefined;
  function update(spec:FigureSpec,{state,playing,error}:Playback,disabled=!!error) {
    if (last!==spec) { last=spec; def=definition(spec); }
    const clock=timelineFor(spec,def,state);
    if (range.max!==String(clock.max)) range.max=String(clock.max);
    // 画布离屏时控件仍能操作。已被逐帧进度超越的旧快照不能把滑块拉回。
    if (!playing || getPlayer()?.current()===state) position(clock.value);
    if (range.getAttribute('aria-valuetext')!==clock.spoken) range.setAttribute('aria-valuetext',clock.spoken);
    if (count.textContent!==clock.count) count.textContent=clock.count;
    const speed=String(state.view.rate??1);
    if (rates.value!==speed) {
      custom?.remove();
      rates.value=speed;
      if (rates.value!==speed) {
        custom=add(rates,'option','',speed+'×');
        custom.value=speed;
        rates.value=speed;
      }
    }
    play.set(playing?'pause':'play',playing?'暂停':clock.blocked?'请先选择路径':'播放',disabled||clock.blocked);
    back.set('back',clock.raw?'上一帧':'上一步',disabled||clock.first);
    step.set(clock.raw?'step':'next',clock.raw?'下一帧':'下一步',disabled||clock.last);
    forward.set('forward','快进 10%',disabled||clock.finished);
    if (locked!==disabled) {
      locked=disabled;
      for (const el of controls) el.disabled=disabled;
    }
  }
  return {update,size,position};
}
