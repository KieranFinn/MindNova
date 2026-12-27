import type { ChosenEvidence, EvidencePair, Interpretation, Judgment, ProposalRef, RelationPreview, SearchOrder, SemanticRelation } from '../types';
import { paid, request, type Status } from './core';

const base = (regionId: string) => `/regions/${regionId}/relations`;

/** 默认只比对共同用词，显式选择其他排序才请求本机向量。 */
export const findRelations = (
  regionId: string, focusId: string | null, signal: AbortSignal, offset = 0, order: SearchOrder = 'local',
) => request<RelationPreview>(`${base(regionId)}/preview`, 'POST', {
  focusId, limit: 50, offset, ...(order === 'local' ? { mode: 'local' } : { mode: 'semantic', template: order }),
}, signal);

export function judgeRelations(
  regionId: string, draftId: string, proposalIds: string[], modelProfileId: string, expectedVersion: number, signal: AbortSignal,
) {
  return paid(requestId => request<Judgment>(`${base(regionId)}/analyze`, 'POST', {
    draftId, proposalIds, requestId, expectedVersion, modelProfileId, maxCalls: 1,
  }, signal), { signal });
}

export const compareRelations = (
  regionId: string, focusId: string, otherId: string, signal: AbortSignal, from?: ChosenEvidence, to?: ChosenEvidence,
) => request<RelationPreview>(`${base(regionId)}/preview`, 'POST', {
  focusId, otherId, mode: 'local', fromMessageId: from?.messageId, toMessageId: to?.messageId,
  fromSpan: from?.span, toSpan: to?.span,
}, signal);

export const listRelations = (regionId: string, signal?: AbortSignal) =>
  request<SemanticRelation[]>(base(regionId), 'GET', undefined, signal);

export const listDismissals = (regionId: string, signal?: AbortSignal) =>
  request<EvidencePair[]>(`${base(regionId)}/dismissals`, 'GET', undefined, signal);

/** 复用编号和断线回查。保留、修改、撤下和忽略都在本机完成。 */
export const saveRelation = (regionId: string, ref: ProposalRef, fields: Interpretation) =>
  paid((requestId) => request<SemanticRelation>(base(regionId), 'POST', { ...ref, ...fields, requestId }));

export const changeRelation = (saved: SemanticRelation, fields: Interpretation, ref?: ProposalRef) =>
  paid((requestId) => request<SemanticRelation>(`${base(saved.regionId)}/${saved.id}`, 'PATCH', {
    ...ref, ...fields, requestId, expectedVersion: saved.version,
  }));

export const removeRelation = (saved: SemanticRelation) =>
  paid((requestId) => request<Status>(
    `${base(saved.regionId)}/${saved.id}?requestId=${requestId}&expectedVersion=${saved.version}`, 'DELETE',
  ));

export const dismissRelation = (regionId: string, ref: ProposalRef) =>
  paid((requestId) => request<{ dismissalId: string }>(`${base(regionId)}/dismissals`, 'POST', { ...ref, requestId }));

export const restoreRelation = (regionId: string, dismissalId: string) =>
  paid((requestId) => request<Status>(`${base(regionId)}/dismissals/${dismissalId}?requestId=${requestId}`, 'DELETE'));
