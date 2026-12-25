import type { BigBangReport, KnowledgeCard } from '../types';
import { ApiError, openStream, paid, request, type Status } from './core';

export const getFollowUps = (nodeId: string, messageId: string) =>
  paid((requestId) => request<{ questions: string[] }>(`/nodes/${nodeId}/follow-ups`, 'POST', { messageId, requestId }))
    .then((data) => data.questions);

export const getKnowledge = (nodeId: string, query = '') => {
  const search = query.trim() ? `?query=${encodeURIComponent(query.trim())}&limit=20` : '';
  return request<KnowledgeCard[]>(`/nodes/${nodeId}/knowledge${search}`);
};
export const extractKnowledge = (nodeId: string, messageId: string) =>
  paid((requestId) => request<KnowledgeCard[]>(`/nodes/${nodeId}/knowledge`, 'POST', { messageId, requestId }));
export const deleteKnowledge = (nodeId: string, cardId: string) =>
  request<Status>(`/nodes/${nodeId}/knowledge/${cardId}`, 'DELETE');

export const getBigBang = (regionId: string) =>
  request<BigBangReport | null>(`/regions/${regionId}/analysis/bigbang`);

const newestReport = async (regionId: string) => {
  const report = await getBigBang(regionId);
  if (!report) throw new ApiError('报告不在了，请重新生成', 404);
  return report;
};

export const generateBigBang = (
  regionId: string, onProgress: (progress: number, stage: string) => void, signal: AbortSignal,
) => paid(async (requestId) => {
  const received: BigBangReport[] = [];
  await openStream(`/regions/${regionId}/analysis/bigbang`, { body: JSON.stringify({ requestId }), signal }, '报告生成失败', (event, payload, raw) => {
    if (event === 'progress') onProgress(payload.progress ?? 0, payload.stage ?? '');
    if (event === 'report') received.push(JSON.parse(raw) as BigBangReport);
  });
  if (!received.length) throw new ApiError('报告响应中断', 200, 'incomplete');
  return received[0];
}, { signal, again: () => newestReport(regionId) });
