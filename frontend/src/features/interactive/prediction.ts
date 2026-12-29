import type { FigureSpec, Params, Probe, Relation } from './contract.ts';
import { add, button } from './elements.ts';
import { trace } from './machine.ts';
import type { Player, Playback } from './player.ts';
import type { FigureState } from './state.ts';

export type History = Record<string,{matched:boolean; choice:Relation; due:boolean; params:Params}>;
export type Measurement = {left:number; right:number; relation:Relation};
type Store = {
  load:()=>Promise<History>;
  record:(p:Probe,choice:Relation,state:FigureState,id:string)=>Promise<{seq:number; observed:Measurement}>;
};
const relations:Relation[]=['lt','eq','gt'];
const signs={lt:'＜',eq:'＝',gt:'＞'};
const number=(x:number)=>String(Number(x.toPrecision(7)));

function measurement(spec:FigureSpec,p:Probe,state:FigureState):Measurement {
  const events=trace(spec.logic!,state.params,state.series);
  if (!events.some(e=>e.id===p.rule)) throw Error('当前条件没有经过这条规则，请调整后再验证。');
  const end=events[events.length-1].after, left=end[p.left], right=end[p.right];
  if(!Number.isFinite(left)||!Number.isFinite(right))throw Error('这次没有得到有效读数。');
  if(p.timed && (spec.kind!=='scene'||Math.min(left,right)<0||Math.max(left,right)>spec.duration))
    throw Error('当前计时超出演示范围，请调整输入。');
  const same=Math.abs(left-right)<=Math.max(1e-12,Math.max(Math.abs(left),Math.abs(right))*1e-9);
  return {left,right,relation:same?'eq':left<right?'lt':'gt'};
}

