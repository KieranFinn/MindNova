import type { Control, Logic, Params, Rule, Scalar } from './contract.ts';
import { bind, bounded, invalid, name, special, type Value } from './scene/instructions.ts';

export type EventFrame = {id:string; before:Params; after:Params; input:number[]; output:number[]};
export type Input = {params:Params; series?:number[]};
export function controlRange(c:Control, series?:number[]) {
  if(c.range!=='series' || !series?.length || series.length>32) return c;
  return {...c,min:Math.min(c.min,...series),max:Math.max(c.max,...series)};
}
export const signals=(m:Logic)=>[...Object.keys(m.state),...Object.keys(m.derive),'length','tick'];
const validNumber=(v:number)=>Number.isFinite(v) && Math.abs(v)<=1e6;
function checkSeries(m:Logic, values?:number[]) {
  if (!m.series && values===undefined) return [];
  if (!m.series || !Array.isArray(values) || !values.length || values.length>32 || !values.every(validNumber))
    throw Error('请输入 1 至 32 个有限数字，每个数的绝对值不超过一百万。');
  if (m.ordered && values.some((x,i)=>i && x<values[i-1])) throw Error('这张图需要升序数列。');
  return values;
}

/** 同一轮先读再写。每次运行使用独立的变量槽，不能读写宿主对象。 */
export function execute(m:Logic, params:Params, values?:number[]):EventFrame[] {
  let data=checkSeries(m,values??m.series);
  const keys=[...Object.keys(params),...signals(m)], slots=new Map(keys.map((k,i)=>[k,i]));
  if(keys.length>48 || slots.size!==keys.length || keys.some(k=>!name(k)||special.includes(k))
    || !Number.isInteger(m.limit)||m.limit<1||m.limit>96 || !Array.isArray(m.rules)||!m.rules.length||m.rules.length>20
    || Object.keys(m.markers).length>5 || Object.entries(m.markers).some(([k,v])=>!slots.has(k)||typeof v!=='string'||v.length>32)) invalid();
  const cells=new Float64Array(keys.length);
  cells.fill(NaN);
  const put=(key:string,num:number)=>{ cells[slots.get(key)??invalid()]=bounded(num); };
  for(const [k,x] of Object.entries(params)) put(k,x);
  put('length',data.length);
  put('tick',0);
  let cost=0, budget=120000;
  const programs=new Map<string,Value>();
  for(const [key,tokens] of Object.entries(m.code)){
    cost+=tokens.length;
    if(key.length>192 || cost>4800 || programs.size>=360) invalid();
    programs.set(key,bind(tokens,slots,cells,m.series?()=>data:undefined));
  }
  const calc=(x:Scalar)=>{
    budget-=typeof x==='number'?1:programs.has(x)?m.code[x].length:invalid();
    if(budget<0) throw Error('这组输入超出运算预算，请缩小范围。');
    return bounded(typeof x==='number'?x:programs.get(x)!());
  };
  const update=(table:Record<string,Scalar>)=>{for(const [k,x] of Object.entries(table)) put(k,calc(x));};
  const snapshot=()=>Object.fromEntries(keys.map((k,j)=>[k,cells[j]])) as Params;
  const index=(x:Scalar)=>{
    const j=calc(x);
    if(!Number.isInteger(j)||j<0||j>=data.length) throw Error('数列修改位置越界。');
    return j;
  };
  const pick=()=>m.rules.find(r=>calc(r.when)!==0);
  const events:EventFrame[]=[];
  const timed=Object.values(m.code).some(code=>code.includes('$tick'));
  const stateKeys=Object.keys(m.state);
  const seen=new Map<string,number>();
  function resolveStall(stuck:Rule):Rule {
    const matches=m.rules.slice(m.rules.indexOf(stuck)+1).filter(r=>calc(r.when)!==0);
    if(matches.length===1 && matches[0].stop){
      const dynamic=new Set(['at',...stateKeys.map(k=>'$'+k)]);
      const depends=(x:Scalar)=>typeof x==='string' && m.code[x].some(t=>typeof t==='string' && dynamic.has(t));
      for(const [k,x] of Object.entries(m.derive))if(depends(x))dynamic.add('$'+k);
      if(depends(matches[0].when)) return matches[0];
    }
    const cause=matches.length>1?'多条后续规则同时成立':'没有唯一明确的停止条件';
    throw Error(`第 ${events.length+1} 步的规则 ${stuck.id} 没有推进，${cause}。`);
  }
  update(m.state);
  for(let i=0;i<m.limit;i++){
    update(m.derive);
    let r=pick();
    if(!r) throw Error('当前状态没有适用的规则。');
    const before=snapshot(),input=data;
    if(!timed){
      const key=JSON.stringify([stateKeys.map(k=>before[k]),data]);
      if(seen.has(key))throw Error(`第 ${i+1} 步回到第 ${seen.get(key)} 步的状态，规则无法结束。`);
      seen.set(key,i+1);
    }
    for(let j=0;;){
      if(!Number.isInteger(r.repeat)||r.repeat<1||r.repeat>64)invalid();
      if(j>=r.repeat)break;
      if(j){update(m.derive);if(pick()!==r)break;}
      const writes=Object.entries(r.set).map(([k,x])=>[k,calc(x)] as const);
      let output=data;
      if(r.swap){
        const a=index(r.swap[0]),b=index(r.swap[1]);
        output=data.slice();
        [output[a],output[b]]=[data[b],data[a]];
      }
      if(r.write){
        const a=index(r.write[0]),x=calc(r.write[1]);
        if(!validNumber(x))throw Error('数列更新超出范围。');
        output=data.slice(); output[a]=x;
      }
      if(!timed && !r.stop && (output===data || output.every((v,k)=>v===data[k]))
        && writes.every(([k,v])=>v===cells[slots.get(k)??invalid()])){
        if(j) break;
        r=resolveStall(r);
        continue;
      }
      data=output;
      for(const [k,x] of writes) put(k,x);
      cells[slots.get('tick')!]++;
      j++;
    }
    if(r.stop) update(m.derive);
    events.push({id:r.id,before,after:snapshot(),input,output:data});
    if(r.stop)return events;
  }
  throw Error('这组输入未在限定步数内结束，请换一个值。');
}
