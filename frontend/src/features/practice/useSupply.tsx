import { useEffect, useRef, useState, type RefObject } from 'react';
import { useEvent } from '../../shared/useEvent';
import { onPracticeLeave } from './sync';
import type { Practice } from './model';

export interface PracticeSupply {
  modelVersion?:number;
  supplement:string;
  adding:boolean;
  refill?:(row:Practice,automatic:boolean)=>Promise<void>;
  cancelExtra:()=>void;
}

interface Props extends PracticeSupply {
  activeId:string;
  nodeId:string;
  card:RefObject<HTMLElement>;
  row?:Practice;
  playable:boolean;
}

/** 每次授权仅当前模型、当前练习和一批。授权本身不持久化，不能从重载、历史或页面停留发起收费。 */
export function useSupply({activeId,nodeId,card,row,modelVersion,supplement,adding,playable,refill,cancelExtra}:Props) {
  const grant = useRef<{id:string; version:number; until:number}>();
  const [armed,show] = useState(false);
  const [consumed,used] = useState('');
  const off = useEvent(()=>{
    grant.current=undefined;
    show(false);
  });
  const leave = useEvent(()=>{
    off();
    cancelExtra();
  });
  const afterPick = useEvent((current:Practice)=>{
    const permission = grant.current;
    if (!permission || permission.id!==current.id) return;
    if (permission.version!==modelVersion || performance.now()>permission.until || !current.offerPreload) { off(); return; }
    if (!current.canPreload || !refill) return;
    const element = card.current;
    if (!element || element.ownerDocument.hidden || !element.isConnected) { off(); return; }
    const rect = element.getBoundingClientRect();
    if (!rect.height || rect.bottom<=0 || rect.top>=window.innerHeight) { off(); return; }
    off();
    used(current.id);
    void refill(current,true);
  });
  const permit = useEvent(()=>{
    if (!row || !playable || !refill || modelVersion===undefined) return;
    grant.current={id:row.id,version:modelVersion,until:performance.now()+180_000};
    show(true);
    afterPick(row);
  });
  useEffect(()=>{
    if (!armed && !adding) return;
    const element = card.current;
    if (!element) return;
    const page = element.ownerDocument;
    const hide = ()=>{ if (page.hidden) leave(); };
    const leaveChat = onPracticeLeave(nodeId,leave);
    page.addEventListener('visibilitychange',hide);
    window.addEventListener('pagehide',leave);
    const observer = window.IntersectionObserver ? new IntersectionObserver(events=>{
      if (!events.some(e=>e.isIntersecting)) leave();
    }) : undefined;
    observer?.observe(element);
    const timer = armed ? setTimeout(off,180_000) : undefined;
    return ()=>{
      clearTimeout(timer);
      observer?.disconnect();
      page.removeEventListener('visibilitychange',hide);
      window.removeEventListener('pagehide',leave);
      leaveChat();
    };
  },[armed,adding,nodeId,card,off,leave]);
  useEffect(()=>{
    const permit = grant.current;
    if (permit && (permit.id!==activeId || permit.version!==modelVersion || !refill)) off();
  },[activeId,modelVersion,off,refill]);
  const visible = !!row && !!refill && row.offerPreload && consumed!==row.id;
  const control = !visible ? null : armed ?
    <button type="button" className="text-button" onClick={off}>已允许补题一次 · 取消</button> :
    <details className="practice-permission">
      <summary>按需备题</summary>
      <div>
        <p>只给当前练习加一批，最多两题。答题后余量较少时才会发送，切走或等待三分钟即撤销未使用的许可。</p>
        <p>{supplement}</p>
        <button type="button" className="text-button" disabled={!playable}
          onClick={permit}>{row.canPreload?'现在补一次':'本次允许一次'}</button>
      </div>
    </details>;
  return {afterPick,control,off};
}
