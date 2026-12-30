import type { CaseWalk, FigureSpec, Logic, Params, WalkStep } from './contract.ts';
import { bounded } from './scene/instructions.ts';
import { execute, signals, type EventFrame, type Input } from './execution.ts';
import { groups } from './motionGroups.ts';
import { smoothStep } from './scalar.ts';
export { signals } from './execution.ts';

const own=(obj:object,k:string)=>Object.prototype.hasOwnProperty.call(obj,k);
const safe=(v:unknown, size:number)=>typeof v==='string' && v.length<=size && v.trim().length>0;
const traces=new WeakMap<Params,{model:Logic; events:EventFrame[]; series?:number[]}>();
const projected=new WeakMap<Params,{source:FigureSpec; spec:FigureSpec; events:EventFrame[]}>();
export function remember(m:Logic,params:Params,series:number[]|undefined,events:EventFrame[]){
  traces.set(params,{model:m,events,series:series??m.series});
}
export function trace(m:Logic,params:Params,series?:number[]) {
  const known=traces.get(params);
  if(known?.model===m && (!series||series===known.series)) return known.events;
  const events=execute(m,params,series);
  traces.set(params,{model:m,events,series:series??m.series});
  return events;
}
export function inputSeries(params:Params){return traces.get(params)?.series;}
export function sampleTrace(m:Logic,params:Params,progress:number){
  const steps=trace(m,params),pos=Math.max(0,Math.min(1,progress))*steps.length;
  const index=Math.min(steps.length-1,Math.floor(pos)),row=steps[index];
  const map=groups(m,steps);
  const moving=map[index+1]===map[index]||index>0&&map[index-1]===map[index]&&steps[index-1].id===row.id;
  const fraction=moving ? pos-index : smoothStep((pos-index-.18)/.64);
  const end=steps[index+1]?.before??row.after;
  const value=(k:string)=>row.before[k]+(end[k]-row.before[k])*fraction;
  return {value,series:fraction<.5?row.input:row.output};
}

const slot=/\{(after\.)?([A-Za-z][A-Za-z0-9_]*)\}/g;
function expand(source:string,event:EventFrame,options:Map<string,string[]>,marks?:[number,number][]){
  const format=(x:number)=>String(Number(bounded(x).toPrecision(7)));
  let text='', cursor=0;
  const append=(value:string,previous?:string)=>{
    const start=text.length;
    text+=value;
    if(previous!==undefined && previous!==value && text.length<=720) marks?.push([start,text.length]);
  };
  // 同一步、同一个变量、同一种显示精度。原句里碰巧相同的数字不参与比较。
  for(const token of source.matchAll(slot)){
    const [raw,after,key]=token;
    text+=source.slice(cursor,token.index);
    cursor=token.index+raw.length;
    if(key==='series'){
      text+='[';
      (after?event.output:event.input).forEach((n,i)=>{
        if(i)text+=', ';
        append(format(n),marks && after?format(event.input[i]):undefined);
      });
      text+=']';
    }else{
      const display=(n:number)=>options.get(key)?.[n]??format(n);
      append(display((after?event.after:event.before)[key]),
        marks && after && key!=='tick'?display(event.before[key]):undefined);
    }
    if(text.length>=720)break;
  }
  return (text+source.slice(cursor)).slice(0,720);
}

function outcome(template:string,event:EventFrame,options:Map<string,string[]>){
  const resultMarks:[number,number][]=[];
  return {result:expand(template,event,options,resultMarks),resultMarks};
}

/** 只投影运行中的案例，不写回模板。播放器、导出和对照页共用。 */
export function liveSpec(spec:FigureSpec,{params,series}:Input):FigureSpec {
  const m=spec.logic, story=spec.narration;
  if(!m||!story||!spec.walk)return spec;
  const events=trace(m,params,series), known=projected.get(params);
  if(known?.source===spec && known.events===events)return known.spec;
  const options=new Map(spec.controls?.map(c=>[c.key,c.options??[]]));
  const fill=(source:string,event:EventFrame)=>expand(source,event,options);
  const nodes=events.map(e=>m.rules.find(r=>r.id===e.id)!.node);
  if(spec.kind==='flow' && nodes.some((node,i)=>i && node!==nodes[i-1] &&
    !spec.edges!.some(([a,b])=>a===nodes[i-1]&&b===node)))throw Error('这条路径缺少对应连线。');
  const grouped=spec.kind==='scene'?groups(m,events):undefined;
  const steps=events.map((event,i):WalkStep=>{
    const row=story.rules[event.id];
    const indices=Object.keys(m.markers).map(k=>Math.max(0,Math.min(event.input.length-1,Math.trunc(event.before[k]))));
    return {ruleId:event.id, title:fill(row.title,event),clue:fill(row.clue,event),why:fill(row.why,event),...outcome(row.result,event,options),
      reject:row.otherwise?[{label:'其他路径',reason:fill(row.otherwise,event)}]:[],
      ...(spec.kind==='scene'?{focus:row.focus,at:spec.duration*i/events.length}:
        {focus:m.trace?(i+1<events.length?[i+1,i]:[i]):spec.nodes?[nodes[i]!]:indices.length?indices:[0]})};
  });
  if(grouped)for(let i=0;i<steps.length;){
    let end=i+1;
    while(grouped[end]===i)end++;
    if(end>i+1){
      const first=steps[i], last=steps[end-1];
      const finish=events[end-1];
      // 若末帧另有换段规则，保留该规则自己的前置条件。
      const interval=finish.id===events[i].id?{...finish,before:events[i].before,input:events[i].input}:finish;
      const summary={...last,group:i,clue:first.clue,why:first.why,
        ...outcome(story.rules[finish.id].result,interval,options)};
      for(let k=i;k<end;k++)steps[k]={...summary,at:steps[k].at,ruleId:steps[k].ruleId};
    }
    i=end;
  }
  const changed=m.series && (m.series.length!==events[0].input.length || m.series.some((v,i)=>v!==events[0].input[i]));
  const given=changed && !story.given.includes('{series}') ? '输入数列 {series}。'+story.given : story.given;
  const walk:CaseWalk={...spec.walk,steps,given:fill(given,events[0]),aim:fill(story.aim,events[0]),baseline:params};
  const result=spec.kind==='chart' && m.trace
    ? {...spec,walk,values:events.map(e=>e.before[m.trace!])} : {...spec,walk};
  projected.set(params,{source:spec,spec:result,events});
  return result;
}

