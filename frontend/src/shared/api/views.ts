import type { GroupDraft, GroupMethod, LayoutPosition, Lens, SavedView, Template, TopicGroup, TreeDraft } from '../types';
import { paid, request } from './core';

const path = (regionId: string, view: Lens) => `/regions/${regionId}/views/${view}`;
export const getView = (regionId: string, view: Lens, signal?: AbortSignal) =>
  request<SavedView>(path(regionId, view), 'GET', undefined, signal);

export type ViewEdit = { positions: LayoutPosition[] } | { groups: TopicGroup[] } | { template: Template } | { draftId: string } | { groupDraftId: string; names: Record<string, string>; members: Record<string, string[]> } | 'tidy';
export function editView(regionId: string, state: SavedView, change: ViewEdit) {
  const body = { requestId: crypto.randomUUID(), expectedVersion: state.version };
  const url = path(regionId, state.view);
  if (change === 'tidy') return request<SavedView>(`${url}?requestId=${body.requestId}&expectedVersion=${body.expectedVersion}`, 'DELETE');
  if ('groupDraftId' in change) return request<SavedView>(`/regions/${regionId}/groups/apply`, 'POST',
    { ...body, draftId: change.groupDraftId, names: change.names, members: change.members });
  if ('draftId' in change) return request<SavedView>(url + '/apply', 'POST', { ...body, ...change });
  if ('groups' in change) {
    const groups = change.groups.map(({ id, name, members }) => ({ id, name, members }));
    return request<SavedView>(url, 'PUT', { ...body, groups });
  }
  return request<SavedView>(url, 'PUT', { ...body, ...change });
}

export function previewTree(regionId: string, pinnedParents: SavedView['pinned'], signal?: AbortSignal, useVectors = false) {
  return request<TreeDraft>(path(regionId, 'hierarchy') + '/preview', 'POST', { pinnedParents, useVectors }, signal);
}

export function previewGroups(
  regionId: string, nodeIds: string[], method: GroupMethod, threshold: number, depth: number, signal: AbortSignal,
) {
  return request<GroupDraft>(`/regions/${regionId}/groups/preview`, 'POST', { nodeIds, method, threshold, depth }, signal);
}

export function nameGroups(
  regionId: string, draft: GroupDraft, proposalIds: string[], members: Record<string, string[]>, signal: AbortSignal,
) {
  return paid(requestId => request<GroupDraft>(`/regions/${regionId}/groups/name`, 'POST', {
    requestId, draftId: draft.draftId, proposalIds, members, modelProfileId: draft.model?.id,
    expectedVersion: draft.model?.version, maxCalls: 1,
  }, signal), { signal });
}
