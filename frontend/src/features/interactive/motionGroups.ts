import type { Logic } from './contract.ts';
import type { EventFrame } from './execution.ts';

// 保留原始事件索引供存档和取样使用。只合并显式的连续运动，或旧图中一个完整的 0→1 插值周期。
const memo = new WeakMap<EventFrame[],number[]>();
export function groups(m:Logic, events:EventFrame[]){
  const known=memo.get(events);
  if(known)return known;
  const index=events.map((_,i)=>i);
  const keys=Object.keys(m.state);
  for(let i=0;i<events.length;){
    const first=events[i], rule=m.rules.find(r=>r.id===first.id)!;
    let end=i+1;
    while(end<events.length && events[end].id===first.id) end++;
    if(!rule.write&&!rule.swap&&!rule.stop&&rule.presentation!=='step'&&end-i>1){
      const changed=keys.filter(k=>first.before[k]!==events[end-1].after[k]), phase=changed[0];
      const unit=end-i>=3 && changed.length===1 && first.before[phase]===0 &&
        Math.abs(events[end-1].after[phase]-1)<1e-8 && events.slice(i,end).every(e=>
          e.before[phase]<=e.after[phase] && keys.every(k=>k===phase||e.before[k]===e.after[k]));
      if(rule.presentation==='motion'||unit){
        const reset=events[end];
        if(unit && reset && reset.after[phase]===0 && reset.input===reset.output &&
           keys.some(k=>k!==phase&&reset.before[k]!==reset.after[k]) &&
           m.rules.some(r=>r.id===reset.id && !r.stop && r.presentation!=='step'))end++;
        for(let j=i+1;j<end;j++)index[j]=i;
      }
    }
    i=end;
  }
  memo.set(events,index);
  return index;
}
