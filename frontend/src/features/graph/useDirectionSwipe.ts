import { useLayoutEffect, useRef, useState } from 'react';
import { useEvent } from '../../shared/useEvent';
import { watchDrag } from '../space/grab';

type Action = 'accept' | 'reject';
type Cue = { top:number; action:Action | 'idle' };

const HOLD_MS = 1000;
const MOVE_TOLERANCE = 10;
const SWIPE_DISTANCE = 48;

/** 只接管按满一秒的单指操作。提前拖动、双指缩放和轻点沿用图谱原有交互。 */
export function useDirectionSwipe(scope:string | undefined, commit:(id:string,action:Action)=>void) {
  const [cue, show] = useState<Cue>();
  const cancel = useRef<()=>void>();
  const apply = useEvent(commit);
  useLayoutEffect(()=>()=>cancel.current?.(),[scope]);

  const start = (event:React.TouchEvent<HTMLDivElement>) => {
    if (!scope || event.touches.length !== 1) return;
    const target = event.target as Element;
    const spot = target.closest('.star-spot');
    const card = spot?.querySelector<HTMLElement>('[data-predicted]') ?? target.closest<HTMLElement>('[data-predicted]');
    const id = card?.dataset.predicted;
    if (!card || !id) return;
    cancel.current?.();
    const {identifier,clientX:x,clientY:y} = event.touches[0];
    const area = event.currentTarget.getBoundingClientRect();
    const top = Math.max(4,Math.min(area.height-44,y-area.top+(y-area.top>100 ? -92 : 54)));
    const listeners = new AbortController();
    const options = {capture:true, passive:false, signal:listeners.signal};
    let armed = false;
    const timer = window.setTimeout(()=>{
      if (!card.isConnected || !card.getClientRects().length) return clear();
      armed = true;
      show({top,action:'idle'});
    },HOLD_MS);
    const clear = () => {
      clearTimeout(timer);
      listeners.abort();
      cancel.current = undefined;
      if (armed) show(undefined);
    };
    const actionAt = (point:Touch):Cue['action'] => {
      const dx = point.clientX-x;
      if (Math.abs(dx)<SWIPE_DISTANCE || Math.abs(dx)<Math.abs(point.clientY-y)*1.5) return 'idle';
      return dx<0 ? 'accept' : 'reject';
    };
    cancel.current = clear;
    watchDrag(listeners.signal,clear,()=>armed);
    window.addEventListener('blur',clear,options);
    window.addEventListener('pagehide',clear,options);
    window.addEventListener('touchcancel',clear,options);
    // WebView 的长按菜单可能先于一秒出现。只屏蔽这次触摸的菜单。
    window.addEventListener('contextmenu',e=>{
      if (!(spot ?? card).contains(e.target as Node)) return;
      e.preventDefault();
      e.stopPropagation();
    },options);
    window.addEventListener('touchmove',e=>{
      const point = e.touches[0];
      if (e.touches.length!==1 || point.identifier!==identifier) return clear();
      if (!armed) {
        if (Math.hypot(point.clientX-x,point.clientY-y)>MOVE_TOLERANCE) clear();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      const action = actionAt(point);
      show(old=>old?.action===action ? old : {top,action});
    },options);
    window.addEventListener('touchend',e=>{
      clear();
      if (!armed) return;
      e.preventDefault(); // 不再合成点击，仍让画布收到抬手以结束平移。
      const point = e.changedTouches[0];
      if (!card.isConnected || !card.getClientRects().length || e.touches.length || point?.identifier!==identifier) return;
      const action = actionAt(point);
      if (action!=='idle') apply(id,action);
    },options);
  };
  return {start,cue};
}
