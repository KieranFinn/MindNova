import { track } from '../pending';
import { tellNative } from '../transport';
import type { AbstractionPreview, ConversationNode, LayoutPosition, Placement, Region, TimelineStep } from '../types';
import { API_BASE, failure, open, paid, request, type Status } from './core';

export const getRegions = () => request<{ regions: Region[] }>('/regions').then((data) => data.regions);
/** 新建的编号都由界面起：点下去就先画出来，后台照着建。 */
export const createRegion = ({ id, rootNodeId, name }: Region) =>
  track(request<Region>('/regions', 'POST', { id, rootNodeId, name }), [], [id, rootNodeId]);
export const updateRegion = (regionId: string, name: string) =>
  request<Region>(`/regions/${regionId}`, 'PATCH', { name });
export const deleteRegion = (regionId: string) =>
  track(request<Status>(`/regions/${regionId}`, 'DELETE'), [regionId]);
/** 导出成 Markdown。Windows 和安卓由外壳问存到哪里；别处就是一次普通下载，Mac 应用会接手。 */
export async function exportRegion(regionId: string): Promise<void> {
  const path = `/regions/${regionId}/export`;
  if (!tellNative) return window.location.assign(`${API_BASE}${path}`);
  const response = await open(path, {});
  if (!response.ok) throw await failure(response, '导出失败');
  const name = response.headers.get('content-disposition')?.split("UTF-8''")[1] ?? '';
  tellNative({ kind: 'save', name: decodeURIComponent(name) || '导出.md', text: await response.text() });
}

export const getNodes = (regionId: string) => request<ConversationNode[]>(`/regions/${regionId}/nodes`);
export const createChild = ({ id, regionId, parentId, title }: ConversationNode, forkMessageId: string) => track(
  request<ConversationNode>(`/nodes/${parentId}/children`, 'POST', { id, title, forkMessageId }), [regionId], [id],
);
export const createRoot = ({ id, regionId, title }: ConversationNode) =>
  track(request<ConversationNode>(`/regions/${regionId}/roots`, 'POST', { id, title }), [regionId], [id]);
export const previewAbstraction = (regionId: string) =>
  paid((requestId) => request<AbstractionPreview>(`/regions/${regionId}/abstract`, 'POST', { requestId }));
export const applyAbstraction = (regionId: string, { draftId, nodeIds }: AbstractionPreview) => track(
  request<ConversationNode>(`/regions/${regionId}/abstract/apply`, 'POST', { draftId }), [regionId], nodeIds,
);
export const confirmNode = ({ id, regionId }: ConversationNode) =>
  track(request<ConversationNode>(`/nodes/${id}/confirm`, 'POST'), [id, regionId]);
export const updateNode = (nodeId: string, title: string) =>
  request<ConversationNode>(`/nodes/${nodeId}`, 'PATCH', { title });
/** 放到图谱旁边的独立区，或者放回来。 */
export const placeNode = (nodeId: string, regionId: string, placement: Placement) =>
  track(request<ConversationNode>(`/nodes/${nodeId}/placement`, 'PUT', { placement }), [regionId]);
export const deleteNode = ({ id, regionId }: ConversationNode) =>
  track(request<Status>(`/nodes/${id}`, 'DELETE'), [id, regionId]);

export const getCapsules = () => request<ConversationNode[]>('/capsules');
export const createCapsule = ({ id, title }: ConversationNode) =>
  track(request<ConversationNode>('/capsules', 'POST', { id, title }), [], [id]);
export const deleteCapsule = (capsuleId: string) =>
  track(request<Status>(`/capsules/${capsuleId}`, 'DELETE'), [capsuleId]);
export const adoptCapsule = (capsuleId: string, regionId: string, place?: { x: number; y: number }) => track(
  request<ConversationNode>(`/capsules/${capsuleId}/adopt`, 'POST', { regionId, ...place }), [capsuleId, regionId],
);

export const getLayout = (regionId: string) =>
  request<{ positions: LayoutPosition[] }>(`/regions/${regionId}/layout`).then((data) => data.positions);
export const saveLayout = (regionId: string, positions: LayoutPosition[]) =>
  request<{ positions: LayoutPosition[] }>(`/regions/${regionId}/layout`, 'PUT', { positions })
    .then((data) => data.positions);
export const resetLayout = (regionId: string) =>
  track(request<{ positions: LayoutPosition[] }>(`/regions/${regionId}/layout`, 'DELETE'), [`${regionId}/layout`]);

export const getTimeline = (regionId: string) => request<TimelineStep[]>(`/regions/${regionId}/timeline`);
