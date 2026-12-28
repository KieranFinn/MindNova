import { request } from './core';
import type { FigureSpec } from '../../features/interactive/contract';
import type { FigureState } from '../../features/interactive/state';

export interface Policy {
  regionId: string;
  chat: boolean;
  suggestCards: boolean;
  hasStudy: boolean;
  modelVersion: number;
  receiver: string;
}

export interface StudyRecord {
  seq: number;
  kind: string;
  title: string;
  messageId: string;
  version: number;
  actor: string;
  evidence: Record<string, unknown>;
  figure?: { spec: FigureSpec; version: number; state: Partial<FigureState>; focus?: number } | null;
}

export const studyPolicy = (node: string, signal?: AbortSignal) =>
  request<Policy>(`/nodes/${node}/study`, 'GET', undefined, signal);
export const setStudyPolicy = (node: string, old: Policy, settings: Partial<Pick<Policy, 'chat' | 'suggestCards'>>) =>
  request<Policy>(`/nodes/${node}/study`, 'PUT', { ...settings, regionId: old.regionId, modelVersion: old.modelVersion });
export const studyRecord = (regionId: string, seq: number, signal?: AbortSignal) =>
  request<StudyRecord>(`/regions/${encodeURIComponent(regionId)}/study/${seq}`, 'GET', undefined, signal);
