import { ANSWER_SLOT } from '../../features/interactive/slots';
import type { FigureRecord, FigureState, FigureVersion } from '../../features/interactive/state';
import { ApiError, isLost, paid, request } from './core';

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

/** 只查本机同一请求的进度。第二阶段一旦开始即停止查询，不另发模型请求。 */
async function generate(url:string, body:object, id:string, signal:AbortSignal, progress?:Progress) {
  const observer = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const read = async () => {
    if (observer.signal.aborted || signal.aborted) return;
    try {
      const result = await request<{phase?:DiagramPhase;state:string}>('/operations/'+id,'GET',undefined,observer.signal);
      if (observer.signal.aborted || signal.aborted || result.state!=='running') return;
      if (result.phase==='explaining' || result.phase==='corrected') { progress?.(result.phase); return; }
    } catch { /* 进度提示不影响实际请求和断线找回。 */ }
    if (!observer.signal.aborted && !signal.aborted) timer=setTimeout(read,1400);
  };
  if (progress) timer=setTimeout(read,1200);
  try { return await request<FigureRecord>(url,'POST',{...body,requestId:id},signal); }
  finally { clearTimeout(timer); observer.abort(); }
}

/** 断线只核对已有结果。确认提交后的找回用只读接口，不会再次生成。 */
export function illustrateAnswer(nodeId: string, options: Illustration, signal: AbortSignal, progress?:Progress) {
  const url = '/nodes/' + encodeURIComponent(nodeId) + '/illustrations';
  return paid(requestId => generate(url,options,requestId,signal,progress), {
    signal,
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

export function versions(record: FigureRecord, signal?: AbortSignal) {
  return request<FigureVersion[]>(path(record.nodeId) + '/' + encodeURIComponent(record.id) + '/versions', 'GET', undefined, signal);
}

export type FigureChange = { action: 'save' | 'draft'; state: FigureState } | { action: 'restore'; version: number };

/** 本地修改不发给模型。写入回执丢失时只用同一请求编号核对，不新增重复版本。 */
export async function editFigure(record: FigureRecord, change: FigureChange, requestId: string) {
  const body = { ...change, revision: record.revision, requestId };
  const send = () => request<FigureRecord>(path(record.nodeId) + '/' + encodeURIComponent(record.id),
    'PUT', body, undefined, { keepalive: true });
  try { return await send(); } catch (e) {
    if (!isLost(e)) throw e;
    return await send();
  }
}

/** 仅由明确点击触发。断线后凭回执找回新版本，不重复审图或生成案例。 */
export function teachFigure(record: FigureRecord, regionId: string, modelVersion: number, signal: AbortSignal, progress?:Progress) {
  const url = path(record.nodeId) + '/' + encodeURIComponent(record.id) + '/lesson';
  const payload = {regionId,modelVersion,figureRevision:record.revision};
  return paid(requestId=>generate(url,payload,requestId,signal,progress), {
    signal,
    again: async id=>{
      const data = await figures(record.nodeId,undefined,regionId);
      const saved = data.find(item=>item.id===record.id && item.id===id && item.version>record.version && item.spec.walk?.steps.length);
      if (!saved) throw new ApiError('讲解已生成，请重新打开这条回答。',409,'operation_committed');
      return saved;
    },
  });
}
