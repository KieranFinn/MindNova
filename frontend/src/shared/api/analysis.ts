import type { Readiness, BigBangReport, KnowledgeCard } from '../types';
import { ApiError, openStream, paid, request, type Status } from './core';

interface AnalysisTask { version: number; signal: AbortSignal }

/** 停止和写入可能同时发生。只读找回已提交的结果，不能凭浏览器中断就断言引擎已停止。 */
function analyze<T>(
  { signal }: AnalysisTask, send: (id: string) => Promise<T>, recall: (id: string) => Promise<T>,
) {
  const requestId = crypto.randomUUID();
  return paid(send, { requestId, signal, again: () => recall(requestId) });
}

export const getFollowUps = (nodeId: string, messageId: string, task: AnalysisTask) => {
  const path = `/nodes/${nodeId}/follow-ups`;
  type Suggestions = { questions: string[] };
  return analyze(task,
    (requestId) => request<Suggestions>(path, 'POST', { messageId, requestId, modelVersion: task.version }, task.signal),
    (requestId) => request<Suggestions>(`${path}?messageId=${encodeURIComponent(messageId)}&requestId=${requestId}`),
  ).then((data) => data.questions);
};

export const getKnowledge = (nodeId: string, query = '', signal?: AbortSignal) => {
  const search = query.trim() ? `?query=${encodeURIComponent(query.trim())}&limit=20` : '';
  return request<KnowledgeCard[]>(`/nodes/${nodeId}/knowledge${search}`, 'GET', undefined, signal);
};
export const extractKnowledge = (nodeId: string, messageId: string, task: AnalysisTask) =>
  analyze(task, (requestId) => request<KnowledgeCard[]>(`/nodes/${nodeId}/knowledge`, 'POST', {
    messageId, requestId, modelVersion: task.version,
  }, task.signal), () => getKnowledge(nodeId));
export const deleteKnowledge = (nodeId: string, cardId: string, version: number) =>
  request<Status>(`/nodes/${nodeId}/knowledge/${cardId}?version=${version}`, 'DELETE');

export const getBigBang = (regionId: string, id?: string) =>
  request<BigBangReport | null>(`/regions/${regionId}/analysis/bigbang${id ? '?reportId=' + encodeURIComponent(id) : ''}`);

export const inspectBigBang = (regionId: string, stamp?: string, signal?: AbortSignal) =>
  request<Readiness>(`/regions/${regionId}/analysis/bigbang/opportunity${stamp ? '?previous=' + stamp : ''}`, 'GET', undefined, signal);

export const generateBigBang = (
  regionId: string, onProgress: (progress: number, stage: string) => void,
  task: AnalysisTask & { opportunity: string; includeStudy: boolean },
) => {
  const path = `/regions/${regionId}/analysis/bigbang`;
  return analyze(task, async (requestId) => {
    const body = JSON.stringify({
      requestId, modelVersion: task.version, opportunity: task.opportunity, includeStudy: task.includeStudy,
    });
    const received: BigBangReport[] = [];
    await openStream(path, { body, signal: task.signal }, '报告生成失败', (event, payload, raw) => {
      if (event === 'progress') onProgress(payload.progress ?? 0, payload.stage ?? '');
      if (event === 'report') received.push(JSON.parse(raw) as BigBangReport);
    });
    if (!received.length) throw new ApiError('报告响应中断', 200, 'incomplete');
    return received[0];
  }, (requestId) => request<BigBangReport>(`${path}?requestId=${requestId}`));
};
