import { useLayoutEffect, useMemo, useState } from 'react';
import { onPhone } from '../../shared/shell';
import type { LayoutPosition } from '../../shared/types';
import type { BranchPad } from '../intent/useIntentEngine';
import type { Size, Topic } from './layout';
import { starLayout, type StarPlane } from './starLayout';
import { focusDirections, predictionLayout } from './predictionLayout';

type Input = {
  real:Record<string,Topic>; positions:LayoutPosition[]; size:Size; plane:StarPlane;
  full:boolean; visible:boolean; parent?:Topic; pad?:BranchPad;
};

export function useBranchView({real,positions,size,plane,full,visible,parent,pad}:Input) {
  const [manual,setPage]=useState<{key:string;focus:number;index:number}>();
  const [ready,arrive]=useState<string>();
  const anchor=parent?.id, answer=pad?.answer.id;
  const compact=onPhone && !!anchor && !!pad && (size.width<600 || size.height<400);
  const scene=compact && visible?JSON.stringify([pad.key,anchor,plane,size.width,size.height,full]):'';
  useLayoutEffect(()=>{if(!scene)arrive(undefined)},[scene]);
  const branch=useMemo(()=>scene?{key:scene,ready:()=>arrive(scene)}:undefined,[scene]);
  const expanded=!compact||!!scene&&ready===scene;
  // 流式首问和编辑草稿都不改变坐标。换问题时不沿用上一批的页码。
  const rows=JSON.stringify(pad?.rows.map(row=>[row.id,row.title])??[]);
  const topics=useMemo<Topic[]>(()=>{
    if(!anchor||!answer)return [];
    const entries:[string,string][]=JSON.parse(rows);
    return entries.map(([key,title],i)=>({
      id:'intent-'+key,title,parentId:anchor,virtual:true,predicted:true,rounds:0,placement:'main',
      sources:[{sourceId:anchor,kind:'branch',through:answer}],createdAt:'z'+String(i).padStart(4,'0'),lockedBy:null,
    }));
  },[anchor,answer,rows]);
  const selected=pad?.pick?pad.rows.indexOf(pad.pick):-1;
  const requested=manual && pad && manual.key===pad.key && manual.focus===pad.focus?manual.index:undefined;
  const limit=pad?.mapping ? pad.limit : topics.length||pad?.limit||null;
  const group=useMemo(()=>compact&&parent
    ?predictionLayout(parent,topics,size,limit,selected,requested,plane):undefined,
    [compact,parent,topics,size,limit,selected,requested,plane]);
  const original=useMemo(()=>parent&&!real[parent.id]?{...real,[parent.id]:parent}:real,[real,parent]);
  const nodes=useMemo(()=>{
    if(!topics.length||!expanded)return original;
    const all={...original};
    for(const item of topics)if(!group||group.shown[item.id])all[item.id]=item;
    return all;
  },[original,topics,expanded,group]);
  const baseNodes=compact?original:nodes;
  const remaining=compact||!topics.length?0:Math.max(0,Math.min(12,pad?.limit??4)-topics.length);
  const base=useMemo(()=>starLayout(baseNodes,positions,size,plane,
    anchor&&remaining?{parent:anchor,remaining}:undefined),[baseNodes,positions,size,plane,anchor,remaining]);
  const map=useMemo(()=>branch&&group?focusDirections(base,group,expanded):base,[branch,group,base,expanded]);
  return {nodes,map,branch,rows,phase:branch?(expanded?'expanded':'focusing'):undefined,
    page:group?.page??0,pages:group?.pages??1,
    paginate:(index:number)=>{if(pad)setPage({key:pad.key,focus:pad.focus,index})}};
}