/** 共用原播放器。离线文件不注入 Store，选择和实验结果只在当前页面。 */
export function bindPredictions(host:HTMLElement, stage:HTMLElement, output:HTMLElement, spec:FigureSpec, player:Player, store?:Store) {
  const all=spec.logic?.probes, questions=spec.narration?.predictions;
  if(!all?.length||!questions) return;
  const body=stage.parentElement!, canvases=Array.from(stage.querySelectorAll('canvas'));
  const layer=add(stage,'div','probe-layer');
  const fields=spec.controls??[];
  const defaults=Object.fromEntries(fields.map(c=>[c.key,c.initial]));
  let queue=all, index=0, disposed=false, selected:Relation|undefined;
  let clocks:{item:HTMLElement;value:number;text:string}[]=[];
  let running=false, revealed=false, prior:History={}, generation=0;
  let start:{x:number;value:number;pointer:number}|undefined;
  const boundary=(locked:boolean)=>{
    player.prediction(locked);
    if(locked)body.dataset.predict='on';
    else delete body.dataset.predict;
    layer.hidden=!locked;
    canvases.forEach(el=>el.inert=locked);
  };
  const free=()=>{
    generation++; running=false; start=undefined;
    boundary(false); host.replaceChildren(); output.replaceChildren();
    button(host,'重新预测',()=>{ queue=all; index=0; prior={}; ask(); },'probe-link');
  };
  function ask() {
    generation++; running=false; revealed=false; start=undefined; selected=undefined;
    const p=queue[index], q=questions![p.id];
    if (!q) return free();
    boundary(true); host.replaceChildren(); output.replaceChildren();
    player.pause(); player.jump(0);
    const history=prior[p.id];
    const inputs={...defaults,...p.inputs};
    if(history?.due) {
      const c=fields.find(c=>c.key===p.drag)??fields.find(c=>!(c.key in p.inputs)&&!c.options);
      if(c) inputs[c.key]=history.params[c.key]===c.max ? c.min : c.max;
    }
    const problem=player.experiment(inputs);
    if(problem){
      add(host,'span','',problem); button(host,'查看原图',free,'probe-link');return;
    }
    const header=add(host,'div','probe-header');
    add(header,'span','probe-kicker',(history?.due?'再试一次':'先猜一猜')+'  '+(index+1)+' / '+queue.length);
    add(header,'strong','',q.prompt);
    const choices=add(host,'div','probe-choices');
    const action=add(host,'div','probe-action');
    const hint=add(action,'span','','选一个理由，再动手验证。');
    const run=button(action,p.drag?'直接验证':'开始验证',play,'probe-link');
    run.hidden=true;
    const order=history?.due ? [history.choice,...relations.filter(r=>r!==history.choice)] : relations;
    for(const k of order) {
      const item=button(choices,'',()=>{
        if(running||revealed)return;
        selected=k;
        for(const el of choices.querySelectorAll('button')) el.setAttribute('aria-pressed',String(el===item));
        hint.textContent=p.drag?'在图里左右拖动，松手播放。':'点「开始验证」观察变化。';
        layer.dataset.ready='true'; run.hidden=false;
      });
      item.setAttribute('aria-pressed','false');
      add(item,'strong','',q.labels.join(' '+signs[k]+' '));
      add(item,'span','',q.reasons[k]);
    }
    layer.dataset.ready='false';
    function play(){
      if(!selected || running || revealed) return;
      try {
        const values=measurement(spec,p,player.current());
        if(p.timed){
          output.replaceChildren();
          const readings=add(output,'div','probe-readings');
          clocks=[values.left,values.right].map((value,i)=>{
            const prefix=q.labels[i]+'  ';
            return {value,item:add(readings,'span','',prefix+'计时中…'),text:prefix+number(value)+' '+(p.unit??'s')};
          });
        }
      } catch(e) {hint.textContent=String(e);return;}
      running=true; run.hidden=true; hint.textContent='观察两个量如何变化…';
      choices.querySelectorAll('button').forEach(b=>b.disabled=true);
      player.restart();
    }
    const field=fields.find(c=>c.key===p.drag);
    layer.onpointerdown=e=>{
      if(!field||!selected||e.button!==0||running||start||revealed)return;
      start={x:e.clientX,value:player.current().params[field.key],pointer:e.pointerId};
      layer.setPointerCapture(e.pointerId);
    };
    layer.onpointermove=e=>{
      if(!field||!start||e.pointerId!==start.pointer)return;
      const f=(e.clientX-start.x)/Math.max(1,stage.clientWidth*.55);
      const message=player.parameter(field.key,start.value+(field.max-field.min)*f);
      hint.textContent=message??(field.label+' '+number(player.current().params[field.key])+(field.unit??'')+' · 松手播放');
    };
    layer.onpointerup=e=>{ if(start?.pointer===e.pointerId){start=undefined; play();} };
    layer.onpointercancel=layer.onlostpointercapture=()=>{start=undefined;};
  }
  function show(state:FigureState) {
    const choice=selected!, p=queue[index], q=questions![p.id], epoch=generation;
    const measured=measurement(spec,p,state);
    const summary=host.querySelector('.probe-action')!;
    summary.textContent=choice===measured.relation?'预测吻合':'这次的结果和预测不同';
    const text=(k:Relation)=>q.labels.join(' '+signs[k]+' ');
    clocks=[];output.replaceChildren();
    const reads=add(output,'div','probe-readings');
    for (const [i,v] of [measured.left,measured.right].entries()) {
      add(reads,'span','',q.labels[i]+'  '+number(v)+(p.unit?' '+p.unit:''));
    }
    const conclusion='代入这次的条件，'+text(measured.relation)+'。';
    add(output,'div','','你猜「'+text(choice)+'」，理由是「'+q.reasons[choice]+'」。'+conclusion);
    if(choice!==measured.relation && q.reflect?.[choice])add(output,'div','probe-reflect',q.reflect[choice]);
    const event=trace(spec.logic!,state.params,state.series).map(e=>e.id).lastIndexOf(p.rule);
    const row=spec.narration!.rules[p.rule];
    const details=add(output,'details');
    add(details,'summary','','核对计算 · '+p.rule);
    for(const [k,v] of Object.entries(state.params))add(details,'span','',k+' = '+number(v)+'  ');
    for(const name of [p.left,p.right]){
      const expression=spec.logic!.derive[name]??spec.logic!.rules.find(r=>r.id===p.rule)?.set[name];
      if(expression!==undefined)add(details,'div','',name+' = '+expression);
    }
    const frame=trace(spec.logic!,state.params,state.series)[event];
    const why=row.why.replace(/\{(after\.)?(\w+)\}/g,(_,later,key)=>{
      if(key==='series')return (later?frame.output:frame.input).join(', ');
      return number((later?frame.after:frame.before)[key]);
    });
    add(output,'div','probe-why',why);
    const next=index+1<queue.length;
    button(output,next?'下一题':'自由探索',()=>{if(next){index++;ask();}else free();},'probe-link');
    if(store){
      const token=crypto.randomUUID();
      const status=add(output,'span','probe-status','正在保存…');
      const save=()=>store.record(p,choice,state,token).then(data=>{
        if(disposed||generation!==epoch)return;
        status.textContent=data.observed.relation!==measured.relation?'两端计算不一致，请核对公式。':
          data.seq?'已记入个人实验记录':'独立胶囊不计入学习记录';
      }).catch(()=>{
        if(disposed||generation!==epoch)return;
        status.textContent='个人记录未保存。';
        button(status,'重试',()=>{status.textContent='正在保存…';void save();},'probe-link');
      });
      void save();
    }
  }
  const init=(history:History)=>{
    if(disposed)return;
    prior=history; queue=all.filter(p=>!history[p.id]||history[p.id].due);
    if(queue.length)ask();else free();
  };
  boundary(true);
  if(store)void store.load().then(init,()=>init({})); else init({});
  return {
    update(value:Playback) {
      if(!running||disposed)return;
      if(value.playing){
        for(const clock of clocks)if(value.state.time>=clock.value && clock.item.textContent!==clock.text)clock.item.textContent=clock.text;
        return;
      }
      if(player.completed()){
        running=false; revealed=true;
        try {show(value.state);} catch(e){output.textContent=String(e);}
      } else if(value.error||selected) {
        running=false;
        add(output,'span','',value.error??'实验暂停。');
        button(output,'重新验证',()=>{output.replaceChildren();running=true;player.restart();},'probe-link');
      }
    },
    dispose(){disposed=true; running=false; player.pause(); boundary(false);layer.remove();host.replaceChildren();output.replaceChildren();},
  };
}
