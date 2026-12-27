import { track, trackConfirmation } from '../pending';
import type { ReferenceChoice } from '../types';
import { selectedReferences } from './talk';
import { exportAttachment } from './export';
import type { AbstractionPreview, ConversationNode, LayoutPosition, Placement, Region, TimelineStep } from '../types';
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
export const exportRegion = (regionId: string) => exportAttachment(`/regions/${regionId}/export`, 'md');

export const getNodes = (regionId: string, signal?: AbortSignal) =>
  request<ConversationNode[]>(`/regions/${regionId}/nodes`, 'GET', undefined, signal);
export const createChild = ({ id, regionId, parentId, title }: ConversationNode, forkMessageId: string) => track(
  create<ConversationNode>(`/nodes/${parentId}/children`, { id, title, forkMessageId }), [regionId], [id],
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
export const placeNode = (
  nodeId: string, regionId: string, placement: Placement, companionId?: string, at?: { x: number; y: number },
) => track(request<ConversationNode>(`/nodes/${nodeId}/placement`, 'PUT', {
  regionId, placement, companionId, at: at && { x: at.x, y: at.y },
}, undefined, { keepalive: true }), [regionId]);
export const deleteNode = ({ id, regionId }: ConversationNode) =>
  track(request<Status>(`/nodes/${id}`, 'DELETE'), [id, regionId]);

export const getCapsules = () => request<ConversationNode[]>('/capsules');
export const createCapsule = ({ id, title }: ConversationNode, picked?: ReferenceChoice) =>
  track(request<ConversationNode>('/capsules', 'POST', {
    id, title, ...selectedReferences(picked), question: picked?.question,
  }), [], [id]);
export const returnCapsule = ({ id, regionId, adoptionVersion }: ConversationNode, requestId: string) =>
  track(request<ConversationNode>(`/nodes/${id}/return-to-capsules`, 'POST', {
    requestId, expectedVersion: adoptionVersion,
  }), [id, regionId]);
export const deleteCapsule = (capsuleId: string) =>
  track(request<Status>(`/capsules/${capsuleId}`, 'DELETE'), [capsuleId]);
export const adoptCapsule = (capsuleId: string, regionId: string, place?: { x: number; y: number }, confirmReferences?: boolean) => track(checkResult(
  create<ConversationNode>(`/capsules/${capsuleId}/adopt`, { regionId, ...place, confirmReferences }),
  regionId, capsuleId,
), [capsuleId, regionId]);

export const getLayout = (regionId: string) =>
  request<{ positions: LayoutPosition[] }>(`/regions/${regionId}/layout`).then((data) => data.positions);
export const saveLayout = (regionId: string, positions: LayoutPosition[]) =>
  track(request<{ positions: LayoutPosition[] }>(`/regions/${regionId}/layout`, 'PUT', { positions }), [regionId])
    .then((data) => data.positions);
export const resetLayout = (regionId: string) =>
  track(request<{ positions: LayoutPosition[] }>(`/regions/${regionId}/layout`, 'DELETE'), [regionId]);

export const getTimeline = (regionId: string) => request<TimelineStep[]>(`/regions/${regionId}/timeline`);
