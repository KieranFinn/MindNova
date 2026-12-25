import type { RelationPreview } from '../types';
import { request } from './core';

/** 寻找联系：在本机比对原话，不调模型，也不改动任何东西。 */
export const findRelations = (regionId: string, focusId: string | null, signal: AbortSignal) =>
  request<RelationPreview>(`/regions/${regionId}/relations/preview`, 'POST', { focusId, mode: 'local', limit: 50 }, signal);
