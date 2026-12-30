import { createContext, memo, useContext, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { HOME, visible, type Place } from './route';
import { configure, useCompanion } from './signals';
import { Seed, Visual } from './Visual';
import './companion.css';

const KNOCKS = 10, GAP = 800;

/** 平面的标志。球、环和卫星的位置与醒来后的桌宠一致，光泽、液面和环的厚度随 --depth 逐级长出来。 */
const Emblem = memo(function Emblem() {
  // 手机侧栏和标题栏会同时存在，渐变和裁剪只引用各自的 SVG。
  const id=useId();
  return <svg viewBox="-36 -28 72 56" fill="none" aria-hidden="true">
    <defs>
      <radialGradient id={id+'-glass'} cx=".34" cy=".26" r=".85">
        <stop offset="0" stopOpacity=".1" /><stop offset=".62" stopOpacity=".22" /><stop offset="1" stopOpacity=".5" />
      </radialGradient>
      <clipPath id={id+'-ball'}><circle r="11.4" /></clipPath>
    </defs>
    <path className="emblem-orbit emblem-far" transform="rotate(-33)" d="M-21.5 0A21.5 8.4 0 0 1 21.5 0" />
    <circle className="emblem-ball" r="11.4" /><circle className="emblem-glass" fill={'url(#'+id+'-glass)'} r="11.4" />
    <path className="emblem-water" clipPath={'url(#'+id+'-ball)'} d="M-12 3.2Q-5 .8 0 3T12 2.6V12H-12Z" />
    <path className="emblem-shine" d="M-7.6-4.6A8.9 8.9 0 0 1-2.6-8.5" />
    <g transform="rotate(-33)">
      <path className="emblem-orbit" d="M-21.5 0A21.5 8.4 0 0 0 21.5 0" />
      <circle className="emblem-moon" cx="20.9" cy="-2" r="2.9" />
    </g>
  </svg>;
});

/** 只在当前可操作的标题栏接管画布。收起时也一起清掉尚未完成的连点。 */
export const Companion = memo(function Companion({active=true}:{active?:boolean}) {
  return active ? <LiveMark/> :
    <span className="companion"><span className="companion-mark"><Emblem/></span></span>;
});

/** 彩蛋。每点一下多一分立体，连点十下醒来，中途停手便退回平面。 */
function LiveMark() {
  const awake=useCompanion(s=>s.awake), here=useCompanion(s=>s.awake && s.at===HOME);
  const knocks=useRef({count:0,at:0});
  const [level,rise]=useState(0), [seeded,seed]=useState(false);
  useEffect(()=>{
    if (!seeded) return;
    // 停手后先慢慢退回平面，退完再收起画布。
    const timer=level ? setTimeout(()=>rise(0),GAP) : setTimeout(()=>seed(false),1500);
    return ()=>clearTimeout(timer);
  },[level,seeded]);
  return <span className="companion" data-falling={seeded && !level || undefined}
    style={{'--depth':here ? 1 : level/KNOCKS} as CSSProperties}>
    <span className="companion-mark" onClick={awake ? undefined : event=>{
      const {count,at}=knocks.current;
      const next=event.timeStamp-at<GAP ? count+1 : 1;
      knocks.current={count:next,at:event.timeStamp};
      const done=next>=KNOCKS;
      rise(done ? 0 : next);
      seed(!done);
      if (done) configure({awake:true});
    }}><Emblem /></span>
    {seeded && !here && <Seed depth={level/KNOCKS}/>}
    {here && <Visual place={HOME}/>}
  </span>;
}

/** 同一个节点会同时出现在图谱和回放里，用前缀分开。 */
export const PerchScope = createContext('node:');
/** 放在节点、按钮和拖动影子里。桌宠不在时原样显示里面的内容，不多占一个元素。 */
export const Perch = memo(function Perch({place,children}:{place:Place; children?:ReactNode}) {
  const here=useCompanion(s=>s.awake && s.at===place && visible(s,place));
  return here ? <span className="companion-perch" aria-hidden="true"><Visual place={place}/></span> : <>{children}</>;
});
export function NodePerch({id}:{id:string}) {
  return <Perch place={useContext(PerchScope)+id}/>;
}
