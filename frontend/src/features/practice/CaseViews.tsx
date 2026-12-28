import { useContext, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { useConnection } from '../interactive/conversation';
import { DockContext, type Placement } from '../interactive/Dock';
import type { FigureSession } from '../interactive/library';
import { definition } from '../interactive/state';
import type { Choice } from './cases';

const idle = () => () => {};
const title = (source:FigureSession) => {
  const { spec } = source.get().record;
  return spec.title ?? definition(spec).title;
};

export interface Views {
  list:FigureSession[];
  change:(next:FigureSession)=>void;
}

/** 目标相同则只换案例，目标是互补视角时复用右栏锚点。其他消息与 HTML 不会被自动挤走。 */
export function useCaseView(source:FigureSession,messageId:string,slot:number,placement:Placement) {
  const { cases,book,practice } = useConnection();
  const dock = useContext(DockContext);
  const selected = useSyncExternalStore(cases.subscribe,()=>cases.focus(messageId));
  const { record } = source.get();
  const active = selected?.active;
  const relevant = !!record.spec.walk && active?.source===source && active.row.framework===record.framework &&
    book.attached(messageId).find(a=>a.session===source)?.slot===slot;
  const choice = relevant ? selected : undefined;
  const path = choice?.active;
  const position = useSyncExternalStore(path?.subscribe ?? idle,()=>path?.get());
  const reusable = useSyncExternalStore(practice.subscribe,()=>practice.hasMessage(messageId));
  const last = useRef(0);
  const { alongside,enabled,visible,pinned,surface } = placement;

  useLayoutEffect(()=>{
    if (visible) return cases.follow(messageId);
  },[cases,messageId,visible]);
  useLayoutEffect(()=>{
    if (!choice || last.current===choice.serial) return;
    last.current=choice.serial;
    if (choice.reveal==='stay') return;
    if (choice.reveal==='auto' && (dock?.narrow || (dock?.saved && !visible))) return;
    if (surface.current && pinned) surface.current.scrollTop=0;
    if (enabled && !visible) alongside();
    else if (!enabled && choice.reveal==='explicit') surface.current?.scrollIntoView({block:'center'});
  },[choice,enabled,visible,pinned,dock,alongside,surface]);
  return { choice,path,position,reuse:!!record.spec.walk && (reusable || !!path) };
}

export function CaseViews({messageId,source,choice,views}:{
  messageId:string; source:FigureSession; choice?:Choice; views?:Views;
}) {
  const { cases } = useConnection();
  const list = choice ? choice.available.map(a=>a.source) : views?.list ?? [];
  if (!choice && list.length<2) return null;
  const parent = choice?.available.find(v=>v.row.id===choice.active.row.fromCase);
  const labels = list.map(title);
  const names = labels.map((label,i) => labels.indexOf(label) === labels.lastIndexOf(label) ? label :
    '视角 '+(i+1)+' · '+label);
  return <div className="case-views" role="group" aria-label="图解视角">
    {list.length>1 && list.map((item,i)=>{
      const current = item===source;
      const name = names[i];
      return <button type="button" key={item.get().record.id} aria-pressed={current}
        className="text-button" title={name} onClick={()=>{
          if (current) return;
          if (choice) cases.switchView(messageId,choice.available[i]);
          else views?.change(item);
        }}>{name}</button>;
    })}
    {choice && <button className="text-button case-back" type="button" onClick={()=>cases.back(messageId)}>回到原图</button>}
    {parent && <div className="case-source">沿用「{names[list.indexOf(parent.source)]}」的结论</div>}
  </div>;
}
