import {execute} from './execution.ts';
import type {Logic,Params} from './contract.ts';

self.onmessage=({data}:{data:{model:Logic;params:Params;series?:number[]}})=>{
  try {self.postMessage({events:execute(data.model,data.params,data.series)});}
  catch(e){self.postMessage({error:e instanceof Error?e.message:'当前输入无法运行。'});}
};