export function validMachine(spec:FigureSpec) {
  try{
    const m=spec.logic!, story=spec.narration!, controls=spec.controls!;
    if(!spec.walk||spec.lesson||!story||!safe(story.given,320)||!safe(story.aim,220)||
      !Array.isArray(controls)||controls.length>6||!Array.isArray(m.rules)||m.rules.length>20||
      new Set(controls.map(c=>c.key)).size!==controls.length||
      controls.some(c=>c.range!==undefined && (c.range!=='series' || !m.series || !!c.options) ||
        c.options&&(!Array.isArray(c.options)||c.options.length<2||c.options.length>16||c.options.some(x=>!safe(x,64)))||!safe(c.label,64)||!Number.isFinite(c.min+c.max+c.initial+c.step)||c.max<=c.min||
        c.initial<c.min||c.initial>c.max||c.step<=0))return false;
    const params=Object.fromEntries(controls.map(c=>[c.key,c.initial]));
    const names=new Set([...signals(m),...Object.keys(params),'series']);
    const validText=(x:string)=>safe(x,400)&&!/[{}]/.test(x.replace(slot,(_,a,k)=>names.has(k)&&!(a&&own(m.derive,k))?'':'{}'));
    if(!validText(story.given)||!validText(story.aim)||new Set(m.rules.map(r=>r.id)).size!==m.rules.length)return false;
    for(const r of m.rules){
      if(!safe(r.id,28)||!own(story.rules,r.id)||typeof r.stop!=='boolean'||!Number.isInteger(r.repeat)||r.repeat<1||r.repeat>64||
        Object.keys(r.set).some(k=>!own(m.state,k)))return false;
      if(spec.kind==='flow'&&(!Number.isInteger(r.node)||!spec.nodes?.[r.node!]))return false;
      const row=story.rules[r.id];
      if(!validText(row.title)||![row.clue,row.why,row.result,row.otherwise].every(x=>story.brief&&x===''||validText(x)))return false;
      if(spec.kind==='scene'&&(!row.focus||!story.brief&&!row.focus.length||row.focus.length>5||!row.focus.every(id=>spec.objects.some(o=>o.id===id))))return false;
    }
    const probes=m.probes??[], questions=story.predictions??{};
    if(!Array.isArray(probes)||probes.length>4||Object.keys(questions).length!==probes.length||
      new Set(probes.map(p=>p.id)).size!==probes.length)return false;
    for(const p of probes){
      const q=questions[p.id];
      if(!own(questions,p.id)||!safe(p.id,28)||!m.rules.some(r=>r.id===p.rule)||
        !names.has(p.left)||!names.has(p.right)||p.left===p.right||!safe(q.prompt,220)||
        !Array.isArray(q.labels)||q.labels.length!==2||q.labels.some(k=>!safe(k,48))||
        Object.keys(q).some(k=>!['prompt','labels','reasons','reflect'].includes(k))||
        p.timed!==undefined&&typeof p.timed!=='boolean'||
        q.reflect&&Object.values(q.reflect).some(tip=>!safe(tip,180))||
        ![q.reasons.lt,q.reasons.eq,q.reasons.gt].every(k=>safe(k,152))||
        p.drag!==undefined&&(!own(params,p.drag)||own(p.inputs,p.drag))||
        Object.entries(p.inputs).some(([k,v])=>!Number.isFinite(v)||!controls.some(c=>c.key===k&&v>=c.min&&v<=c.max)))return false;
    }
    const result=liveSpec(spec,{params,series:m.series});
    if(m.trace!==undefined){
      return spec.kind==='chart' && !m.series && typeof m.trace==='string' && own(m.state,m.trace) &&
        m.rules.length===2 && m.rules[0].id==='finish' && m.rules[0].stop && !m.rules[1].stop &&
        m.rules[1].id==='update' && own(m.rules[1].set,m.trace) && m.rules.every(r=>r.repeat===1) &&
        m.limit>=2 && m.limit<=32 && spec.values?.length===m.limit && result.walk?.steps.length===m.limit &&
        spec.values.every((n,i)=>Number.isFinite(n) && Math.abs(n-result.values![i])<=1e-8*Math.max(1,Math.abs(n)));
    }
    return !!result.walk?.steps.length && (spec.kind==='scene'||spec.kind==='flow'||spec.kind==='chart'&&!!m.series);
  } catch {return false;}
}
