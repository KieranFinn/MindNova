import { track, trackConfirmation } from '../pending';
import { exportAttachment } from './export';
import type { AbstractionPreview, ConversationNode, LayoutPosition, Placement, Region, SpaceMove, TimelineStep } from '../types';
import { modelVersion } from '../modelIntent';
import { ApiError, committedNodes, paid, request, type Status } from './core';

/** 仅限已有编号的短小结构写入。刷新不取消在途保存，避免旧页把已提交分支的停留位置回滚掉。 */
const create = <T>(path: string, body: object) => request<T>(path, 'POST', body, undefined, { keepalive: true });

export const getRegions = (signal?: AbortSignal) =>
  request<{ regions: Region[] }>('/regions', 'GET', undefined, signal).then((data) => data.regions);
/** 新建的编号都由界面起：点下去就先画出来，后台照着建。 */
export const createRegion = ({ id, rootNodeId, name }: Region) =>
  track(create<Region>('/regions', { id, rootNodeId, name }), [], [id, rootNodeId]);
export const updateRegion = (regionId: string, name: string) =>
  request<Region>(`/regions/${regionId}`, 'PATCH', { name });
export const deleteRegion = (regionId: string) =>
  track(request<Status>(`/regions/${regionId}`, 'DELETE'), [regionId]);
export const clearBackedUpRegion = (id: string, revision: string) =>
  track(request<Status & { nodeIds: string[] }>(
    `/regions/${encodeURIComponent(id)}?expectedRevision=${encodeURIComponent(revision)}`, 'DELETE',
  ), [id]);
export const exportRegion = (regionId: string) => exportAttachment(`/regions/${regionId}/export`, 'md');

export const getNodes = (regionId: string, signal?: AbortSignal) =>
  request<ConversationNode[]>(`/regions/${regionId}/nodes`, 'GET', undefined, signal);
export const createChild = ({ id, regionId, parentId, title }: ConversationNode, forkMessageId: string, selection?: string) => track(
  create<ConversationNode>(`/nodes/${parentId}/children`, { id, title, forkMessageId, selection }), [regionId], [id],
);
export const createRoot = ({ id, regionId, title }: ConversationNode) => track(checkResult(
  create<ConversationNode>(`/regions/${regionId}/roots`, { id, title }),
  regionId, id, node => node.parentId === null && node.title === title,
), [regionId], [id]);
export function previewAbstraction(regionId: string, roots: ConversationNode[], signal: AbortSignal) {
  const expectedRoots = roots.map(({ id, title, rounds }) => ({ id, title, rounds }));
  const version = modelVersion();
  return paid((requestId) => request<AbstractionPreview>(`/regions/${regionId}/abstract`, 'POST',
    { requestId, modelVersion: version, expectedRoots }, signal), { signal });
}

/** 写入完成但应答丢失、另一窗口刚提交，只读回目标状态，绝不重发写入。 */
async function checkResult(
  work: Promise<ConversationNode>, regionId: string, id: string, matches?: (node: ConversationNode) => boolean,
) {
  try {
    return await work;
  } catch (cause) {
    if (cause instanceof ApiError && cause.status > 0 && cause.status < 500 && cause.status !== 409) throw cause;
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 3000);
    try {
      const nodes = await committedNodes<ConversationNode>(regionId, stop.signal).catch(() => []);
      const saved = nodes.find(node => node.id === id && node.regionId === regionId && !node.virtual && (!matches || matches(node)));
      if (saved) return saved;
    } finally {
      clearTimeout(timer);
    }
    throw cause;
  }
}

export const applyAbstraction = (regionId: string, { draftId, nodeIds }: AbstractionPreview) => track(checkResult(
  create<ConversationNode>(`/regions/${regionId}/abstract/apply`, { draftId }),
  regionId, nodeIds[0],
), [regionId], nodeIds);
export const confirmNode = ({ id, regionId }: ConversationNode) => trackConfirmation(checkResult(
  request<ConversationNode>(`/nodes/${id}/confirm`, 'POST', undefined, undefined, { keepalive: true }),
  regionId, id,
), regionId, id);
export const updateNode = (nodeId: string, title: string) =>
  request<ConversationNode>(`/nodes/${nodeId}`, 'PATCH', { title });
/** 同一手势只发一条写入。区域编号让后续摆放、拖动和整理按发起顺序落库。 */
export const moveSpace = ({ nodeId, ...change }: SpaceMove) =>
  track(request<{ rootNodeId: string }>(`/nodes/${nodeId}/space`, 'PUT', change, undefined, { keepalive: true }),
    [nodeId, change.regionId]);
export const deleteNode = ({ id, regionId }: ConversationNode) =>
  track(request<Status>(`/nodes/${id}`, 'DELETE'), [id, regionId]);

export const getCapsules = (signal?: AbortSignal) => request<ConversationNode[]>('/capsules','GET',undefined,signal);
export const searchCapsules = (query: string, signal: AbortSignal) =>
  request<{ id: string; excerpt: string | null }[]>('/capsules/search', 'POST', { query }, signal);
export const recallCapsule = (id: string) =>
  track(request<ConversationNode>(`/capsules/${id}/recall`, 'POST'), [id]);
export const createCapsule = ({ id, title }: ConversationNode) =>
  track(request<ConversationNode>('/capsules', 'POST', {
    id, title,
  }), [], [id]);
export const returnCapsule = ({ id, regionId, adoptionVersion }: ConversationNode, requestId: string) =>
  track(request<ConversationNode>(`/nodes/${id}/return-to-capsules`, 'POST', {
    requestId, expectedVersion: adoptionVersion, allowContinued: true,
  }), [id, regionId]);
export const deleteCapsule = (capsuleId: string) =>
  track(request<Status>(`/capsules/${capsuleId}`, 'DELETE'), [capsuleId]);
export const adoptCapsule = (capsuleId: string, regionId: string, place?: { x: number; y: number },
  confirmReferences?: boolean, placement: Placement = 'main') => track(checkResult(
  create<ConversationNode>(`/capsules/${capsuleId}/adopt`, { regionId, ...place, confirmReferences, placement }),
  regionId, capsuleId, node => Boolean(node.adoptionVersion) && node.placement === placement,
), [capsuleId, regionId]);

export const getLayout = (regionId: string, signal?: AbortSignal) =>
  request<{ positions: LayoutPosition[] }>(`/regions/${regionId}/layout`,'GET',undefined,signal).then((data) => data.positions);
export const resetLayout = (regionId: string) =>
  track(request<{ positions: LayoutPosition[] }>(`/regions/${regionId}/layout`, 'DELETE'), [regionId]);

export const getTimeline = (regionId: string, signal?: AbortSignal) =>
  request<TimelineStep[]>(`/regions/${regionId}/timeline`, 'GET', undefined, signal);
