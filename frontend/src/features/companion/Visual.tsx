import { memo, useLayoutEffect, useRef, useState } from 'react';
import { lightStyle } from '../intent/lights';
import { grow, lend, perform, think } from './body';
import { isNew, stand } from './roam';
import { destination, HOME, type Place } from './route';
import { useCompanion, useLiveLamps } from './signals';
import './visual.css';

let done:number | undefined;
/** 过了这么久才露面，就不再回应当时的心情。 */
const STALE = 3000;

/** 接住桌宠的地方。画布由各处轮流使用，这里只提供大小、灯色和要做的动作。 */
export const Visual = memo(function Visual({place}:{place:Place}) {
  const {finish,leaving,cue}=useCompanion();
  const look=useCompanion(s=>destination(s).look), stage=useCompanion(s=>destination(s).stage);
  const lights=useLiveLamps();
  const primary=lights[0];
  const host=useRef<HTMLSpanElement>(null);
  const [fresh]=useState(()=>isNew(place));
  useLayoutEffect(()=>{
    const away=stand(place);
    const giveBack=lend(host.current!,place===HOME||place==='desk',fresh);
    grow(1);
    return ()=>{ giveBack(); away(); };
  },[place,fresh]);
  useLayoutEffect(()=>think({finish,lamp:primary,stage,look}),[finish,primary,stage,look]);
  useLayoutEffect(()=>{
    if (!cue || cue.id===done) return;
    done=cue.id;
    if (!cue.level || performance.now()-cue.at<STALE) perform(cue);
  },[cue]);
  return <span ref={host} className="companion-visual" data-place={place.split(':')[0]}
    data-stage={primary?.stage ?? 'off'} data-lights={lights.map(l=>l.stage).join(' ')}
    data-fresh={fresh || undefined} data-leaving={leaving || undefined} style={primary && lightStyle(primary)} />;
});

/** 还没醒的样子。同一张画布先在标志底下长出玻璃、液体和影子，醒来时直接接着用。 */
export function Seed({depth}:{depth:number}) {
  const host=useRef<HTMLSpanElement>(null);
  useLayoutEffect(()=>{
    const away=stand(HOME), giveBack=lend(host.current!,false,false);
    return ()=>{ giveBack(); away(); };
  },[]);
  useLayoutEffect(()=>grow(depth),[depth]);
  return <span ref={host} className="companion-visual" data-place="home" data-seed="" aria-hidden="true" />;
}
