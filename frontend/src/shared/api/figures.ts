import type { History, Measurement } from '../../features/interactive/prediction';
import type { Probe, Relation } from '../../features/interactive/contract';

import { ANSWER_SLOT } from '../../features/interactive/slots.ts';
import type { FigureRecord, FigureState } from '../../features/interactive/state';
import { ApiError, generate, request, saveRevision } from './core.ts';

const path = (nodeId: string) => '/nodes/' + encodeURIComponent(nodeId) + '/figures';

export function figures(nodeId: string, signal?: AbortSignal, regionId?: string) {
  const scope = regionId ? '?regionId=' + encodeURIComponent(regionId) : '';
  return request<FigureRecord[]>(path(nodeId) + scope, 'GET', undefined, signal);
}

type Illustration = {
  regionId: string; messageId: string; revision: string; modelVersion: number;
};

export type DiagramPhase = 'review' | 'explaining' | 'corrected';
type Progress = (phase:DiagramPhase)=>void;

const notify = (progress?: Progress) => progress && ({
  explaining: () => progress('explaining'),
  corrected: () => progress('corrected'),
});

/** 断线只核对已有结果。确认提交后的找回用只读接口，不会再次生成。 */
export function illustrateAnswer(nodeId: string, options: Illustration, signal: AbortSignal, progress?:Progress) {
  const url = '/nodes/' + encodeURIComponent(nodeId) + '/illustrations';
  return generate<FigureRecord>(url, options, signal, {
    phases: notify(progress),
    again: async id => {
      const rows = await figures(nodeId, undefined, options.regionId);
      const saved = rows.find(item => item.id === id && item.nodeId === nodeId && item.anchors.some(
        anchor => anchor.messageId === options.messageId && anchor.slot === ANSWER_SLOT && anchor.version === 1,
      ));
      if (!saved) throw new ApiError('图解已生成，请重新读取这条回答。', 409, 'operation_committed');
      return saved;
    },
  });
}

export type FigureChange = { action: 'draft'; state: FigureState };

/** 本地修改不发给模型。写入回执丢失时只用同一请求编号核对，避免重复写入。 */
export function editFigure(record: FigureRecord, change: FigureChange, requestId: string) {
  const body = { ...change, revision: record.revision, requestId };
  return saveRevision<FigureRecord>(path(record.nodeId) + '/' + encodeURIComponent(record.id), body);
}

/** 仅由明确点击触发。断线后凭回执找回新版本，不重复审图或生成案例。 */
export function teachFigure(record: FigureRecord, regionId: string, modelVersion: number, signal: AbortSignal, progress?:Progress, rebuild=false) {
  const url = path(record.nodeId) + '/' + encodeURIComponent(record.id) + '/lesson'+(rebuild?'?rebuild=true':'');
  const payload = {regionId,modelVersion,figureRevision:record.revision};
  return generate<FigureRecord>(url, payload, signal, {
    phases: notify(progress),
    again: async id=>{
      const data = await figures(record.nodeId,undefined,regionId);
      const saved = data.find(item=>item.id===record.id && item.id===id && item.version>record.version && item.spec.walk?.steps.length);
      if (!saved) throw new ApiError('讲解已生成，请重新打开这条回答。',409,'operation_committed');
      return saved;
    },
  });
}

export function predictionStore(record: FigureRecord) {
  const endpoint=path(record.nodeId)+'/'+encodeURIComponent(record.id)+'/predictions';
  return {
    load:()=>request<History>(endpoint),
    record:(p:Probe, choice:Relation, state:FigureState, requestId:string)=>
      request<{seq:number;observed:Measurement}>(endpoint,'POST',{
        framework:record.framework,version:record.version,probeId:p.id,choice,
        params:state.params,series:state.series,requestId,
      },undefined,{keepalive:true}),
  };
}
