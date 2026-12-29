import type { CaseRecord } from '../../features/practice/cases';
import type { FigureState } from '../../features/interactive/state';
import type { Entry, Practice, Save } from '../../features/practice/model';
import { ApiError, generate, inferenceChanged, request, saveRevision } from './core.ts';

const route = (nodeId:string) => '/nodes/' + encodeURIComponent(nodeId) + '/practices';
const scope = (regionId:string) => '?regionId=' + encodeURIComponent(regionId);

export function practiceIndex(nodeId:string, regionId:string, signal:AbortSignal) {
  return request<Entry[]>(route(nodeId) + scope(regionId), 'GET', undefined, signal);
}

export function practiceById(nodeId:string, regionId:string, id:string, signal?:AbortSignal) {
  return request<Practice>(route(nodeId) + '/' + encodeURIComponent(id) + scope(regionId), 'GET', undefined, signal);
}

export type Advance = { scope:'continuous'; lead:number; batch:number; coached:boolean };
type Source = { regionId:string; messageId:string; revision:string; previousId?:string; modelVersion:number;
  refill?: {count:number; revision:number; automatic:boolean} & ({scope:'focus_once'} | Advance) };

/** 调序请求。只提交已有练习的版本，不允许客户端指定题序或提供模型地址。 */
export function coachPractice(row:Entry, regionId:string, receiver:string|number,
  resources:{memoryGb:number;idleSeconds:number}, signal:AbortSignal) {
  const url = route(row.nodeId)+'/'+encodeURIComponent(row.id)+'/coach';
  inferenceChanged();
  return request<{applied:boolean}>(url,'POST',{regionId,revision:row.revision,
    ...(typeof receiver === 'string' ? { localRevision:receiver } : { modelVersion:receiver }),
    memoryGb:resources.memoryGb,idleSeconds:resources.idleSeconds},signal).finally(inferenceChanged);
}

export function generatePractice(nodeId:string, source:Source, signal:AbortSignal, prepared:()=>void) {
  return generate<Practice>(route(nodeId), source, signal, {
    phases: { paths: prepared },
    again: async id => {
      if (id) {
        const row = await practiceById(nodeId,source.regionId,id);
        if (row.messageId === source.messageId && row.sourceRevision === source.revision && row.nodeId === nodeId) return row;
      }
      throw new ApiError('这组题已经保存，请重新读取。',409,'operation_committed');
    },
  });
}

/** 只发送一次用户动作。断线重试沿用相同操作编号，不能替换已有作答。 */
export async function savePractice(row:Entry, regionId:string, action:Save) {
  const controller = new AbortController();
  const timer = setTimeout(()=>controller.abort(),12_000);
  try {
    return await saveRevision<Practice>(route(row.nodeId) + '/' + encodeURIComponent(row.id),
      { regionId, revision: row.revision, ...action }, controller.signal);
  } finally { clearTimeout(timer); }
}

interface CoverageRow {
  practiceId:string;
  number:number;
  answered:{number:number;views:string[]}[];
  pendingLinked:number;
  pendingGaps:number;
}

export function practiceCoverage(entry:Entry, regionId:string, signal:AbortSignal) {
  const url = route(entry.nodeId) + '/' + encodeURIComponent(entry.id) + '/coverage' + scope(regionId);
  return request<CoverageRow[]>(url,'GET',undefined,signal);
}

export function caseIndex(entry:Entry, regionId:string, signal:AbortSignal) {
  const url = route(entry.nodeId) + '/' + encodeURIComponent(entry.id) + '/cases' + scope(regionId);
  return request<CaseRecord[]>(url,'GET',undefined,signal);
}

export function savePosition(nodeId:string, regionId:string, row:CaseRecord, state:FigureState) {
  const path = route(nodeId)+'/'+encodeURIComponent(row.practiceId)+'/cases/'+encodeURIComponent(row.id);
  return saveRevision<{ revision: number }>(path, { regionId, revision: row.revision, state });
}

/** 明确点开某道题的图解才记录，自动播放、历史回放和镜头变化不计。 */
export function viewedCase(nodeId:string,regionId:string,row:CaseRecord,attempt:number,number:number,step:number) {
  const url = route(nodeId)+'/'+encodeURIComponent(row.practiceId)+'/cases/'+encodeURIComponent(row.id)+'/open';
  return request(url,'POST',{regionId,requestId:crypto.randomUUID(),attempt,number,step},undefined,{keepalive:true});
}
