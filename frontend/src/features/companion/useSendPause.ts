import { useLayoutEffect, type RefObject } from 'react';
import { canRead } from '../../shared/afterReading';
import { windowShown } from '../../shared/shell';
import { canPaint } from './body';
import { useCompanion } from './signals';
import { leave, visit } from './roam';

/** 一份草稿停笔后只来一次。点走后，继续编辑才会重新计时。 */
export function useSendPause(input:RefObject<HTMLTextAreaElement>, composing:RefObject<boolean>,
  draft:string|undefined, text:string) {
  const active=useCompanion(s=>!!draft && s.awake && !s.pinned);
  useLayoutEffect(()=>{
    const box=input.current;
    if (!active || !box) return;
    const events=new AbortController();
    const {signal}=events;
    let timer:ReturnType<typeof setTimeout> | undefined;
    function pause() {
      clearTimeout(timer);
      leave('send');
    }
    function start() {
      clearTimeout(timer);
      if (!windowShown()) return pause();
      timer=setTimeout(()=>{
        if (composing.current || box?.value!==text || !canRead(box) || !canPaint()) return;
        visit('send',{place:'send',quick:true});
      },5000);
    }
    start();
    box.addEventListener('compositionstart',pause,{signal});
    box.addEventListener('compositionend',start,{signal});
    window.addEventListener('visibilitychange',start,{signal});
    return ()=>{
      pause();
      events.abort();
    };
  },[active,draft,text,input,composing]);
}
